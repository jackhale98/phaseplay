/**
 * Local-first match log. Every tap is persisted on the device first, then queued in the app's
 * outbox (one POST per event, idempotent by id on the server). Opening a match merges the server
 * copy and the local copy (union by id) and re-queues only local events that the server doesn't
 * have and that aren't already waiting in the outbox, so nothing is ever sent twice by us.
 * Dependencies are injected so this runs in unit tests without IndexedDB or a network.
 */
import type { MatchEvent } from '@phaseplay/shared';
import { mergeLogs, onServer } from './log';

/** The most a tap waits for the device to store it. It carries on in the background after that. */
const SAVE_WAIT_MS = 1000;

export type MatchSyncDeps = {
  loadLocal(eventId: string): Promise<MatchEvent[]>;
  /**
   * Add to the copy on the device, never dropping what's already in it, and give back all of it.
   * Rejects if it can't.
   */
  saveLocal(eventId: string, events: MatchEvent[]): Promise<MatchEvent[] | void>;
  /** Rejects when offline. */
  fetchServer(eventId: string): Promise<MatchEvent[]>;
  /** Queue events for upload (the outbox). `onSent` runs once the server has them. */
  enqueue(eventId: string, events: MatchEvent[], onSent: () => void): Promise<void>;
  /** Ids already waiting in the outbox for this match. */
  pendingIds(eventId: string): Promise<Set<string>>;
};

const confirmed = (e: MatchEvent): MatchEvent =>
  onServer(e) ? e : { ...e, createdAt: Date.now() };

export class MatchSync {
  events: MatchEvent[] = [];
  serverSeen = false;
  /** Whether the copy on the device has been read. False: it couldn't be, so there may be more. */
  localSeen: boolean | null = null;
  /** The last write to the device worked, so closing the app loses nothing. */
  savedHere = true;
  private writes: Promise<void> = Promise.resolve();

  constructor(
    readonly eventId: string,
    private deps: MatchSyncDeps,
    private onChange: (events: MatchEvent[]) => void = () => {},
  ) {}

  /** Entries the server isn't known to have yet: what "synced" has to mean. */
  get unsent(): number {
    return this.events.reduce((n, e) => n + (onServer(e) ? 0 : 1), 0);
  }

  /** Load the local copy now, then merge the server copy when reachable. */
  async open(): Promise<void> {
    await this.loadLocal();
    await this.refresh();
  }

  /** A log that can't be read is not an empty match: `localSeen` says which it was. */
  async loadLocal(): Promise<void> {
    try {
      const local = await this.deps.loadLocal(this.eventId);
      this.localSeen = true;
      this.set(mergeLogs(this.events, local));
    } catch {
      this.localSeen = false;
      this.onChange(this.events);
    }
  }

  /**
   * Merge the server log; re-queue local-only events that never made it into the outbox. `merged`
   * is called as soon as the server's entries are in, before the slower part.
   */
  async refresh(merged?: () => void): Promise<boolean> {
    // What was here and waiting when we asked. The queue may send it meanwhile, too late for this
    // answer: that isn't missing, and mustn't go twice. Anything newer is for the next refresh.
    const had = new Set(this.events.map((e) => e.id));
    const pendingIds = () => this.deps.pendingIds(this.eventId).catch(() => new Set<string>());
    const before = pendingIds();
    let server: MatchEvent[];
    try {
      server = await this.deps.fetchServer(this.eventId);
    } catch {
      return false;
    }
    this.serverSeen = true;
    const there = new Set(server.map((e) => e.id));
    this.set(mergeLogs(server.map(confirmed), this.events));
    merged?.();
    this.persist();
    const queued = [await before, await pendingIds()];
    const missing = this.events.filter(
      ({ id }) => had.has(id) && !there.has(id) && !queued.some((q) => q.has(id)),
    );
    for (let i = 0; i < missing.length; i += 500) await this.queue(missing.slice(i, i + 500));
    return true;
  }

  /**
   * Append one event: in memory now, then on the device and into the outbox. Waits for the device
   * only (and not for long), never for the outbox: when that can't store anything it sends
   * straight away, and a tap that hangs on a weak signal invites a second one.
   */
  async append(e: MatchEvent): Promise<void> {
    this.set(mergeLogs(this.events, [e]));
    const saved = this.persist();
    void this.queue([e]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([saved, new Promise((r) => (timer = setTimeout(r, SAVE_WAIT_MS)))]);
    clearTimeout(timer);
  }

  /** Queue for the server. If even that fails they stay unsent, and `refresh` queues them again. */
  private async queue(events: MatchEvent[]) {
    try {
      await this.deps.enqueue(this.eventId, events, () => {
        const ids = new Set(events.map((e) => e.id));
        this.set(this.events.map((e) => (ids.has(e.id) ? confirmed(e) : e)));
        void this.persist(); // remembered, so it still counts as sent after a reload with no signal
      });
    } catch {
      this.onChange(this.events);
    }
  }

  /** Serialised so a slow write never overwrites a newer one. */
  persist(): Promise<void> {
    const snapshot = this.events;
    this.writes = this.writes
      .then(() => this.deps.saveLocal(this.eventId, snapshot))
      .then(
        (stored) => {
          if (stored) this.found(stored);
          return true;
        },
        () => false,
      )
      .then((ok) => {
        if (ok === this.savedHere) return;
        this.savedHere = ok;
        this.onChange(this.events);
      });
    return this.writes;
  }

  /** What the device holds: entries from another tab, or ones it wouldn't give us before. */
  private found(stored: MatchEvent[]) {
    const all = mergeLogs(this.events, stored);
    const news = all.length > this.events.length || !this.localSeen;
    this.localSeen = true;
    if (news) this.set(all);
  }

  private set(events: MatchEvent[]) {
    this.events = events;
    this.onChange(events);
  }
}
