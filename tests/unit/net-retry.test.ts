// One bounded retry for requests that are safe to repeat (docs/NETWORK.md section 1). Synthetic replies only.
import { describe, expect, it } from 'vitest';
import { netFetchRetry, RETRY_DELAY_MS } from '../../src/core/net/fetch';
import { text } from '../helpers/chain';

const URL_A = 'https://mempool.space/a';

/** Plays one step per request; the last step repeats. */
function scripted(...steps: (() => Response | Promise<Response>)[]): { fetchImpl: typeof fetch; inits: RequestInit[] } {
  const inits: RequestInit[] = [];
  const fetchImpl = (async (_u: unknown, init: RequestInit) => {
    inits.push(init);
    return steps[Math.min(inits.length, steps.length) - 1]!();
  }) as typeof fetch;
  return { fetchImpl, inits };
}
const refused = (): never => { throw new TypeError('Failed to fetch'); };

describe('netFetchRetry', () => {
  it('repeats the identical request once after a dropped connection', async () => {
    const { fetchImpl, inits } = scripted(refused, () => text('ok'));
    const body = Uint8Array.of(1, 2, 3);
    const res = await netFetchRetry(URL_A, { method: 'POST', body }, { fetchImpl });
    expect(new TextDecoder().decode(res.bytes)).toBe('ok');
    expect(inits).toHaveLength(2);
    expect(inits[1]).toMatchObject({ method: 'POST', body, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error' });
  });

  for (const status of [500, 502, 503, 504]) {
    it(`repeats once after ${status} and returns the second answer`, async () => {
      const { fetchImpl, inits } = scripted(() => text('busy', status), () => text('ok'));
      expect((await netFetchRetry(URL_A, {}, { fetchImpl })).status).toBe(200);
      expect(inits).toHaveLength(2);
    });
  }

  it('gives up after the second failure', async () => {
    const down = scripted(refused);
    await expect(netFetchRetry(URL_A, {}, { fetchImpl: down.fetchImpl })).rejects.toMatchObject({ code: 'NET_FAILED' });
    expect(down.inits).toHaveLength(2);
    const busy = scripted(() => text('busy', 503));
    expect((await netFetchRetry(URL_A, {}, { fetchImpl: busy.fetchImpl })).status).toBe(503);
    expect(busy.inits).toHaveLength(2);
  });

  for (const status of [200, 400, 404, 408, 429]) {
    it(`never repeats a request answered with ${status}`, async () => {
      const { fetchImpl, inits } = scripted(() => text('x', status));
      expect((await netFetchRetry(URL_A, {}, { fetchImpl })).status).toBe(status);
      expect(inits).toHaveLength(1);
    });
  }

  /** A reply whose connection drops after the status and the first body bytes have arrived. */
  const cutOff = (status: number): Response => {
    let sent = false;
    return new Response(new ReadableStream<Uint8Array>({
      pull: (c) => (sent ? c.error(new TypeError('terminated')) : (sent = true, c.enqueue(Uint8Array.of(1, 2, 3)))),
    }), { status });
  };

  for (const status of [400, 404, 429]) {
    it(`keeps ${status} as the answer when its body breaks off, without a second request`, async () => {
      const { fetchImpl, inits } = scripted(() => cutOff(status));
      expect(await netFetchRetry(URL_A, {}, { fetchImpl })).toEqual({ status, bytes: new Uint8Array(0) });
      expect(inits).toHaveLength(1);
    });
  }

  it('never passes off a successful reply that breaks off as complete', async () => {
    const twice = scripted(() => cutOff(200));
    await expect(netFetchRetry(URL_A, {}, { fetchImpl: twice.fetchImpl })).rejects.toMatchObject({ code: 'NET_FAILED' });
    expect(twice.inits).toHaveLength(2);
    const once = scripted(() => cutOff(200), () => text('ok'));
    expect(new TextDecoder().decode((await netFetchRetry(URL_A, {}, { fetchImpl: once.fetchImpl })).bytes)).toBe('ok');
  });

  it('still reports a timeout or a cancellation that ends the body of a refused request', async () => {
    const stalled = ((_u: unknown, i: RequestInit) => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
      start: (c) => i.signal!.addEventListener('abort', () => c.error(new Error('stopped')), { once: true }),
    }), { status: 429 }))) as typeof fetch;
    await expect(netFetchRetry(URL_A, {}, { fetchImpl: stalled, timeoutMs: 30 })).rejects.toMatchObject({ code: 'NET_TIMEOUT' });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    await expect(netFetchRetry(URL_A, { signal: ac.signal }, { fetchImpl: stalled })).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('never repeats a blocked, oversized or invalid request', async () => {
    const { fetchImpl, inits } = scripted(() => text('x'.repeat(50)));
    await expect(netFetchRetry('https://evil.example/', {}, { fetchImpl })).rejects.toMatchObject({ code: 'NET_BLOCKED' });
    expect(inits).toHaveLength(0);
    await expect(netFetchRetry(URL_A, {}, { fetchImpl, maxBytes: 10 })).rejects.toMatchObject({ code: 'NET_TOO_LARGE' });
    expect(inits).toHaveLength(1);
    await expect(netFetchRetry(URL_A, {}, { fetchImpl, timeoutMs: Number.NaN })).rejects.toMatchObject({ code: 'INPUT_INVALID' });
    expect(inits).toHaveLength(1);
  });

  const hang = (_u: unknown, i: RequestInit): Promise<Response> =>
    new Promise((_, reject) => i.signal!.addEventListener('abort', () => reject(new Error('stopped')), { once: true }));

  it('never repeats a timeout: it has used up the whole wait', async () => {
    let calls = 0;
    const fetchImpl = ((u: unknown, i: RequestInit) => (calls++, hang(u, i))) as typeof fetch;
    await expect(netFetchRetry(URL_A, {}, { fetchImpl, timeoutMs: 30 })).rejects.toMatchObject({ code: 'NET_TIMEOUT' });
    expect(calls).toBe(1);
  });

  it('keeps both attempts inside one deadline', async () => {
    let calls = 0;
    const fetchImpl = ((u: unknown, i: RequestInit) => (++calls === 1 ? Promise.reject(new TypeError('reset')) : hang(u, i))) as typeof fetch;
    const timeoutMs = 3 * RETRY_DELAY_MS;
    const start = performance.now();
    await expect(netFetchRetry(URL_A, {}, { fetchImpl, timeoutMs })).rejects.toMatchObject({ code: 'NET_TIMEOUT' });
    expect(calls).toBe(2);
    // One deadline, not the pause plus a second full timeout. The margin absorbs timer slack on a busy machine.
    expect(performance.now() - start).toBeLessThan(timeoutMs + RETRY_DELAY_MS * 0.9);
  });

  it('reports the first failure when too little time is left for a useful second attempt', async () => {
    const { fetchImpl, inits } = scripted(refused);
    await expect(netFetchRetry(URL_A, {}, { fetchImpl, timeoutMs: RETRY_DELAY_MS })).rejects.toMatchObject({ code: 'NET_FAILED' });
    expect(inits).toHaveLength(1);
  });

  it('stops at once when cancelled during the pause, without a second request', async () => {
    const { fetchImpl, inits } = scripted(refused);
    const ac = new AbortController();
    const start = performance.now();
    const pending = netFetchRetry(URL_A, { signal: ac.signal }, { fetchImpl });
    setTimeout(() => ac.abort(), 20);
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
    expect(performance.now() - start).toBeLessThan(RETRY_DELAY_MS);
    expect(inits).toHaveLength(1);
  });

  it('stops at once when cancelled during the second request', async () => {
    const ac = new AbortController();
    let calls = 0;
    const fetchImpl = ((u: unknown, i: RequestInit) => {
      if (++calls === 1) return Promise.reject(new TypeError('reset'));
      const second = hang(u, i);
      ac.abort();
      return second;
    }) as typeof fetch;
    // Were the signal not passed on, the second request would run into the deadline and report NET_TIMEOUT instead.
    await expect(netFetchRetry(URL_A, { signal: ac.signal }, { fetchImpl, timeoutMs: 4 * RETRY_DELAY_MS })).rejects.toMatchObject({ code: 'ABORTED' });
    expect(calls).toBe(2);
  });
});
