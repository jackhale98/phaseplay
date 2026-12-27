import { describe, expect, it } from 'vitest';
import type { MatchEvent, MatchPayload } from '@phaseplay/shared';
import { createEvent } from './log';
import { MatchSync, type MatchSyncDeps } from './sync';

/** A fake device (IDB + outbox) and server. The outbox only delivers while online. */
function world() {
  const server = new Map<string, MatchEvent>();
  const sent: string[] = [];
  let online = true;
  const outbox: MatchEvent[][] = [];
  const local = new Map<string, MatchEvent[]>();
  const landed = new Map<MatchEvent[], () => void>();
  const deliver = () => {
    while (online && outbox.length) {
      const batch = outbox.shift()!;
      for (const e of batch) {
        sent.push(e.id);
        if (!server.has(e.id)) server.set(e.id, e); // idempotent by id
      }
      landed.get(batch)?.();
    }
  };
  const deps: MatchSyncDeps = {
    loadLocal: async (id) => local.get(id) ?? [],
    saveLocal: async (id, evs) => void local.set(id, [...evs]),
    fetchServer: async () => {
      if (!online) throw new Error('offline');
      return [...server.values()];
    },
    enqueue: async (_id, evs, onSent) => {
      outbox.push(evs);
      landed.set(evs, onSent);
      deliver();
    },
    pendingIds: async () => new Set(outbox.flat().map((e) => e.id)),
  };
  return {
    deps,
    server,
    sent,
    local,
    outbox,
    setOnline(v: boolean) {
      online = v;
      deliver();
    },
  };
}

const T0 = 1_750_000_000_000;
const tap = (s: MatchSync, payload: MatchPayload, at: number, gameMs = 0) =>
  s.append(createEvent(s.events, payload, gameMs, at));

describe('MatchSync', () => {
  it('records in airplane mode and sends each event exactly once on reconnect', async () => {
    const w = world();
    const s = new MatchSync('m1', w.deps);
    await s.open();
    w.setOnline(false);
    await tap(s, { kind: 'period_start', period: 1 }, T0);
    await tap(s, { kind: 'score', team: 'us', type: 'try' }, T0 + 60e3, 60e3);
    await tap(s, { kind: 'score', team: 'us', type: 'conversion' }, T0 + 90e3, 90e3);
    await tap(s, { kind: 'card', team: 'them', colour: 'yellow' }, T0 + 120e3, 120e3);
    expect(w.server.size).toBe(0);
    expect(w.local.get('m1')).toHaveLength(4);

    // Re-opening while still offline (e.g. the app was killed) re-sends nothing.
    const again = new MatchSync('m1', w.deps);
    await again.open();
    expect(again.events).toHaveLength(4);
    expect(w.outbox.flat()).toHaveLength(4);

    w.setOnline(true);
    await again.refresh();
    expect(w.server.size).toBe(4);
    expect(w.sent).toHaveLength(4);
    expect(new Set(w.sent).size).toBe(4);
  });

  it('re-queues local events that never reached the outbox, once', async () => {
    const w = world();
    const orphan = createEvent([], { kind: 'period_start', period: 1 }, 0, T0);
    w.local.set('m1', [orphan]);
    const s = new MatchSync('m1', w.deps);
    await s.open();
    await s.refresh();
    expect(w.sent).toEqual([orphan.id]);
  });

  it('merges the server log with the local log as a union', async () => {
    const w = world();
    const a = new MatchSync('m1', w.deps);
    const b = new MatchSync('m1', w.deps);
    await a.open();
    await b.open();
    await tap(a, { kind: 'period_start', period: 1 }, T0);
    w.setOnline(false);
    await tap(b, { kind: 'tally', tally: 'scrum_won' }, T0 + 5e3, 5e3);
    w.setOnline(true);
    await a.refresh();
    await b.refresh();
    expect(a.events.map((e) => e.id).sort()).toEqual(b.events.map((e) => e.id).sort());
    expect(a.events).toHaveLength(2);
    expect(new Set(w.sent).size).toBe(w.sent.length);
  });

  it('counts as unsent until the server has it, also when the queue lost or refused it', async () => {
    const w = world();
    const s = new MatchSync('m1', w.deps);
    await s.open();
    w.setOnline(false);
    await tap(s, { kind: 'period_start', period: 1 }, T0);
    expect(s.unsent).toBe(1);
    w.outbox.length = 0; // refused by the server, so dropped from the queue
    w.setOnline(true);
    expect(s.unsent).toBe(1);
    await s.refresh();
    expect(s.unsent).toBe(0);
    expect(w.server.size).toBe(1);
  });

  it('keeps recording, and says so, while the device can not store or queue anything', async () => {
    const w = world();
    let broken = true;
    const saved: boolean[] = [];
    const fail = async () => {
      if (broken) throw new Error('quota');
    };
    const s: MatchSync = new MatchSync(
      'm1',
      {
        ...w.deps,
        saveLocal: async (id, evs) => (await fail(), w.deps.saveLocal(id, evs)),
        enqueue: async (id, evs, done) => (await fail(), w.deps.enqueue(id, evs, done)),
      },
      () => saved.push(s.savedHere),
    );
    await s.open();
    await tap(s, { kind: 'period_start', period: 1 }, T0);
    await tap(s, { kind: 'score', team: 'us', type: 'try' }, T0 + 1000, 1000);
    expect(s.savedHere).toBe(false);
    expect(saved).toContain(false);
    expect(s.events).toHaveLength(2);
    expect(s.unsent).toBe(2);
    broken = false;
    await s.refresh();
    await s.persist();
    expect(s.savedHere).toBe(true);
    expect(s.unsent).toBe(0);
    expect(w.local.get('m1')).toHaveLength(2);
  });

  it('remembers what was sent after a reload with no signal', async () => {
    const w = world();
    const s = new MatchSync('m1', w.deps);
    await s.open();
    await tap(s, { kind: 'period_start', period: 1 }, T0);
    w.setOnline(false);
    await tap(s, { kind: 'score', team: 'us', type: 'try' }, T0 + 1000, 1000);
    await s.persist();
    const again = new MatchSync('m1', w.deps);
    await again.open();
    expect(again.serverSeen).toBe(false);
    expect(again.events).toHaveLength(2);
    expect(again.unsent).toBe(1);
  });

  it('never makes a tap wait for the queue or for storage that hangs', async () => {
    const w = world();
    const never = () => new Promise<void>(() => {});
    const s = new MatchSync('m1', { ...w.deps, enqueue: never });
    await s.open();
    await tap(s, { kind: 'period_start', period: 1 }, T0);
    expect(s.events).toHaveLength(1);
    const stuck = new MatchSync('m1', { ...w.deps, saveLocal: never });
    await tap(stuck, { kind: 'period_start', period: 1 }, T0);
    expect(w.outbox.flat().length + w.server.size).toBeGreaterThan(0);
  });

  it('does not take a log it could not read for an empty match', async () => {
    const w = world();
    w.setOnline(false);
    const first = new MatchSync('m1', w.deps);
    await first.open();
    await tap(first, { kind: 'period_start', period: 1 }, T0);
    const s = new MatchSync('m1', {
      ...w.deps,
      loadLocal: () => Promise.reject(new Error('Storage did not answer')),
      saveLocal: async (id, evs) => {
        const all = [...(w.local.get(id) ?? []), ...evs];
        w.local.set(id, all);
        return all;
      },
    });
    await s.open();
    expect(s.events).toHaveLength(0);
    expect(s.localSeen).toBe(false);
    // The next save gets hold of the stored copy: what was in it is back.
    await tap(s, { kind: 'score', team: 'us', type: 'try' }, T0 + 1000, 1000);
    expect(s.localSeen).toBe(true);
    expect(s.events.map((e) => e.payload.kind)).toEqual(['period_start', 'score']);
  });

  it('says the server answered without waiting for a slow device', async () => {
    const w = world();
    const s = new MatchSync('m1', { ...w.deps, pendingIds: () => new Promise(() => {}) });
    await s.loadLocal();
    await new Promise<void>((merged) => void s.refresh(merged));
    expect(s.serverSeen).toBe(true);
  });

  it('does not send again what the queue delivers while the server is being asked', async () => {
    const w = world();
    w.setOnline(false);
    let answer = () => {};
    const s = new MatchSync('m1', {
      ...w.deps,
      fetchServer: () => new Promise<MatchEvent[]>((r) => (answer = () => r([]))),
    });
    await s.loadLocal();
    await tap(s, { kind: 'period_start', period: 1 }, T0);
    const asked = s.refresh();
    w.setOnline(true); // the queue goes out; the answer was made up before it got there
    await tap(s, { kind: 'score', team: 'us', type: 'try' }, T0 + 1000, 1000);
    answer();
    await asked;
    expect(w.sent).toEqual(s.events.map((e) => e.id));
  });
});
