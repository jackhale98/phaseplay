/** IndexedDB access. One database, small number of stores; all values are plain JSON. */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { MatchEvent, RunEvent } from '@phaseplay/shared';
import type { TeamSnapshot } from './types';

export type OutboxEntry = {
  seq?: number;
  id: string;
  teamId: string;
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  /**
   * Never give up on it, however often the server fails, and let others past while it waits. Only
   * for writes that can land in any order (the append-only match log).
   */
  keep?: boolean;
  /** Resolve If-Match at send time from the cache, so queued edits chain correctly. */
  versionOf?: { entity: VersionedEntity; id: string };
  /**
   * The version the user's edit was based on, pinned when it was made. Sent as If-Match (advanced
   * only through this device's own successful writes), so another person's change is a 409.
   */
  baseVersion?: number | null;
  /** What the row looks like once this write has landed, when that isn't simply `body`. */
  expect?: Record<string, unknown>;
  /** Sent before with no answer, and it would have changed the row: it may have landed. */
  tried?: boolean;
  /** Drop this if an earlier queued change to the same row fails (publishing a sheet that didn't save). */
  needsEarlier?: boolean;
  /** Housekeeping nobody asked for by name: say nothing if the server has no use for it. */
  quiet?: boolean;
  /** The local draft (`docs` key) this write carries. It's kept until the write lands. */
  draft?: DraftRef;
  /** Applied to the cache optimistically and re-applied after every sync until sent. */
  optimistic?: Optimistic[];
  label: string;
  createdAt: number;
  attempts: number;
  nextAt: number;
};

/** A draft as written at `at`: a newer one under the same key has changes this write doesn't. */
export type DraftRef = { key: string; at: number };

export type VersionedEntity = 'events' | 'sheets' | 'plays' | 'drills' | 'plans' | 'items';
export type Optimistic =
  | { op: 'put'; entity: keyof TeamSnapshot['rows']; key: string; value: unknown }
  | { op: 'patch'; entity: keyof TeamSnapshot['rows']; key: string; value: Record<string, unknown> }
  | { op: 'delete'; entity: keyof TeamSnapshot['rows']; key: string };

interface PPDB extends DBSchema {
  kv: { key: string; value: unknown };
  teams: { key: string; value: TeamSnapshot };
  docs: { key: string; value: { key: string; value: unknown; updatedAt: number } };
  outbox: { key: number; value: OutboxEntry; indexes: { team: string } };
  match: { key: string; value: { eventId: string; events: MatchEvent[] } };
  runs: { key: string; value: { planId: string; events: RunEvent[] } };
}

let dbp: Promise<IDBPDatabase<PPDB>> | null = null;

export function db() {
  dbp ??= openDB<PPDB>('phaseplay', 1, {
    upgrade(d) {
      d.createObjectStore('kv');
      d.createObjectStore('teams');
      d.createObjectStore('docs', { keyPath: 'key' });
      const o = d.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
      o.createIndex('team', 'teamId');
      d.createObjectStore('match', { keyPath: 'eventId' });
      d.createObjectStore('runs', { keyPath: 'planId' });
    },
    blocking() {
      // A newer tab upgraded the schema; close so it can proceed.
      void dbp?.then((x) => x.close());
      dbp = null;
    },
    terminated() {
      // Phones can cut the connection while the app is in the background: open a new one.
      dbp = null;
    },
  });
  const opening = dbp;
  opening.catch(() => {
    if (dbp === opening) dbp = null; // try again next time, rather than fail for good
  });
  return dbp;
}
/** Give up on storage that never answers (iOS can leave it hanging after the app was suspended). */
export async function within<T>(p: Promise<T>, ms = 3000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, no) => {
        timer = setTimeout(() => no(new Error('Storage did not answer')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Drop the current connection, so the next `db()` opens a fresh one (after an unexplained failure). */
export function reopenDb() {
  void dbp?.then((x) => x.close()).catch(() => {});
  dbp = null;
}

/**
 * A storage step that always ends: given up on if it doesn't answer, then tried once more on a
 * fresh connection. `step` must call `db()` itself and be safe to run twice.
 */
export async function steady<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await within(step());
  } catch {
    reopenDb();
    return await within(step());
  }
}

export const kv = {
  async get<T>(key: string): Promise<T | undefined> {
    try {
      return (await (await db()).get('kv', key)) as T | undefined;
    } catch {
      return undefined;
    }
  },
  async set(key: string, value: unknown) {
    try {
      await (await db()).put('kv', value, key);
    } catch {
      /* private mode or quota: the app still works online */
    }
  },
  async del(key: string) {
    try {
      await (await db()).delete('kv', key);
    } catch {}
  },
};

/** The `teams` store uses out-of-line keys: always write snapshots through these helpers. */
export async function saveSnapshot(s: TeamSnapshot): Promise<void> {
  await (await db()).put('teams', s, s.teamId);
}
/**
 * Change a stored snapshot in one transaction, so a sync, a finished write and other tabs can't
 * overwrite each other's work. `fn` returns what to store, or undefined to leave it alone.
 */
export async function updateSnapshot(
  teamId: string,
  fn: (stored: TeamSnapshot | undefined) => TeamSnapshot | undefined,
): Promise<TeamSnapshot | undefined> {
  const tx = (await db()).transaction('teams', 'readwrite');
  const stored = await tx.store.get(teamId);
  const next = fn(stored);
  if (next) await tx.store.put({ ...next, rev: (stored?.rev ?? 0) + 1 }, teamId);
  await tx.done;
  return next;
}
export async function loadSnapshot(teamId: string): Promise<TeamSnapshot | undefined> {
  return (await db()).get('teams', teamId);
}

/** A write has landed: its draft is no longer needed, unless it has been edited since. */
export async function dropDraft({ key, at }: DraftRef): Promise<void> {
  const tx = (await db()).transaction('docs', 'readwrite');
  const doc = await tx.store.get(key);
  if (doc && ((doc.value as { updatedAt?: number })?.updatedAt ?? 0) <= at)
    await tx.store.delete(key);
  await tx.done;
}

export async function clearAll() {
  const d = await db();
  await Promise.all(
    (['kv', 'teams', 'docs', 'outbox', 'match', 'runs'] as const).map((s) => d.clear(s)),
  );
  await clearMediaCaches();
}

/** Playbook images the service worker kept for offline use (they belong to this account/team). */
export async function clearMediaCaches() {
  try {
    await Promise.all(['pp-media', 'pp-media-thumbs'].map((k) => caches.delete(k)));
  } catch {}
}
