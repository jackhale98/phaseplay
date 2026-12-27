/**
 * Reactive match session for the recorder, summary and day view. Wraps MatchSync with the real
 * device storage (IndexedDB `match` store), the API and the app outbox. Clocks are re-derived
 * from timestamps on a 250 ms render timer: `now` is replaced, never incremented.
 */
import {
  activeVoids,
  clockAt,
  effectiveLog,
  type MatchConfig,
  type MatchEvent,
  type MatchEventsResponse,
  type MatchPayload,
} from '@phaseplay/shared';
import { api } from '#lib/api';
import { app } from '#lib/data/app.svelte';
import { teamPath } from '#lib/data/actions';
import { db, steady } from '#lib/data/idb';
import { createEvent, lastUndoable, mergeLogs, toInput } from './log';
import { MatchSync, type MatchSyncDeps } from './sync';

const matchPath = (eventId: string) => teamPath(`/events/${eventId}/match`);

/** Resolves once the app has settled on a team (deep links can switch team right after boot). */
function teamReady(): Promise<void> {
  const ready = () => !!app.teamId && app.snap?.teamId === app.teamId;
  if (ready()) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = $effect.root(() => {
      $effect(() => {
        if (ready()) {
          resolve();
          queueMicrotask(stop);
        }
      });
    });
  });
}

/** Past this the server isn't answering: carry on with what's here, and ask again later. */
const FETCH_MAX_MS = 20_000;

/** This match's entries still in the queue. */
async function waiting(eventId: string): Promise<MatchEvent[]> {
  const queue = await (await db()).getAll('outbox');
  return queue
    .filter((e) => e.method === 'POST' && e.path.endsWith(`/events/${eventId}/match`))
    .flatMap((e) => (e.body as { events?: MatchEvent[] } | undefined)?.events ?? []);
}

export const browserDeps: MatchSyncDeps = {
  async loadLocal(eventId) {
    // With what's still in the queue: closed at the wrong moment, an entry can be in there alone.
    return steady(async () => {
      const stored = (await (await db()).get('match', eventId))?.events ?? [];
      return mergeLogs(stored, await waiting(eventId));
    });
  },
  async saveLocal(eventId, events) {
    // Added to what's stored, in one step: another tab may have recorded something meanwhile.
    return steady(async () => {
      const tx = (await db()).transaction('match', 'readwrite');
      const stored = (await tx.store.get(eventId))?.events ?? [];
      const all = mergeLogs(events, stored);
      await Promise.all([tx.store.put({ eventId, events: all }), tx.done]);
      return all;
    });
  },
  async fetchServer(eventId) {
    await teamReady();
    const signal = AbortSignal.timeout?.(FETCH_MAX_MS);
    return (await api<MatchEventsResponse>(matchPath(eventId), { signal })).events;
  },
  async enqueue(eventId, events, onSent) {
    const id = crypto.randomUUID();
    void app.outcome(id).then((o) => {
      if (o === 'sent') onSent();
    });
    await app.mutate({
      id,
      keep: true,
      method: 'POST',
      path: matchPath(eventId),
      body: { events: events.map(toInput) },
      label: 'Match log',
    });
  },
  async pendingIds(eventId) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain return value
    return new Set((await steady(() => waiting(eventId))).map((e) => e.id));
  },
};

/** How long starting a period waits for the server's log: after opening, and after the tap. */
const OPEN_WAIT_MS = 5000;
export const TAP_WAIT_MS = 2000;
/** Entries the server still lacks are checked and queued again: first after this, then less often. */
const RESEND_FIRST_MS = 10_000;
const RESEND_MAX_MS = 5 * 60e3;
/** How often to try again to read a log the device wouldn't give us. */
const REREAD_MS = 10_000;

let asked = false;
/** Ask the browser not to clear this site's storage when space runs low: a match may be in it. */
async function keepStorage() {
  if (asked) return;
  asked = true;
  try {
    if (!(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    /* not supported: the log is still sent as it's recorded */
  }
}

export class MatchSession {
  events = $state.raw<MatchEvent[]>([]);
  now = $state(Date.now());
  loaded = $state(false);
  /** The first look for the server's log is over: it came, or we stopped waiting for it. */
  settled = $state(false);
  private checked = $state(false);
  /** A coach says the match hasn't started here, though this device can't show it. */
  startAnyway = $state(false);
  /** False: the log on this device couldn't be read, so there may be more than what's shown. */
  localRead = $state<boolean | null>(null);
  /** Entries the server doesn't have yet. */
  unsent = $state(0);
  /** They have been waiting for a while: something is wrong, not just slow. */
  stuck = $state(false);
  /** The server's log has been merged since this was opened. */
  serverSeen = $state(false);
  /**
   * False while finding out whether this match is already under way: started on another device, or
   * on this one and its storage isn't answering. Kicking off again would put two matches in one log,
   * and the server can't tell (what's on this device may never have been sent), so a coach has to.
   */
  canStart = $derived(this.checked && (this.localRead === true || this.startAnyway));
  /** False when the device couldn't store the log, so closing the app could lose it. */
  savedHere = $state(true);
  private resendMs = RESEND_FIRST_MS;
  private resendAt = 0;
  private rereadAt = 0;
  private sync: MatchSync;
  private refreshing: Promise<boolean> | null = null;
  private checks = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    readonly eventId: string,
    private cfg: () => MatchConfig,
    deps: MatchSyncDeps = browserDeps,
  ) {
    this.sync = new MatchSync(eventId, deps, (evs) => {
      this.events = evs;
      this.savedHere = this.sync.savedHere;
      this.localRead = this.sync.localSeen;
      this.serverSeen = this.sync.serverSeen;
      this.unsent = this.sync.unsent;
      if (this.unsent) return;
      this.stuck = false;
      this.resendMs = RESEND_FIRST_MS;
    });
  }

  async open() {
    await this.sync.loadLocal();
    await this.catchUp();
    this.settled = true;
    await this.refreshing;
    this.loaded = true;
  }

  /**
   * Merge the server's log before a period is started, so a match already under way on another
   * device isn't started again. Waits only so long, and not at all offline: the sideline must
   * never be held up by the signal.
   */
  async catchUp(waitMs = OPEN_WAIT_MS) {
    const check = ++this.checks;
    this.checked = false;
    this.refreshing = this.sync.refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enough = new Promise((r) => (timer = setTimeout(r, app.online ? waitMs : 0)));
    await Promise.race([this.refreshing, enough]);
    clearTimeout(timer);
    if (check === this.checks) this.checked = true;
  }

  refresh() {
    return this.sync.refresh();
  }

  /** Read this device's copy again, after it couldn't be. */
  reread() {
    this.rereadAt = Date.now() + REREAD_MS;
    return this.sync.loadLocal();
  }

  /** Fetch the server's log for a report. False if it didn't answer in time: some may be missing. */
  async upToDate(waitMs = TAP_WAIT_MS): Promise<boolean> {
    if (app.demo) return true;
    const answered = await new Promise<boolean>((r) => {
      setTimeout(() => r(false), waitMs);
      void this.sync.refresh(() => r(true)).then(r);
    });
    this.now = Date.now();
    return answered;
  }

  start(everyMs = 250) {
    this.stop();
    this.now = Date.now();
    this.timer = setInterval(() => {
      this.now = Date.now();
      if (this.localRead === false && this.now >= this.rereadAt) void this.reread();
      this.resend();
    }, everyMs);
    addEventListener('online', this.back);
  }
  /** Signal again: get what other phones recorded meanwhile. */
  private back = () => void this.sync.refresh();

  /**
   * The queue drops what the server refuses, and could itself have failed. While anything is
   * missing from the server, look again and queue it again, until it's there.
   */
  private resend() {
    if (!this.loaded || !this.unsent || !app.online || app.demo) return;
    if (this.now < this.resendAt) return;
    this.stuck = this.resendMs > RESEND_FIRST_MS;
    this.resendAt = this.now + this.resendMs;
    this.resendMs = Math.min(RESEND_MAX_MS, this.resendMs * 2);
    if (this.stuck) void this.sync.refresh();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    removeEventListener('online', this.back);
  }

  /** The game clock right now (from timestamps). */
  gameNow(at = Date.now()) {
    return clockAt(effectiveLog(this.events), this.cfg(), at).gameMs;
  }

  /** Record a tap. `gameMs` defaults to the game clock at this instant, `wallAt` to now. */
  async record(payload: MatchPayload, gameMs?: number, wallAt?: number): Promise<MatchEvent> {
    const now = Date.now();
    // Sheets pass component state (a penalty's zone is a $state proxy), which IndexedDB can't store:
    // one such entry stopped the whole log being saved on the device from then on.
    payload = $state.snapshot(payload) as MatchPayload;
    const e = createEvent(this.events, payload, gameMs ?? this.gameNow(now), wallAt ?? now);
    this.now = now;
    if (!this.unsent) this.resendAt = 0;
    void keepStorage();
    await this.sync.append(e);
    return e;
  }

  /** Void the latest entry still in effect. Returns the entry that was undone. */
  async undo(): Promise<MatchEvent | null> {
    const last = lastUndoable(this.events);
    if (!last) return null;
    await this.record({ kind: 'void', supersedesId: last.id }, last.gameMs);
    return last;
  }

  async remove(target: MatchEvent) {
    await this.record({ kind: 'void', supersedesId: target.id }, target.gameMs);
  }

  /** Undo a removal, by voiding it: the entry comes back as itself, with what refers to it. */
  async restore(target: MatchEvent) {
    for (const v of activeVoids(this.events, target.id))
      await this.record({ kind: 'void', supersedesId: v.id }, target.gameMs);
  }

  async edit(target: MatchEvent, change: { gameMs?: number; patch?: Record<string, unknown> }) {
    await this.record(
      { kind: 'edit', supersedesId: target.id, gameMs: change.gameMs, patch: change.patch },
      change.gameMs ?? target.gameMs,
    );
  }
}
