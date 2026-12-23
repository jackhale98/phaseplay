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
import { db } from '#lib/data/idb';
import { createEvent, lastUndoable, toInput } from './log';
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

export const browserDeps: MatchSyncDeps = {
  async loadLocal(eventId) {
    return (await (await db()).get('match', eventId))?.events ?? [];
  },
  async saveLocal(eventId, events) {
    await (await db()).put('match', { eventId, events: [...events] });
  },
  async fetchServer(eventId) {
    await teamReady();
    return (await api<MatchEventsResponse>(matchPath(eventId))).events;
  },
  async enqueue(eventId, events) {
    await app.mutate({
      method: 'POST',
      path: matchPath(eventId),
      body: { events: events.map(toInput) },
      label: 'Match log',
    });
  },
  async pendingIds(eventId) {
    const path = matchPath(eventId);
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain return value
    const out = new Set<string>();
    for (const e of await (await db()).getAll('outbox')) {
      if (e.method !== 'POST' || e.path !== path) continue;
      for (const x of (e.body as { events?: { id: string }[] } | undefined)?.events ?? [])
        out.add(x.id);
    }
    return out;
  },
};

/** How long starting a period waits for the server's log: after opening, and after the tap. */
const OPEN_WAIT_MS = 5000;
export const TAP_WAIT_MS = 2000;

export class MatchSession {
  events = $state.raw<MatchEvent[]>([]);
  now = $state(Date.now());
  loaded = $state(false);
  /** The first look for the server's log is over: it came, or we stopped waiting for it. */
  settled = $state(false);
  /** False while finding out whether another device has already started this period. */
  canStart = $state(false);
  private sync: MatchSync;
  private refreshing: Promise<boolean> | null = null;
  private checks = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    readonly eventId: string,
    private cfg: () => MatchConfig,
    deps: MatchSyncDeps = browserDeps,
  ) {
    this.sync = new MatchSync(eventId, deps, (evs) => (this.events = evs));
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
    this.canStart = false;
    this.refreshing = this.sync.refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enough = new Promise((r) => (timer = setTimeout(r, app.online ? waitMs : 0)));
    await Promise.race([this.refreshing, enough]);
    clearTimeout(timer);
    if (check === this.checks) this.canStart = true;
  }

  refresh() {
    return this.sync.refresh();
  }

  get serverSeen() {
    return this.sync.serverSeen;
  }

  start(everyMs = 250) {
    this.stop();
    this.now = Date.now();
    this.timer = setInterval(() => (this.now = Date.now()), everyMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** The game clock right now (from timestamps). */
  gameNow(at = Date.now()) {
    return clockAt(effectiveLog(this.events), this.cfg(), at).gameMs;
  }

  /** Record a tap. `gameMs` defaults to the game clock at this instant, `wallAt` to now. */
  async record(payload: MatchPayload, gameMs?: number, wallAt?: number): Promise<MatchEvent> {
    const now = Date.now();
    const e = createEvent(this.events, payload, gameMs ?? this.gameNow(now), wallAt ?? now);
    this.now = now;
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
