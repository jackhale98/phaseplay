import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '#lib/data/app.svelte';
import { clearAll, kv } from '#lib/data/idb';
import { Autosave } from './autosave.svelte';
import { docGet, docPut, openDraft, playDraftKey } from './persist';

const key = playDraftKey('p1');
const server = (version: number, updatedAt = 1000) => ({ version, updatedAt });
const open = (
  draft: { base?: number; updatedAt: number } | undefined,
  s: ReturnType<typeof server> | null,
  same = false,
) => openDraft('plays', 'p1', draft, s, () => same);

beforeEach(clearAll);

describe('opening a play that has a draft on this device', () => {
  it('carries on with a draft drawn on the current version, whatever the clocks say', async () => {
    expect(await open({ base: 3, updatedAt: 1 }, server(3))).toEqual({
      draft: true,
      base: 3,
      next: 'save',
    });
  });
  it("follows this device's own saves", async () => {
    await kv.set('own:plays:p1', { 3: 4, 4: 5 });
    expect(await open({ base: 3, updatedAt: 1 }, server(5))).toMatchObject({ next: 'save' });
  });
  it('asks when someone else has saved since', async () => {
    expect(await open({ base: 3, updatedAt: 9e15 }, server(4))).toMatchObject({
      draft: true,
      next: 'choose',
    });
  });
  it('drops a draft that matches what the server has', async () => {
    await docPut(key, { base: 3 });
    expect(await open({ base: 3, updatedAt: 1 }, server(4), true)).toEqual({
      draft: false,
      base: 4,
      next: 'nothing',
    });
    expect(await docGet(key)).toBeUndefined();
  });
  it('from an older build: ignored if older than the server copy, otherwise asks', async () => {
    expect(await open({ updatedAt: 500 }, server(4))).toMatchObject({ draft: false, base: 4 });
    expect(await open({ updatedAt: 2000 }, server(4))).toMatchObject({ next: 'choose' });
    // Left without choosing, and someone saves again later: it still asks.
    const kept = await docGet<{ base?: number; updatedAt: number }>(key);
    expect(kept!.updatedAt).toBe(2000);
    expect(await open(kept, server(5, 9000))).toMatchObject({ draft: true, next: 'choose' });
  });
  it('is all there is when the play cannot be loaded', async () => {
    expect(await open({ base: 1, updatedAt: 1 }, null)).toMatchObject({ draft: true, base: 1 });
  });
});

describe('autosave', () => {
  const setup = () => {
    const send = vi.fn(async () => {});
    const a = new Autosave({ key, snapshot: () => ({ data: 'mine' }), send, delay: 1e6 });
    a.open(3);
    return { a, send };
  };
  it('saves against the version that was opened and names its draft', async () => {
    const { a, send } = setup();
    a.touch();
    await a.flush();
    const draft = await docGet<{ base: number; updatedAt: number }>(key);
    expect(draft).toMatchObject({ data: 'mine', base: 3 });
    expect(send).toHaveBeenCalledExactlyOnceWith(3, { key, at: draft!.updatedAt });
    await a.flush();
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('sends nothing while two versions wait for a choice, but keeps the draft', async () => {
    const { a, send } = setup();
    a.hold();
    a.touch();
    await a.flush();
    expect(send).not.toHaveBeenCalled();
    expect(await docGet(key)).toMatchObject({ data: 'mine', base: 3 });
    await a.keepMine(7);
    expect(send).toHaveBeenCalledExactlyOnceWith(7, expect.anything());
  });
  it('"Take theirs" leaves nothing to save', async () => {
    const { a, send } = setup();
    a.touch();
    await a.takeTheirs(7);
    await a.flush();
    expect(send).not.toHaveBeenCalled();
    expect(await docGet(key)).toBeUndefined();
    expect(app.pending).toBe(0);
  });
});
