// The ONLY module that calls fetch() (SPEC section 9, enforced by tests/unit/no-fetch.test.ts and ESLint).
import { UnalteredError } from '../errors';
import { ALLOWED_HOSTS } from './allowlist';

export interface NetPolicy {
  allowedHosts: ReadonlySet<string>;
  /** Integer milliseconds in the cross-runtime timer range, including zero for an immediate deadline. */
  timeoutMs: number;
  /** Non-negative safe integer; zero permits empty responses only. */
  maxBytes: number;
  /** Test seam only. Production code never sets this. */
  fetchImpl?: typeof fetch;
  /** Test seam only: permit http://localhost style URLs. */
  allowInsecure?: boolean;
}

export const DEFAULT_POLICY: NetPolicy = {
  allowedHosts: ALLOWED_HOSTS,
  timeoutMs: 15_000,
  maxBytes: 256 * 1024,
};

export interface NetRequest {
  method?: 'GET' | 'POST';
  body?: Uint8Array;
  headers?: Record<string, string>;
  signal?: AbortSignal | undefined;
}

export interface NetResponse {
  status: number;
  bytes: Uint8Array;
}

export function checkUrl(raw: string, policy: NetPolicy): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new UnalteredError('NET_BLOCKED', 'Blocked an invalid address.');
  }
  const httpsOk = u.protocol === 'https:' || (policy.allowInsecure === true && u.protocol === 'http:');
  if (!httpsOk || u.username !== '' || u.password !== '' || (u.port !== '' && policy.allowInsecure !== true)) {
    throw new UnalteredError('NET_BLOCKED', 'Blocked a connection that is not plain HTTPS.');
  }
  if (!policy.allowedHosts.has(u.host)) {
    throw new UnalteredError('NET_BLOCKED', 'Blocked a connection to a server that is not on the allowed list.');
  }
  return u;
}

/** Releases the connection of a reply we stop reading. Not awaited: a stuck server may never settle it. */
function discard(cancelling: Promise<void>): void {
  cancelling.catch(() => undefined);
}

async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = res.headers.get('content-length');
  if (declared !== null && Number(declared) > maxBytes) {
    // Unread, the body would hold the connection open (and keep the CLI alive) until the timeout fires.
    if (res.body) discard(res.body.cancel());
    throw new UnalteredError('NET_TOO_LARGE', 'A server reply was larger than allowed.');
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      discard(reader.cancel());
      throw new UnalteredError('NET_TOO_LARGE', 'A server reply was larger than allowed.');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export async function netFetch(rawUrl: string, req: NetRequest = {}, overrides: Partial<NetPolicy> = {}): Promise<NetResponse> {
  const policy: NetPolicy = { ...DEFAULT_POLICY, ...overrides };
  // NaN/Infinity otherwise disable the byte comparisons; invalid timers can leak native RangeErrors.
  // Reject an invalid policy before creating a timer or contacting a server.
  if (!Number.isSafeInteger(policy.maxBytes) || policy.maxBytes < 0
    || !Number.isInteger(policy.timeoutMs) || policy.timeoutMs < 0 || policy.timeoutMs > 0x7fff_ffff) {
    throw new UnalteredError('INPUT_INVALID', 'The network resource limits are invalid.');
  }
  const url = checkUrl(rawUrl, policy);
  const timeout = AbortSignal.timeout(policy.timeoutMs);
  const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
  const f = policy.fetchImpl ?? globalThis.fetch.bind(globalThis);
  let res: Response;
  try {
    const init: RequestInit = {
      method: req.method ?? 'GET',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      redirect: 'error',
      mode: 'cors',
      signal,
    };
    if (req.headers) init.headers = req.headers;
    if (req.body) init.body = req.body as BodyInit;
    res = await f(url.href, init);
    const { status, ok } = res;
    const bytes = await readCapped(res, policy.maxBytes).catch((e: unknown) => {
      // A refusal is an answer even when its body breaks off: callers act on the status, and a 4xx must not be repeated.
      if (ok || e instanceof UnalteredError || signal.aborted) throw e;
      return new Uint8Array(0);
    });
    return { status, bytes };
  } catch (e) {
    if (e instanceof UnalteredError) throw e;
    if (req.signal?.aborted) throw new UnalteredError('ABORTED', 'Cancelled.');
    if (timeout.aborted) throw new UnalteredError('NET_TIMEOUT', 'A server took too long to answer.');
    throw new UnalteredError('NET_FAILED', 'Could not reach a server.');
  }
}

/** Pause before the one repeated attempt: long enough for a dropped connection or a restarting server to recover. */
export const RETRY_DELAY_MS = 500;

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = (): void => {
      clearTimeout(timer);
      reject(new UnalteredError('ABORTED', 'Cancelled.'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
}

/**
 * netFetch, repeated at most once after a dropped connection or a 5xx answer. Only for requests that are safe to send
 * twice. Both attempts share one `timeoutMs`, so the longest wait does not grow; a timeout has used it up and is final.
 */
export async function netFetchRetry(rawUrl: string, req: NetRequest = {}, overrides: Partial<NetPolicy> = {}): Promise<NetResponse> {
  const start = performance.now();
  let first: NetResponse | UnalteredError;
  try {
    first = await netFetch(rawUrl, req, overrides);
    if (first.status < 500) return first;
  } catch (e) {
    if (!(e instanceof UnalteredError) || e.code !== 'NET_FAILED') throw e;
    first = e;
  }
  const left = Math.floor((overrides.timeoutMs ?? DEFAULT_POLICY.timeoutMs) - (performance.now() - start) - RETRY_DELAY_MS);
  if (left < RETRY_DELAY_MS) {
    // Too short for a fair second attempt: its timeout would only hide what went wrong first.
    if (first instanceof UnalteredError) throw first;
    return first;
  }
  await pause(RETRY_DELAY_MS, req.signal);
  return netFetch(rawUrl, req, { ...overrides, timeoutMs: left });
}
