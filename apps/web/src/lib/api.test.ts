import { afterEach, expect, it, vi } from 'vitest';
import { api } from './api';

afterEach(() => vi.unstubAllGlobals());
const aborts = () =>
  vi.stubGlobal('fetch', () => Promise.reject(new DOMException('Aborted', 'AbortError')));

it('a time limit is a connection problem, also where the browser calls it an abort', async () => {
  aborts();
  const ac = new AbortController();
  ac.abort(new DOMException('Too long', 'TimeoutError'));
  await expect(api('/x', { signal: ac.signal })).rejects.toMatchObject({ code: 'network' });
});

it('cancelling is not', async () => {
  aborts();
  const ac = new AbortController();
  ac.abort();
  await expect(api('/x', { signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
});

it('an answer that breaks off half way is a connection problem', async () => {
  vi.stubGlobal('fetch', async () => ({
    ok: true,
    status: 200,
    text: () => Promise.reject(new TypeError('network error')),
  }));
  await expect(api('/x')).rejects.toMatchObject({ code: 'network' });
});
