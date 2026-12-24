import { sha256 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';
import { toHex } from '../../src/core/bytes';
import { createUpgradeSession, stampBatch, upgrade, type StampConfig } from '../../src/core/ots/calendar';
import { parseProof } from '../../src/core/ots/codec';
import type { TsNode } from '../../src/core/ots/types';
import { calendar, routerFetch } from '../helpers/chain';

const CAL = ['https://alice.btc.calendar.opentimestamps.org', 'https://bob.btc.calendar.opentimestamps.org'];
const host = (u: string): string => new URL(u).host;
const digests = ['one', 'two', 'three'].map((s) => sha256(new TextEncoder().encode(s)));

function counting(inner: typeof fetch): { fetchImpl: typeof fetch; gets: string[] } {
  const gets: string[] = [];
  const fetchImpl = ((input: string, init?: RequestInit) => {
    if ((init?.method ?? 'GET') === 'GET') gets.push(input);
    return inner(input, init);
  }) as typeof fetch;
  return { fetchImpl, gets };
}

async function batch(): Promise<Uint8Array[]> {
  let n = 0;
  const cfg: StampConfig = { calendars: CAL, minAccepted: 2, net: { fetchImpl: routerFetch(...CAL.map((u) => calendar(host(u)))) }, randomBytes: (len) => new Uint8Array(len).fill(++n) };
  return (await stampBatch(digests, cfg)).proofs;
}

const anchored = (c: Uint8Array): TsNode => ({
  msg: c, attestations: [], children: [{ op: { kind: 'sha256' }, node: { msg: sha256(c), attestations: [{ kind: 'bitcoin', height: 840_000 }], children: [] } }],
});

describe('upgrade session', () => {
  it('asks each calendar once for receipts that share a Merkle tip, and upgrades every receipt for its own file', async () => {
    const proofs = await batch();
    const { fetchImpl, gets } = counting(routerFetch(...CAL.map((u) => calendar(host(u), { onTimestamp: anchored }))));
    const session = createUpgradeSession();
    const results = await Promise.all(proofs.map((p) => upgrade(p, { calendars: CAL, minAccepted: 1, net: { fetchImpl }, session })));
    expect(gets).toHaveLength(CAL.length);
    results.forEach((r, i) => {
      expect(r.status).toBe('bitcoin-confirmed');
      expect(r.changed).toBe(true);
      expect(toHex(parseProof(r.ots).digest)).toBe(toHex(digests[i]!));
    });
  });

  it('repeats the lookups without a session and with a new one', async () => {
    const proofs = await batch();
    const { fetchImpl, gets } = counting(routerFetch(...CAL.map((u) => calendar(host(u), { onTimestamp: anchored }))));
    const base = { calendars: CAL, minAccepted: 1, net: { fetchImpl } };
    await upgrade(proofs[0]!, base);
    await upgrade(proofs[1]!, base);
    expect(gets).toHaveLength(2 * CAL.length);
    await upgrade(proofs[2]!, { ...base, session: createUpgradeSession() });
    expect(gets).toHaveLength(3 * CAL.length);
  });

  it('does not let a cancelled lookup answer for a later receipt', async () => {
    const proofs = await batch();
    const session = createUpgradeSession();
    const controller = new AbortController();
    const never = ((_: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')));
    })) as typeof fetch;
    const cancelled = upgrade(proofs[0]!, { calendars: CAL, minAccepted: 1, net: { fetchImpl: never }, session, signal: controller.signal });
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ code: 'ABORTED' });
    const { fetchImpl, gets } = counting(routerFetch(...CAL.map((u) => calendar(host(u), { onTimestamp: anchored }))));
    const later = await upgrade(proofs[1]!, { calendars: CAL, minAccepted: 1, net: { fetchImpl }, session });
    expect(later.status).toBe('bitcoin-confirmed');
    expect(gets).toHaveLength(CAL.length);
  });
});
