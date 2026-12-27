/**
 * The app's data layer (docs/architecture.md §Offline and sync). Screens render from the IndexedDB
 * snapshot immediately, then delta-sync on load, focus, reconnect and every 60 s while visible.
 * Writes are optimistic: applied to the snapshot, queued in the outbox, and retried with backoff.
 */
import {
  can as canDo,
  type Action,
  type MeResponse,
  type Perms,
  type SyncResponse,
  type Team,
  type TeamRole,
  type Member,
} from '@phaseplay/shared';
import { api, ApiError, v1 } from '#lib/api';
import {
  db,
  kv,
  clearAll,
  clearMediaCaches,
  dropDraft,
  loadSnapshot,
  steady,
  updateSnapshot,
  type OutboxEntry,
  type Optimistic,
  type VersionedEntity,
} from './idb';
import { sameJson } from './same';
import { answerKey, rsvpKey, type TeamSnapshot } from './types';
import { toasts } from '#lib/stores/toast.svelte';
import { theme } from '#lib/stores/theme.svelte';
import { look } from '#lib/stores/look.svelte';

export type SyncStatus = 'synced' | 'syncing' | 'pending' | 'offline' | 'error';

const SYNC_EVERY = 60_000;
/** After this many 5xx/429 failures an entry is discarded so it can't block the queue. */
const MAX_SERVER_RETRIES = 6;
/** After a dropped connection: try again this soon, doubling up to the sync interval. */
const RETRY_FIRST_MS = 2000;
/** A request that never answers mustn't hold the queue for ever: the match log is small. */
const SEND_MAX_MS = { keep: 20_000, other: 60_000 };
const VERSIONED_RESPONSE_KEYS: Record<string, VersionedEntity> = {
  event: 'events',
  sheet: 'sheets',
  play: 'plays',
  drill: 'drills',
  plan: 'plans',
  item: 'items',
};
/** Rows a write's response can carry, folded into the cache when it lands. */
const RESPONSE_ROWS: Record<string, keyof TeamSnapshot['rows']> = {
  ...VERSIONED_RESPONSE_KEYS,
  created: 'items',
  handoff: 'handoffs',
};

/** Return true when a screen is showing the choice between the two versions. */
type ConflictListener = (entity: VersionedEntity, latest: { id: string }) => boolean | void;

/** How a queued write ended. */
export type Outcome = 'sent' | 'conflict' | 'failed';

function emptyRows(): TeamSnapshot['rows'] {
  return {
    members: {},
    seasons: {},
    events: {},
    rsvps: {},
    counts: {},
    sheets: {},
    plays: {},
    drills: {},
    plans: {},
    roles: {},
    items: {},
    handoffs: {},
    options: {},
    answers: {},
    answerCounts: {},
  };
}

function applyOps(snap: TeamSnapshot, ops: Optimistic[]): TeamSnapshot {
  if (!ops.length) return snap;
  const rows = { ...snap.rows };
  for (const op of ops) {
    const table = { ...(rows[op.entity] as Record<string, unknown>) };
    if (op.op === 'put') table[op.key] = op.value;
    else if (op.op === 'patch')
      table[op.key] = { ...((table[op.key] as object) ?? {}), ...op.value };
    else delete table[op.key];
    (rows as Record<string, unknown>)[op.entity] = table;
  }
  return { ...snap, rows };
}

/** From version `v` along our own saves (`from → to`) to the version they led to. */
function follow(chain: Record<number, number>, v: number): number {
  for (let to = chain[v]; to !== undefined && to > v; to = chain[v]) v = to;
  return v;
}

function mergeSync(prev: TeamSnapshot | null, res: SyncResponse): TeamSnapshot {
  const base: TeamSnapshot =
    res.full || !prev
      ? {
          teamId: res.team.id,
          cursor: 0,
          syncedAt: 0,
          team: res.team,
          me: res.me,
          rows: emptyRows(),
        }
      : prev;
  const rows = { ...base.rows };
  const upsert = <K extends keyof TeamSnapshot['rows']>(
    k: K,
    list: { id?: string }[],
    key: (x: never) => string,
    gone: (x: never) => boolean,
  ) => {
    if (!list.length && !res.full) return;
    const t = res.full ? {} : { ...(rows[k] as Record<string, unknown>) };
    for (const x of list) {
      const id = key(x as never);
      if (gone(x as never)) delete (t as Record<string, unknown>)[id];
      else (t as Record<string, unknown>)[id] = x;
    }
    (rows as Record<string, unknown>)[k] = t;
  };
  const byId = (x: { id: string }) => x.id;
  const deleted = (x: { deletedAt?: number | null }) => !!x.deletedAt;
  upsert('members', res.members, byId, (m: Member) => m.status === 'removed');
  upsert('seasons', res.seasons, byId, deleted);
  upsert('events', res.events, byId, deleted);
  upsert(
    'rsvps',
    res.rsvps as never[],
    (r: { eventId: string; memberId: string }) => rsvpKey(r.eventId, r.memberId),
    () => false,
  );
  upsert('sheets', res.sheets, byId, () => false);
  upsert('plays', res.plays, byId, deleted);
  upsert('drills', res.drills, byId, deleted);
  upsert('plans', res.plans, byId, deleted);
  if (!rows.roles) rows.roles = {};
  upsert('roles', res.roles ?? [], byId, deleted);
  rows.items ??= {};
  rows.handoffs ??= {};
  upsert('items', res.items ?? [], byId, deleted);
  // Resolved handovers arrive once so devices can drop them.
  upsert(
    'handoffs',
    res.handoffs ?? [],
    byId,
    (h: { resolvedAt: number | null }) => !!h.resolvedAt,
  );
  rows.counts = res.full ? { ...res.rsvpCounts } : { ...rows.counts, ...res.rsvpCounts };
  rows.options ??= {};
  rows.answers ??= {};
  upsert('options', res.options ?? [], byId, deleted);
  upsert(
    'answers',
    (res.answers ?? []) as never[],
    (a: { optionId: string; memberId: string }) => answerKey(a.optionId, a.memberId),
    () => false,
  );
  rows.answerCounts = res.full
    ? { ...res.answerCounts }
    : { ...rows.answerCounts, ...res.answerCounts };
  return {
    ...base,
    teamId: res.team.id,
    team: res.team,
    me: res.me,
    cursor: res.cursor,
    syncedAt: Date.now(),
    fullAt: res.full ? Date.now() : base.fullAt,
    appVersion: res.full ? __APP_VERSION__ : base.appVersion,
    rows,
  };
}

const versionOf = (row: unknown) => (row as { version?: number } | undefined)?.version;

/**
 * A sync's answer can be older than what's stored: a write of ours may have landed while it was on
 * its way. Keep every row that changed since the sync began (`prev` → `stored`), unless the answer
 * has a later version of it.
 */
function keepNewer(
  prev: TeamSnapshot | null,
  stored: TeamSnapshot | undefined,
  merged: TeamSnapshot,
): TeamSnapshot {
  if (!stored || stored.rev === prev?.rev) return merged;
  // Another tab may have synced meanwhile: rows without a version then go by the later sync.
  const trusted = stored.cursor === prev?.cursor || stored.cursor > merged.cursor;
  const rows = { ...merged.rows } as Record<string, Record<string, unknown>>;
  for (const [entity, table] of Object.entries(stored.rows) as [
    string,
    Record<string, unknown>,
  ][]) {
    const before = (prev?.rows as typeof rows | undefined)?.[entity] ?? {};
    const out = { ...rows[entity] };
    for (const key of new Set([...Object.keys(before), ...Object.keys(table)])) {
      const now = table[key];
      if (sameJson(before[key], now)) continue;
      // We had it and the answer doesn't: someone deleted it.
      if (before[key] !== undefined && out[key] === undefined) continue;
      const theirs = versionOf(out[key]);
      const ours = versionOf(now);
      if (now === undefined) delete out[key];
      else if (theirs !== undefined && ours !== undefined ? ours > theirs : trusted) out[key] = now;
    }
    rows[entity] = out;
  }
  return { ...merged, rows: rows as TeamSnapshot['rows'] };
}

/** Fold a finished write into the stored copy, unless that already has a later version of the row. */
function applyLanded(
  stored: TeamSnapshot,
  ops: Optimistic[],
  res: Record<string, unknown> | null,
): TeamSnapshot {
  let next = applyOps(stored, ops);
  for (const [k, entity] of Object.entries(RESPONSE_ROWS)) {
    const row = res?.[k] as { id: string; version?: number } | undefined;
    if (!row?.id) continue;
    const had = (stored.rows[entity] as Record<string, unknown> | undefined)?.[row.id];
    const value = (versionOf(had) ?? 0) > (row.version ?? Infinity) ? had : row;
    next = applyOps(next, [{ op: 'put', entity, key: row.id, value }]);
  }
  return next;
}

/** Rebuild the local copy from scratch once a day and after each app update, so anything a
 * device has that the server doesn't (e.g. a write that half-failed in an older build) drops out
 * instead of lingering forever, which change-only syncs would never correct. */
const FULL_SYNC_EVERY_MS = 24 * 3600e3;
const needsFullSync = (s: TeamSnapshot | null) =>
  !s || !s.fullAt || Date.now() - s.fullAt > FULL_SYNC_EVERY_MS || s.appVersion !== __APP_VERSION__;

/** Does the row already have every field we tried to save? */
const holds = (row: object, sent: unknown) => {
  const fields = Object.entries((sent ?? {}) as Record<string, unknown>);
  return (
    fields.length > 0 &&
    fields.every(([k, v]) => v === undefined || sameJson((row as Record<string, unknown>)[k], v))
  );
};

class AppState {
  me = $state.raw<MeResponse | null>(null);
  ready = $state(false);
  teamId = $state<string | null>(null);
  snap = $state.raw<TeamSnapshot | null>(null);
  status = $state<SyncStatus>('synced');
  pending = $state(0);
  online = $state(true);
  /** Set by match mode and the practice runner so the update toast never reloads mid-session. */
  busy = $state(false);

  private timer: ReturnType<typeof setInterval> | null = null;
  /** Syncs on their way, by team: switching teams must not wait on (or get) the other team's. */
  private syncs = new Map<string, Promise<void>>();
  private flushing = false;
  private flushAgain = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  /** `keep` writes already reported as refused: they're tried again, but said only once. */
  private refused = new Set<string>();
  /** Sent, but the device wouldn't take them out of the queue: `seq`s not to send again. */
  private done = new Set<number>();
  /** Ids sent without the queue, because it didn't answer. It may have stored them after all. */
  private direct = new Set<string>();
  /** Something in this run of the queue has to be tried again soon. */
  private tryAgain = false;
  private retryMs = RETRY_FIRST_MS;
  /** entity:id → (version we sent → version the server returned) for our own writes. */
  private ownVersions: Record<string, Record<number, number>> = {};
  /** Writes shown on screen but not in the stored outbox yet. */
  private adding = new Set<OutboxEntry>();
  private added = 0;
  private shows = 0;
  private outcomes = new Map<string, (o: Outcome) => void>();
  /** Tells other tabs how writes ended: whichever tab holds the queue sends everyone's. */
  private channel: BroadcastChannel | null = null;
  /** Id of the outbox entry currently being sent; it can no longer be cancelled. */
  private sending: string | null = null;
  private conflictListeners = new Set<ConflictListener>();
  /** Demo mode: optimistic changes kept in memory only (the server refuses demo writes). */
  private demoOps: Optimistic[] = [];
  private demoToastShown = false;

  /** Signed in to the public demo team. */
  get demo(): boolean {
    return !!this.me?.demo;
  }

  get team(): Team | null {
    return this.snap?.team ?? null;
  }
  get member(): Member | null {
    return this.snap?.me ?? null;
  }
  get role() {
    return this.snap?.me.role ?? null;
  }
  /** Team roles, sorted by name. */
  get teamRoles(): TeamRole[] {
    return Object.values(this.snap?.rows.roles ?? {}).sort((a, b) => a.name.localeCompare(b.name));
  }
  /**
   * Base role (as this team configures it) plus the grants from my team roles; the API checks the
   * same thing. A change to the team's role settings arrives with the next sync.
   */
  get perms(): Perms | null {
    const s = this.snap;
    if (!s) return null;
    const roles = s.rows.roles ?? {};
    return {
      role: s.me.role,
      grants: (s.me.roleIds ?? []).flatMap((id) => roles[id]?.permissions ?? []),
      overrides: s.team.rolePermissions ?? null,
    };
  }
  can(action: Action): boolean {
    return canDo(this.perms, action);
  }

  /** Boot: render from cache, then refresh in the background. Returns false when signed out. */
  async init(): Promise<boolean> {
    if (this.ready) return !!this.me;
    theme.init();
    look.init();
    this.online = navigator.onLine;
    const [me, teamId] = await Promise.all([kv.get<MeResponse>('me'), kv.get<string>('teamId')]);
    if (me) {
      this.me = me;
      await this.selectTeam(teamId ?? me.memberships[0]?.team.id ?? null, { sync: false });
    }
    this.ready = true;
    void this.countPending();
    const refreshed = this.refreshMe();
    if (!me) await refreshed;
    this.listen();
    if (this.teamId) void this.sync();
    void this.flush();
    return !!this.me;
  }

  async refreshMe() {
    try {
      const me = await api<MeResponse>(v1('/me'));
      this.me = me;
      await kv.set('me', me);
      if (!this.teamId || !me.memberships.some((m) => m.team.id === this.teamId))
        await this.selectTeam(me.memberships[0]?.team.id ?? null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) await this.signedOut();
    }
  }

  async selectTeam(teamId: string | null, opts: { sync?: boolean } = {}) {
    this.teamId = teamId;
    await kv.set('teamId', teamId);
    if (!teamId) {
      this.snap = null;
      theme.applyTeam(null);
      return;
    }
    const cached = await (await db()).get('teams', teamId).catch(() => undefined);
    if (this.teamId !== teamId) return; // switched again meanwhile
    this.snap = cached ? await this.withPending(cached) : null;
    const t = cached?.team ?? this.me?.memberships.find((m) => m.team.id === teamId)?.team;
    theme.applyTeam(t?.colors ?? null);
    if (opts.sync !== false) await this.sync();
  }

  /** Delta sync for the current team. Concurrent callers share one request per team. */
  sync(): Promise<void> {
    const teamId = this.teamId;
    if (!teamId) return Promise.resolve();
    const running = this.syncs.get(teamId);
    if (running) return running;
    const p = this.syncTeam(teamId).finally(() => this.syncs.delete(teamId));
    this.syncs.set(teamId, p);
    return p;
  }

  private async syncTeam(teamId: string) {
    const status = (s: SyncStatus) => {
      if (this.teamId === teamId) this.status = s;
    };
    status('syncing');
    try {
      // Merge onto the stored server-confirmed snapshot (never onto optimistic/demo state),
      // so a rejected write can still be rolled back.
      const prev = (await steady(() => loadSnapshot(teamId)).catch(() => undefined)) ?? null;
      const since = needsFullSync(prev) ? 0 : (prev?.cursor ?? 0);
      const res = await api<SyncResponse>(
        v1(`/teams/${teamId}/sync?since=${since}&caps=proposals`),
      );
      let merged = mergeSync(prev, res);
      const fresh = merged;
      await steady(() =>
        updateSnapshot(teamId, (stored) => (merged = keepNewer(prev, stored, fresh))),
      ).catch((e) => console.warn('Could not cache team data', e));
      await this.show(teamId, merged);
      if (this.teamId === teamId) theme.applyTeam(merged.team.colors);
      status(this.pending ? 'pending' : 'synced');
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) await this.lostTeam(teamId);
      else if (e instanceof ApiError && e.status === 401) await this.signedOut();
      else status(e instanceof ApiError && e.code === 'network' ? 'offline' : 'error');
    }
  }

  /**
   * Put the stored copy on screen, with unsent changes on top. When several finish together the
   * last one wins, and it reads everything the others stored.
   */
  private async show(teamId: string, fallback?: TeamSnapshot) {
    if (this.teamId !== teamId) return; // must not cancel the current team's
    const n = ++this.shows;
    let added: number;
    let next: TeamSnapshot | undefined;
    do {
      added = this.added;
      const stored = (await steady(() => loadSnapshot(teamId)).catch(() => undefined)) ?? fallback;
      next = stored && (await this.withPending(stored));
    } while (added !== this.added);
    if (next && n === this.shows && this.teamId === teamId) this.snap = next;
  }

  private async lostTeam(teamId: string) {
    const name =
      this.snap?.team.name ??
      this.me?.memberships.find((m) => m.team.id === teamId)?.team.name ??
      'the team';
    await (await db()).delete('teams', teamId).catch(() => {});
    await clearMediaCaches();
    toasts.show(`You've been removed from ${name}`, { tone: 'warn', timeout: 8000 });
    await this.refreshMe();
  }

  async signedOut() {
    this.demoOps = [];
    this.me = null;
    this.snap = null;
    this.teamId = null;
    await clearAll().catch(() => {});
    theme.applyTeam(null);
    try {
      localStorage.removeItem('pp:session');
    } catch {}
  }

  async signedIn() {
    // Never let the demo's cached data or on-device edits leak into a real account (or vice versa).
    // The previous user may only be known from IndexedDB (e.g. /signin on a fresh page load).
    const prev = this.me ?? (await kv.get<MeResponse>('me'));
    const next = await api<MeResponse>(v1('/me')).catch(() => null);
    this.demoOps = [];
    if (prev && (!next || prev.user.id !== next.user.id || prev.demo || next.demo)) {
      await clearAll().catch(() => {});
      this.snap = null;
      this.teamId = null;
      this.me = null;
    }
    try {
      localStorage.setItem('pp:session', '1');
    } catch {}
    await this.refreshMe();
    if (this.teamId) await this.sync();
  }

  /** Re-apply queued optimistic changes on top of a server snapshot. */
  private async withPending(s: TeamSnapshot): Promise<TeamSnapshot> {
    const queued = await this.outbox(s.teamId);
    const ids = new Set(queued.map((e) => e.id));
    const entries = [
      ...queued,
      ...[...this.adding].filter((e) => e.teamId === s.teamId && !ids.has(e.id)),
    ];
    const pending = entries.reduce((acc, e) => applyOps(acc, e.optimistic ?? []), s);
    return this.demo ? applyOps(pending, this.demoOps) : pending;
  }

  /** The queue as stored. Rejects when the device can't say, which isn't the same as empty. */
  private async queued(teamId?: string): Promise<OutboxEntry[]> {
    const all = await steady(async () => {
      const d = await db();
      return teamId ? d.getAllFromIndex('outbox', 'team', teamId) : d.getAll('outbox');
    });
    for (const e of all) if (e.seq !== undefined && this.direct.has(e.id)) this.done.add(e.seq);
    return all.filter((e) => e.seq === undefined || !this.done.has(e.seq));
  }
  private outbox(teamId?: string): Promise<OutboxEntry[]> {
    return this.queued(teamId).catch(() => []);
  }

  /** Take an entry out of the queue. If the device won't, it's remembered and never sent again. */
  private async unqueue(seq: number | undefined) {
    if (seq === undefined) return;
    this.done.add(seq);
    try {
      await steady(async () => (await db()).delete('outbox', seq));
      this.done.delete(seq);
    } catch {
      /* `flush` tries again */
    }
  }

  private async countPending() {
    try {
      const queued = await this.queued();
      const ids = new Set(queued.map((e) => e.id));
      this.pending = queued.length + [...this.adding].filter((e) => !ids.has(e.id)).length;
    } catch {
      return; // unknown: what was waiting still is
    }
    if (this.pending && this.status === 'synced') this.status = 'pending';
  }

  onConflict(fn: ConflictListener) {
    this.conflictListeners.add(fn);
    return () => this.conflictListeners.delete(fn);
  }

  /**
   * Resolves when the queued write `id` ends. Ask before calling `mutate` with that id. It stays
   * open while the write waits (offline), and in demo mode, where nothing is sent.
   */
  outcome(id: string): Promise<Outcome> {
    return new Promise((resolve) => this.outcomes.set(id, resolve));
  }
  private settle(id: string, o: Outcome, relay = true) {
    if (relay) this.channel?.postMessage({ id, o });
    this.outcomes.get(id)?.(o);
    this.outcomes.delete(id);
  }

  /**
   * Follow this device's own saves from version `v` of a row to the version they led to. Someone
   * else's save breaks the chain, so what was based on `v` is then out of date. Kept in IndexedDB
   * too: another tab may do the sending, and drafts outlive a reload.
   */
  async ownVersion(entity: VersionedEntity, id: string, v: number): Promise<number> {
    const key = `${entity}:${id}`;
    const stored = await this.storedOwn(key).catch(() => ({}));
    return follow({ ...stored, ...this.ownVersions[key] }, v);
  }
  private async recordOwn(entity: VersionedEntity, id: string, from: number, to: number) {
    const key = `${entity}:${id}`;
    this.ownVersions[key] = { ...this.ownVersions[key], [from]: to };
    const stored = await this.storedOwn(key).catch(() => ({}));
    const chain = { ...stored, ...this.ownVersions[key] };
    this.ownVersions[key] = chain;
    await steady(async () => (await db()).put('kv', chain, `own:${key}`)).catch(() => {});
  }
  /** Rejects when the device can't say, which isn't the same as no saves of our own. */
  private storedOwn(key: string): Promise<Record<number, number>> {
    return steady(async () => {
      const chain = await (await db()).get('kv', `own:${key}`);
      return (chain ?? {}) as Record<number, number>;
    });
  }

  /**
   * Queue a write. The optimistic ops apply now; the request is sent by the outbox (with
   * If-Match resolved at send time for versioned entities).
   */
  async mutate(
    entry: Omit<OutboxEntry, 'createdAt' | 'attempts' | 'nextAt' | 'teamId' | 'id'> & {
      teamId?: string;
      id?: string;
      /** Hold the request this long before sending (an undo window). It's stored straight away,
       *  so closing the app can't lose it; `cancel(id)` takes it back. */
      delayMs?: number;
    },
  ): Promise<string | undefined> {
    // Callers often pass component state ($state proxies), which IndexedDB can't clone: store plain
    // data. (This crashed saving a member's positions after the request had gone out.)
    const delayMs = entry.delayMs ?? 0;
    delete (entry as { delayMs?: number }).delayMs;
    entry = $state.snapshot(entry) as typeof entry;
    const teamId = entry.teamId ?? this.teamId;
    if (!teamId) throw new Error('No team selected');
    if (entry.versionOf && entry.baseVersion === undefined) {
      const rows = this.snap?.teamId === teamId ? this.snap.rows : undefined;
      const row = (
        rows?.[entry.versionOf.entity] as Record<string, { version?: number }> | undefined
      )?.[entry.versionOf.id];
      entry = { ...entry, baseVersion: row?.version ?? 0 };
    }
    if (this.demo) {
      // Demo: show the change straight away, keep it on this device, never send it.
      const ops = entry.optimistic ?? [];
      this.demoOps.push(...ops);
      if (this.snap && this.snap.teamId === teamId) this.snap = applyOps(this.snap, ops);
      if (!this.demoToastShown) {
        this.demoToastShown = true;
        toasts.show("Demo team: your changes stay on this device and aren't saved.", {
          timeout: 5000,
        });
      }
      return;
    }
    const full: OutboxEntry = {
      ...entry,
      id: entry.id ?? crypto.randomUUID(),
      teamId,
      createdAt: Date.now(),
      attempts: 0,
      nextAt: delayMs > 0 ? Date.now() + delayMs : 0,
    };
    if (this.snap && this.snap.teamId === teamId && full.optimistic)
      this.snap = applyOps(this.snap, full.optimistic);
    this.adding.add(full);
    this.pending++;
    this.status = this.online ? 'pending' : 'offline';
    let tried = false;
    try {
      await steady(async () => {
        const again = tried;
        tried = true;
        const tx = (await db()).transaction('outbox', 'readwrite');
        // Written at once: reading first leaves a moment in which closing the app loses it. Only a
        // second try has to look, as the first may have been stored after all.
        if (!again || !(await tx.store.getAll()).some((x) => x.id === full.id))
          await tx.store.add(full);
        await tx.done;
      });
    } catch {
      // No IndexedDB (private mode), or it doesn't answer: send directly, and only once.
      this.direct.add(full.id);
      await this.send(full);
      this.pending = Math.max(0, this.pending - 1);
      if (!this.pending && this.status === 'pending') this.status = 'synced';
      return full.id;
    } finally {
      this.adding.delete(full);
      this.added++;
    }
    void this.flush();
    return full.id;
  }

  /** Remove a queued entry that hasn't been sent yet (instant undo). Returns true if it was found. */
  async cancel(id: string): Promise<boolean> {
    const all = await this.queued();
    const d = await db();
    const e = all.find((x) => x.id === id);
    if (!e?.seq || this.sending === id) return false;
    await d.delete('outbox', e.seq);
    this.pending = Math.max(0, this.pending - 1);
    await this.show(e.teamId);
    return true;
  }

  /** Send held (undo-window) entries now, e.g. when the app goes to the background. */
  async flushNow() {
    const d = await db().catch(() => null);
    if (!d) return;
    const now = Date.now();
    for (const e of await d.getAll('outbox'))
      if (e.attempts === 0 && e.nextAt > now && e.seq !== undefined)
        await d.put('outbox', { ...e, nextAt: 0 });
    await this.flush();
  }

  async flush() {
    if (!this.online) return;
    if (this.flushing) {
      // Look once more when this run ends: it may already have read the queue.
      this.flushAgain = true;
      return;
    }
    this.flushing = true;
    this.flushAgain = false;
    let ran = false;
    const run = async () => {
      ran = true;
      this.tryAgain = false;
      try {
        for (const seq of [...this.done]) await this.unqueue(seq);
        // `keep` entries (the match log) and the rest don't wait for each other: a log the server
        // can't take must not hold up a team edit, nor an edit's undo window the log.
        let keepDown = false;
        let restDown = false;
        for (;;) {
          const entries = await this.queued().catch(() => null);
          if (!entries) {
            this.tryAgain = this.pending > 0;
            break;
          }
          entries.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
          const first = entries.find((x) => !x.keep); // these go strictly in order
          const can = entries.filter((x) => (x.keep ? !keepDown : x === first && !restDown));
          const now = Date.now();
          const next = can.find((x) => x.nextAt <= now);
          if (!next) {
            const waiting = entries.filter((x) => x.keep || x === first).map((x) => x.nextAt);
            const soonest = Math.min(...waiting.filter((t) => t > now));
            if (soonest < Infinity) this.wakeAt(soonest);
            break;
          }
          if (await this.send(next)) continue;
          if (next.keep) keepDown = true;
          else restDown = true;
        }
      } finally {
        this.flushing = false;
        if (this.tryAgain) this.retryLater();
        await this.countPending();
        if (!this.pending && this.status === 'pending') this.status = 'synced';
        if (this.flushAgain) void this.flush();
      }
    };
    try {
      if ('locks' in navigator) await navigator.locks.request('pp-outbox', run);
      else await run();
    } finally {
      if (!ran) this.flushing = false; // the lock was refused: don't look busy for ever
    }
  }

  /** Flush again when the next waiting entry is due. */
  private wakeAt(at: number) {
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = setTimeout(() => void this.flush(), Math.max(0, at - Date.now()));
  }

  /** The connection dropped: try again soon, without waiting for another tap. */
  private retryLater() {
    if (this.retryTimer) return; // already going to
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flush();
    }, this.retryMs);
    this.retryMs = Math.min(SYNC_EVERY, this.retryMs * 2);
  }

  /** Later queued changes to the same row as `e` that match, taken out of the queue. */
  private async dropLater(e: OutboxEntry, o: Outcome, only: (x: OutboxEntry) => boolean) {
    const vo = e.versionOf;
    if (!vo) return;
    for (const x of await this.outbox(e.teamId)) {
      if (x.seq === undefined || x.id === e.id || !only(x)) continue;
      if (x.versionOf?.entity !== vo.entity || x.versionOf.id !== vo.id) continue;
      await this.unqueue(x.seq);
      this.settle(x.id, o);
    }
  }

  /**
   * Note in the queue that this is about to be sent, so a retry can tell its own save from someone
   * else's. A write that changes nothing isn't marked: a row that already matches proves nothing.
   * Returns undefined if the entry is no longer queued.
   */
  private async markTried(e: OutboxEntry, version: number): Promise<OutboxEntry | undefined> {
    const { seq, versionOf: vo } = e;
    if (seq === undefined || !vo) return e;
    try {
      return await steady(async () => {
        const row = (await loadSnapshot(e.teamId))?.rows[vo.entity]?.[vo.id];
        const tried = !(row && row.version === version && holds(row, e.expect ?? e.body));
        const tx = (await db()).transaction('outbox', 'readwrite');
        const queued = await tx.store.get(seq);
        const next = queued && { ...queued, tried };
        if (next) await tx.store.put(next);
        await tx.done;
        return next;
      });
    } catch {
      return e;
    }
  }

  /**
   * Send one entry. Returns false when the queue should pause (offline/backoff). Every step ends,
   * even if storage or the server never answers: nothing else is sent until this returns.
   */
  private async send(e: OutboxEntry): Promise<boolean> {
    const drop = () => this.unqueue(e.seq);
    let ifMatch: number | null = null;
    if (e.versionOf && e.baseVersion !== undefined) {
      // Follow our own earlier successful writes to this row (chained edits), nothing else.
      const key = `${e.versionOf.entity}:${e.versionOf.id}`;
      const stored = await this.storedOwn(key).catch(() => null);
      if (!stored && e.seq !== undefined) {
        // Can't tell which version our last save led to. Wait, rather than send this with an old
        // one and have our own save taken for someone else's.
        this.tryAgain = true;
        return false;
      }
      ifMatch = follow({ ...stored, ...this.ownVersions[key] }, e.baseVersion ?? 0) || null;
    } else if (e.versionOf) {
      // Entries queued by an older app version: resolve from the cache as before.
      const s =
        e.teamId === this.snap?.teamId
          ? this.snap
          : await steady(() => loadSnapshot(e.teamId)).catch(() => undefined);
      const row = (
        s?.rows[e.versionOf.entity] as Record<string, { version?: number }> | undefined
      )?.[e.versionOf.id];
      ifMatch = row?.version ?? null;
    }
    const responseKey =
      e.versionOf &&
      Object.entries(VERSIONED_RESPONSE_KEYS).find(([, ent]) => ent === e.versionOf!.entity)?.[0];
    const landed = async (res: Record<string, unknown> | null) => {
      this.retryMs = RETRY_FIRST_MS;
      if (this.retryTimer) clearTimeout(this.retryTimer); // the wait it was set for is over
      this.retryTimer = null;
      if (this.status === 'offline' || this.status === 'error') this.status = 'pending';
      const version = responseKey ? versionOf(res?.[responseKey]) : undefined;
      if (e.versionOf && version)
        await this.recordOwn(e.versionOf.entity, e.versionOf.id, ifMatch ?? 0, version);
      await drop();
      this.sending = null;
      const { draft } = e;
      if (draft) await steady(() => dropDraft(draft)).catch(() => {});
      await this.absorb(e.teamId, res, e);
      this.settle(e.id, 'sent');
      return true;
    };
    this.sending = e.id;
    const triedBefore = !!e.tried;
    if (e.versionOf && ifMatch && !triedBefore) {
      const marked = await this.markTried(e, ifMatch);
      if (!marked) {
        this.sending = null;
        return true; // taken back (undo) just before it was sent
      }
      e = marked;
    }
    try {
      const res = await api<Record<string, unknown>>(e.path, {
        method: e.method,
        body: e.body,
        ifMatch,
        signal: AbortSignal.timeout?.(e.keep ? SEND_MAX_MS.keep : SEND_MAX_MS.other),
      });
      return await landed(res);
    } catch (err) {
      if (!(err instanceof ApiError) || err.retryable) this.sending = null;
      if (!(err instanceof ApiError)) throw err;
      if (err.retryable) {
        if (e.seq === undefined) {
          // Private mode: there's no queue to keep it in.
          if (!e.keep && !e.quiet) toasts.error(`${e.label} didn't save: ${err.message}`);
          this.settle(e.id, 'failed');
          return false;
        }
        if (err.code === 'network') {
          this.status = 'offline';
          this.tryAgain = true;
          return false;
        }
        const attempts = e.attempts + 1;
        if (attempts >= MAX_SERVER_RETRIES && !e.keep) {
          await drop();
          this.settle(e.id, 'failed');
          await this.dropLater(e, 'failed', (x) => !!x.needsEarlier);
          if (!e.quiet)
            toasts.error(`${e.label} couldn't be saved after several tries, so it was discarded.`);
          void this.resync(e.teamId);
          return true;
        }
        const backoff = Math.min(60_000, 1000 * 2 ** attempts) * (0.75 + Math.random() * 0.5);
        const later = { ...e, attempts, nextAt: Date.now() + backoff };
        await steady(async () => (await db()).put('outbox', later)).catch(() => {});
        this.status = 'error';
        return false;
      }
      const latest =
        err.status === 409 && e.versionOf
          ? (err.extra.latest as { id: string; version?: number } | undefined)
          : undefined;
      // The answer to an earlier try was lost, but the save itself landed: the only change since our
      // version is the one we're sending. That isn't someone else's.
      if (
        triedBefore &&
        latest &&
        ifMatch &&
        latest.version === ifMatch + 1 &&
        holds(latest, e.expect ?? e.body)
      )
        return await landed({ [responseKey!]: latest });
      await drop();
      this.sending = null;
      if (err.status === 401) {
        await this.signedOut();
        return false;
      }
      if (latest && e.versionOf) {
        const { entity } = e.versionOf;
        await this.putRow(e.teamId, entity, latest.id, latest);
        // Later queued edits were based on our stale copy: drop them rather than overwrite theirs.
        await this.dropLater(e, 'conflict', () => true);
        const choosing = [...this.conflictListeners].map((fn) => fn(entity, latest)).some(Boolean);
        toasts.show(
          `${e.label}: someone else changed this at the same time.` +
            (e.draft && !choosing ? ' Your version is still in the designer.' : ''),
          { tone: 'warn', timeout: 7000 },
        );
        this.settle(e.id, 'conflict');
      } else {
        const said = `${e.path} ${err.message}`;
        if (!e.quiet && !this.refused.has(said))
          toasts.error(`${e.label} didn't save: ${err.message}`);
        if (e.keep) this.refused.add(said);
        this.settle(e.id, 'failed');
        await this.dropLater(e, 'failed', (x) => !!x.needsEarlier);
        if (err.status === 404 && e.path.includes(`/teams/${e.teamId}/sync`))
          await this.lostTeam(e.teamId);
      }
      // Re-derive the snapshot so failed optimistic changes are rolled back.
      void this.resync(e.teamId);
      return true;
    }
  }

  private async resync(teamId: string) {
    await this.show(teamId);
    if (this.teamId === teamId) await this.sync();
  }

  /** Fold a write's response (e.g. a new version) into the stored snapshot. */
  private async absorb(teamId: string, res: Record<string, unknown> | null, e: OutboxEntry) {
    const next = await steady(() =>
      updateSnapshot(teamId, (stored) => stored && applyLanded(stored, e.optimistic ?? [], res)),
    ).catch(() => undefined);
    if (next) await this.show(teamId, next);
  }

  async putRow(teamId: string, entity: keyof TeamSnapshot['rows'], key: string, value: unknown) {
    const put: Optimistic[] = [{ op: 'put', entity, key, value }];
    await steady(() => updateSnapshot(teamId, (stored) => stored && applyOps(stored, put))).catch(
      () => {},
    );
    if (this.snap?.teamId === teamId) this.snap = applyOps(this.snap, put);
  }

  private listen() {
    if ('BroadcastChannel' in globalThis) {
      this.channel = new BroadcastChannel('pp-outcomes');
      this.channel.onmessage = (m: MessageEvent<{ id: string; o: Outcome }>) =>
        this.settle(m.data.id, m.data.o, false);
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void this.sync();
        void this.flush();
        this.startTimer();
      } else this.stopTimer();
    };
    document.addEventListener('visibilitychange', onVisible);
    addEventListener('online', () => {
      this.online = true;
      this.status = this.pending ? 'pending' : 'synced';
      void this.flush();
      void this.sync();
    });
    addEventListener('offline', () => {
      this.online = false;
      this.status = 'offline';
    });
    addEventListener('focus', () => {
      void this.sync();
      void this.flush();
    });
    this.startTimer();
  }
  private startTimer() {
    this.stopTimer();
    this.timer = setInterval(() => {
      void this.sync();
      void this.flush();
    }, SYNC_EVERY);
  }
  private stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

export const app = new AppState();
/** A second copy of the app state, as another tab or a reload would have (tests). */
export const newApp = () => new AppState();
export { mergeSync, applyOps };
