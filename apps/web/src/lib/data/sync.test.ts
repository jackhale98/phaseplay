/** The sync queue against a scripted server: what's sent, in what order, and what's on screen. */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncResponse, TeamEvent } from '@phaseplay/shared';
import { newApp } from './app.svelte';
import { clearAll, db, dropDraft, kv, loadSnapshot, type OutboxEntry } from './idb';
import { theme } from '#lib/stores/theme.svelte';
import { toasts } from '#lib/stores/toast.svelte';

type App = ReturnType<typeof newApp>;
type Req = { method: string; path: string; ifMatch: string | null; body: any };
type Answer = { status?: number; body: unknown } | 'drop';
type Handler = (r: Req) => Answer | Promise<Answer>;

let handler: Handler;
let sent: Req[] = [];
const writes = () => sent.filter((r) => r.method !== 'GET');

const event = (id: string, version: number, extra: Partial<TeamEvent> = {}) =>
  ({
    id,
    title: 'Game',
    notes: null,
    version,
    updatedAt: version,
    deletedAt: null,
    ...extra,
  }) as TeamEvent;

function answer(teamId: string, rows: Partial<SyncResponse> = {}, cursor = 100): Answer {
  const empty = { members: [], roles: [], seasons: [], events: [], rsvps: [], rsvpCounts: {} };
  const more = { options: [], answers: [], answerCounts: {}, sheets: [], plays: [], drills: [] };
  const rest = { plans: [], items: [], handoffs: [], cursor, full: true };
  const team = { id: teamId, name: `Team ${teamId}`, colors: null, timezone: 'UTC' };
  const me = { id: 'm1', role: 'coach', roleIds: [] };
  return { body: { ...empty, ...more, ...rest, team, me, ...rows } };
}
const conflict = (latest: unknown): Answer => ({
  status: 409,
  body: { error: { code: 'conflict', message: 'Someone else changed this', latest } },
});
/** A promise to hold an answer back with. */
function gate() {
  let open = () => {};
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

/** Each is like another tab on the same queue, so a finished test's must not keep sending. */
const started: App[] = [];
async function start(teamId = 'A') {
  const app = newApp();
  started.push(app);
  app.me = { user: { id: 'u1' }, memberships: [] } as unknown as App['me'];
  await app.selectTeam(teamId);
  return app;
}
const edit = (app: App, body: Record<string, unknown>, more: Partial<OutboxEntry> = {}) =>
  app.mutate({
    method: 'PATCH',
    path: '/api/v1/teams/A/events/e1',
    body,
    label: 'Event',
    versionOf: { entity: 'events', id: 'e1' },
    optimistic: [{ op: 'patch', entity: 'events', key: 'e1', value: body }],
    ...more,
  });
const queue = async () => (await db()).getAll('outbox');
const drained = () => vi.waitFor(async () => expect(await queue()).toHaveLength(0));

beforeEach(async () => {
  await clearAll();
  vi.spyOn(theme, 'applyTeam').mockImplementation(() => {}); // needs a page
  sent = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const r: Req = {
      method: init.method ?? 'GET',
      path,
      ifMatch: headers['if-match'] ?? null,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    };
    sent.push(r);
    const a = await handler(r);
    if (a === 'drop') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200 });
  });
});
afterEach(() => {
  for (const app of started.splice(0)) app.online = false;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('sync answers that arrive late', () => {
  it("doesn't undo a save that landed while it was on its way", async () => {
    let syncs = 0;
    const held = gate();
    handler = async (r) => {
      if (r.method === 'PATCH') return { body: { event: event('e1', 2, { title: 'New' }) } };
      if (++syncs === 2) await held.wait; // read before the save, answered after it
      return answer('A', { events: [event('e1', 1)] });
    };
    const app = await start();
    const late = app.sync();
    await vi.waitFor(() => expect(syncs).toBe(2));
    await edit(app, { title: 'New' });
    await drained();
    held.open();
    await late;
    expect(app.snap!.rows.events.e1).toMatchObject({ title: 'New', version: 2 });
    expect((await loadSnapshot('A'))!.rows.events.e1!.version).toBe(2);
  });

  it("still takes someone else's later change, a deletion, and new rows", async () => {
    let syncs = 0;
    const held = gate();
    let late: SyncResponse['events'] = [];
    handler = async (r) => {
      if (r.method === 'PATCH') return { body: { event: event('e1', 2, { title: 'Mine' }) } };
      if (++syncs % 2) return answer('A', { events: [event('e1', 1)] });
      await held.wait;
      return answer('A', { full: false, events: late }, 200);
    };
    const app = await start();
    const p = app.sync();
    await vi.waitFor(() => expect(syncs).toBe(2));
    await edit(app, { title: 'Mine' });
    await drained();
    late = [event('e1', 3, { title: 'Theirs' }), event('e2', 1)];
    held.open();
    await p;
    expect(app.snap!.rows.events.e1!.title).toBe('Theirs');
    expect(app.snap!.rows.events.e2).toBeDefined();
  });

  it("doesn't bring back a row someone deleted while our save was landing", async () => {
    let syncs = 0;
    const held = gate();
    handler = async (r) => {
      if (r.method === 'PATCH') return { body: { event: event('e1', 2) } };
      if (++syncs === 1) return answer('A', { events: [event('e1', 1)] });
      await held.wait;
      return answer('A', { full: false, events: [event('e1', 3, { deletedAt: 5 })] }, 200);
    };
    const app = await start();
    const p = app.sync();
    await vi.waitFor(() => expect(syncs).toBe(2));
    await edit(app, { title: 'Mine' });
    await drained();
    held.open();
    await p;
    expect(app.snap!.rows.events.e1).toBeUndefined();
  });
});

describe('switching teams', () => {
  it("syncs the new team without waiting for the old one's answer", async () => {
    const held = gate();
    handler = async (r) => {
      if (r.path.includes('/teams/A/')) await held.wait;
      return answer(r.path.includes('/teams/A/') ? 'A' : 'B', { events: [event('e1', 1)] });
    };
    const app = newApp();
    app.me = { user: { id: 'u1' }, memberships: [] } as unknown as App['me'];
    const first = app.selectTeam('A');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await app.selectTeam('B');
    expect(app.snap?.teamId).toBe('B');
    expect(app.status).toBe('synced');
    held.open();
    await first;
    expect(app.snap?.teamId).toBe('B');
  });

  it("the old team's answer landing alongside doesn't blank the new team", async () => {
    for (let i = 0; i < 10; i++) {
      await clearAll();
      const [a, b] = [gate(), gate()];
      sent = [];
      handler = async (r) => {
        const t = r.path.includes('/teams/A/') ? 'A' : 'B';
        await (t === 'A' ? a : b).wait;
        return answer(t);
      };
      const app = newApp();
      app.me = { user: { id: 'u1' }, memberships: [] } as unknown as App['me'];
      const first = app.selectTeam('A');
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      const second = app.selectTeam('B');
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      b.open();
      a.open();
      await Promise.all([first, second]);
      expect(app.snap?.teamId).toBe('B');
    }
  });

  it('being removed from a team moves on to the next one and keeps syncing', async () => {
    let removed = false;
    handler = (r) => {
      if (r.path.endsWith('/me'))
        return { body: { user: { id: 'u1' }, memberships: [{ team: { id: 'B' } }] } };
      if (r.path.includes('/teams/A/') && removed)
        return { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } };
      return answer(r.path.includes('/teams/A/') ? 'A' : 'B');
    };
    const app = await start();
    removed = true;
    await app.sync();
    expect(app.snap?.teamId).toBe('B');
    const before = sent.length;
    await app.sync();
    expect(sent.length).toBe(before + 1);
  });
});

describe('a dropped connection', () => {
  it('is retried on its own, in order, without another tap', async () => {
    let up = true;
    handler = (r) =>
      !up ? 'drop' : r.method === 'GET' ? answer('A', { events: [event('e1', 1)] }) : { body: {} };
    const app = await start();
    up = false;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await edit(app, { status: 'yes' }, { versionOf: undefined, label: 'Reply' });
    await vi.waitFor(() => expect(writes()).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(2100);
    await vi.waitFor(() => expect(writes()).toHaveLength(2)); // still down
    up = true;
    await vi.advanceTimersByTimeAsync(4100);
    await vi.waitFor(async () => expect(await queue()).toHaveLength(0));
    expect(writes()).toHaveLength(3);
    vi.useRealTimers();
    await vi.waitFor(() => expect(app.status).toBe('synced'));
  });

  it("undo can't claim to take back a write the server already has", async () => {
    let accepted = false;
    handler = (r) => {
      if (r.method === 'GET') return answer('A', { events: [event('e1', 1)] });
      accepted = true;
      return { body: { event: event('e1', 2) } };
    };
    for (let i = 0; i < 15; i++) {
      await clearAll();
      accepted = false;
      const app = await start();
      const id = crypto.randomUUID();
      const end = app.outcome(id);
      void edit(app, { title: 'New' }, { id });
      await vi.waitFor(() => expect(accepted).toBe(true), { interval: 0 });
      for (let j = 0; j < i; j++) await Promise.resolve();
      expect(await app.cancel(id)).toBe(false);
      await end;
    }
  });

  it('sends a change made just as the queue was emptying', async () => {
    handler = (r) => (r.method === 'GET' ? answer('A') : { body: {} });
    const app = await start();
    const one = { method: 'POST' as const, path: '/x', label: 'X' };
    await Promise.all(Array.from({ length: 12 }, () => app.mutate({ ...one })));
    await drained();
    expect(writes()).toHaveLength(12);
  });

  it("a save whose answer was lost isn't reported as someone else's", async () => {
    let server = event('e1', 1);
    let lose = true;
    handler = (r) => {
      if (r.method === 'GET') return answer('A', { events: [server] });
      if (Number(r.ifMatch) !== server.version) return conflict(server);
      server = { ...server, ...r.body, version: server.version + 1 };
      if (lose) {
        lose = false;
        return 'drop';
      }
      return { body: { event: server } };
    };
    const app = await start();
    const conflicts = vi.fn();
    app.onConflict(conflicts);
    await edit(app, { title: 'First' });
    await vi.waitFor(() => expect(writes()).toHaveLength(1));
    await edit(app, { notes: 'Second' }); // sends the first again, then this
    await drained();
    expect(conflicts).not.toHaveBeenCalled();
    expect(server).toMatchObject({ title: 'First', notes: 'Second', version: 3 });
  });
});

describe('versions', () => {
  it("someone else's save never passes for ours, even if it holds everything we sent", async () => {
    const theirs = event('e1', 2, { notes: 'Theirs' }); // same title as before
    for (const drop of [false, true]) {
      await clearAll();
      sent = [];
      let tries = 0;
      handler = (r) => {
        if (r.method === 'GET') return answer('A', { events: [event('e1', 1)] });
        return drop && ++tries === 1 ? 'drop' : conflict(theirs);
      };
      const app = await start();
      const id = crypto.randomUUID();
      const end = app.outcome(id);
      await edit(app, { title: 'Game' }, { id }); // saved with nothing changed
      if (drop) {
        await vi.waitFor(() => expect(writes()).toHaveLength(1));
        await app.flush();
      }
      expect(await end).toBe('conflict');
      expect(await app.ownVersion('events', 'e1', 1)).toBe(1);
    }
  });

  it("someone else's save is a conflict, and what we queued on top is not sent", async () => {
    const theirs = event('e1', 5, { title: 'Theirs' });
    handler = (r) =>
      r.method === 'GET' ? answer('A', { events: [event('e1', 4)] }) : conflict(theirs);
    const app = await start();
    const toast = vi.spyOn(toasts, 'show');
    app.online = false;
    const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
    const ends = Promise.all([app.outcome(a), app.outcome(b)]);
    await edit(app, { title: 'Mine' }, { id: a });
    await edit(app, { notes: 'Mine too' }, { id: b });
    app.online = true;
    await app.flush();
    expect(await ends).toEqual(['conflict', 'conflict']);
    expect(writes()).toHaveLength(1);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it('our own saves are followed after a reload and from another tab', async () => {
    let v = 1;
    handler = (r) =>
      r.method === 'GET'
        ? answer('A', { events: [event('e1', 1)] })
        : { body: { event: event('e1', ++v) } };
    await edit(await start(), { title: 'One' }, { baseVersion: 1 });
    await drained();
    const reloaded = newApp();
    expect(await reloaded.ownVersion('events', 'e1', 1)).toBe(2);
    expect(await reloaded.ownVersion('events', 'e1', 3)).toBe(3);
  });

  it("publishing waits for the line-up: if that doesn't save, nothing goes out", async () => {
    handler = (r) =>
      r.method === 'GET'
        ? answer('A', { sheets: [{ id: 's1', version: 1 } as never] })
        : { status: 400, body: { error: { code: 'bad_request', message: 'No' } } };
    const app = await start();
    app.online = false;
    const versionOf = { entity: 'sheets', id: 's1' } as const;
    const id = crypto.randomUUID();
    const end = app.outcome(id);
    await app.mutate({ method: 'PUT', path: '/s', body: { a: 1 }, label: 'Team sheet', versionOf });
    await app.mutate({
      id,
      method: 'POST',
      path: '/s/publish',
      label: 'Publish',
      versionOf,
      needsEarlier: true,
    });
    app.online = true;
    await app.flush();
    expect(await end).toBe('failed');
    expect(writes().map((r) => r.path)).toEqual(['/s']);
  });
});

describe('drafts', () => {
  const put = async (at: number) =>
    (await db()).put('docs', { key: 'draft:x', value: { updatedAt: at }, updatedAt: at });
  const has = async () => !!(await (await db()).get('docs', 'draft:x'));

  it('stay until the save lands, and longer if edited since', async () => {
    await put(10);
    await dropDraft({ key: 'draft:x', at: 9 });
    expect(await has()).toBe(true);
    await dropDraft({ key: 'draft:x', at: 10 });
    expect(await has()).toBe(false);
  });

  it('survive a conflict', async () => {
    handler = (r) =>
      r.method === 'GET'
        ? answer('A', { events: [event('e1', 1)] })
        : conflict(event('e1', 2, { title: 'Theirs' }));
    const app = await start();
    await put(10);
    await edit(app, { title: 'Mine' }, { draft: { key: 'draft:x', at: 10 } });
    await drained();
    expect(await has()).toBe(true);
    expect(await kv.get('own:events:e1')).toBeUndefined();
  });
});

describe('writes that must not be lost (the match log)', () => {
  const log = (app: App, n: number) =>
    app.mutate({
      method: 'POST',
      path: '/api/v1/teams/A/events/e1/match',
      body: { n },
      label: 'Match log',
      keep: true,
    });

  it('stay queued however often the server fails, without holding up other changes', async () => {
    let down = true;
    handler = async (r) => {
      if (r.method === 'GET') return answer('A', { events: [event('e1', 1)] });
      if (r.method === 'PATCH') return { body: { event: event('e1', 2, { title: 'New' }) } };
      return down
        ? { status: 503, body: { error: { code: 'internal', message: 'Down' } } }
        : { body: { ok: true } };
    };
    const app = await start();
    await log(app, 1);
    // Far more tries than anything else gets.
    for (let i = 0; i < 12; i++) {
      await vi.waitFor(async () => expect((await queue())[0]!.attempts).toBe(i + 1));
      const [e] = await queue();
      await (await db()).put('outbox', { ...e!, nextAt: 0 });
      await app.flush();
    }
    expect(await queue()).toHaveLength(1);
    await edit(app, { title: 'New' });
    await vi.waitFor(async () => expect(await queue()).toHaveLength(1));
    expect((await queue())[0]!.label).toBe('Match log');

    down = false;
    const [e] = await queue();
    await (await db()).put('outbox', { ...e!, nextAt: 0 });
    await app.flush();
    await drained();
  });

  it('and the rest of the queue never hold each other up', async () => {
    let logDown = true;
    let teamDown = false;
    const down: Answer = { status: 503, body: { error: { code: 'internal', message: 'Down' } } };
    handler = async (r) => {
      if (r.method === 'GET') return answer('A', { events: [event('e1', 1)] });
      if (r.method === 'PATCH')
        return teamDown ? down : { body: { event: event('e1', 2, { title: 'New' }) } };
      return logDown ? down : { body: { ok: true } };
    };
    const app = await start();
    for (let i = 0; i < 10; i++) await log(app, i);
    await edit(app, { title: 'New' });
    await vi.waitFor(async () =>
      expect((await queue()).filter((e) => e.label === 'Event')).toHaveLength(0),
    );
    expect(await queue()).toHaveLength(10);
    // The other way round: the edit can't land, the log can.
    logDown = false;
    teamDown = true;
    const d = await db();
    for (const e of await queue()) await d.put('outbox', { ...e, nextAt: 0 });
    await edit(app, { title: 'Newer' });
    await vi.waitFor(async () => {
      const left = await queue();
      expect(left.map((e) => e.label)).toEqual(['Event']);
    });
  });

  it('say once that they were refused, however often they are tried again', async () => {
    const errors = vi.spyOn(toasts, 'error');
    handler = async (r) =>
      r.method === 'GET'
        ? answer('A')
        : { status: 409, body: { error: { code: 'conflict', message: 'Confirm it first' } } };
    const app = await start();
    for (let i = 0; i < 5; i++) {
      await log(app, i);
      await drained();
    }
    expect(errors).toHaveBeenCalledTimes(1);
  });

  it('go out after storage stops answering for a while', async () => {
    handler = (r) => (r.method === 'GET' ? answer('A') : { body: { ok: true } });
    const app = await start();
    // One read that never comes back, as after iOS has suspended the app.
    const read = vi.spyOn(IDBObjectStore.prototype, 'getAll');
    read.mockImplementationOnce(() => new (IDBRequest as unknown as new () => IDBRequest)());
    void app.flush();
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    await log(app, 1);
    await vi.waitFor(() => expect(writes()).toHaveLength(1), 8000);
    await drained();
  }, 10_000);

  it('are not sent again while the device will not take them out of the queue', async () => {
    handler = (r) => (r.method === 'GET' ? answer('A') : { body: { ok: true } });
    const app = await start();
    const del = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(() => {
      throw new DOMException('Closing', 'InvalidStateError');
    });
    await log(app, 1);
    await vi.waitFor(() => expect(writes()).toHaveLength(1));
    await log(app, 2);
    await vi.waitFor(() => expect(writes()).toHaveLength(2));
    await app.flush();
    expect(writes()).toHaveLength(2);
    expect(await queue()).toHaveLength(2);
    del.mockRestore();
    await app.flush();
    await drained();
    expect(writes()).toHaveLength(2);
  });

  it('wait once, not twice, when a dropped connection fails both kinds of change', async () => {
    let up = true;
    handler = (r) => {
      if (r.method === 'GET') return answer('A', { events: [event('e1', 1)] });
      return up ? { body: { ok: true } } : 'drop';
    };
    const app = await start();
    up = false;
    await log(app, 1);
    await edit(app, { title: 'New' });
    await vi.waitFor(() => expect(writes().length).toBeGreaterThanOrEqual(2));
    await app.flush();
    const inner = app as unknown as { retryMs: number; retryTimer: unknown };
    expect(inner.retryMs).toBe(4000);
    up = true;
    await app.flush();
    await drained();
    // The next drop starts again from the short wait.
    expect([inner.retryMs, inner.retryTimer]).toEqual([2000, null]);
  });
});

describe('storage that stops answering', () => {
  /** A request that never comes back, as after iOS has suspended the app. */
  const hang = () => new (IDBRequest as unknown as new () => IDBRequest)() as never;
  const serve: Handler = (r) => {
    if (r.method === 'GET') return answer('A', { events: [event('e1', 1)] });
    const v = Number(r.ifMatch ?? 0);
    return { body: { event: event('e1', v + 1, r.body as Partial<TeamEvent>) } };
  };

  it('writes a change before reading anything, so closing the app right after keeps it', async () => {
    handler = serve;
    const app = await start();
    const steps: string[] = [];
    for (const step of ['add', 'get', 'getAll'] as const) {
      const real = IDBObjectStore.prototype[step] as (...a: unknown[]) => IDBRequest;
      vi.spyOn(IDBObjectStore.prototype, step).mockImplementation(function (
        this: IDBObjectStore,
        ...a: unknown[]
      ) {
        if (this.name === 'outbox') steps.push(step);
        return real.apply(this, a) as never;
      });
    }
    await edit(app, { title: 'New' });
    expect(steps[0]).toBe('add');
    await drained();
    expect(writes()).toHaveLength(1);
  });

  it("doesn't lose an ordinary change, or call it synced before it is", async () => {
    handler = serve;
    const app = await start();
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(hang);
    const saving = edit(app, { title: 'New' });
    await new Promise((r) => setTimeout(r, 500));
    expect(app.pending).toBe(1);
    expect(app.status).not.toBe('synced');
    await saving;
    await vi.waitFor(() => expect(writes()).toHaveLength(1), 3000);
    await drained();
    await vi.waitFor(() => expect(app.pending).toBe(0));
  }, 10_000);

  it('sends a change once when it had to go around the queue, and the queue kept it too', async () => {
    handler = serve;
    const app = await start();
    // The queue fails both times it's asked, yet turns out to hold the change.
    const broken = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(() => {
      throw new DOMException('Lost', 'UnknownError');
    });
    await edit(app, { title: 'New' }, { id: 'x1' });
    expect(writes()).toHaveLength(1);
    broken.mockRestore();
    const d = await db();
    await d.add('outbox', {
      id: 'x1',
      teamId: 'A',
      method: 'PATCH',
      path: '/api/v1/teams/A/events/e1',
      body: { title: 'New' },
      label: 'Event',
      createdAt: 1,
      attempts: 0,
      nextAt: 0,
    });
    await app.flush();
    await app.flush();
    await drained();
    expect(writes()).toHaveLength(1);
  });

  it("waits rather than taking our own save for someone else's", async () => {
    handler = serve;
    const first = await start();
    await edit(first, { title: 'One' }, { baseVersion: 1 });
    await drained();
    first.online = false;
    // After a reload, a second change based on the same version: only the stored note links them.
    const app = await start();
    const get = IDBObjectStore.prototype.get;
    let lost = true;
    vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (
      this: IDBObjectStore,
      key,
    ) {
      if (lost && String(key).startsWith('own:')) throw new DOMException('Lost', 'UnknownError');
      return get.call(this, key);
    });
    await edit(app, { notes: 'Two' }, { baseVersion: 1 });
    await app.flush();
    expect(writes()).toHaveLength(1);
    expect(await queue()).toHaveLength(1);
    lost = false;
    await app.flush();
    await drained();
    expect(writes().map((r) => r.ifMatch)).toEqual(['1', '2']);
  });
});
