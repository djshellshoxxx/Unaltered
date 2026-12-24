// Transient calendar failures: stamping repeats a POST once, upgrading never repeats a lookup. No network.
import { sha256 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';
import { toHex } from '../../src/core/bytes';
import { stamp, upgrade, type StampConfig } from '../../src/core/ots/calendar';
import { collectAttestations, parseProof, serializeProof } from '../../src/core/ots/codec';
import { calendar, routerFetch, text, type Handler } from '../helpers/chain';

const CAL = ['https://alice.btc.calendar.opentimestamps.org', 'https://bob.btc.calendar.opentimestamps.org'];
const host = (u: string): string => new URL(u).host;
const digest = sha256(new TextEncoder().encode('retry fixture'));

/** Records every request body per host; `flaky` answers for bob until it returns null. */
function network(flaky: (attempt: number) => Response | null): { cfg: StampConfig; seen: Map<string, string[]> } {
  const seen = new Map<string, string[]>();
  const handlers: Handler[] = CAL.map((u) => {
    const healthy = calendar(host(u));
    return (url, init) => {
      if (url.host !== host(u)) return null;
      const list = seen.get(url.host) ?? [];
      seen.set(url.host, [...list, init.body ? toHex(init.body as Uint8Array) : url.pathname]);
      return (u === CAL[1] ? flaky(list.length + 1) : null) ?? healthy(url, init);
    };
  });
  return { seen, cfg: { calendars: CAL, minAccepted: 2, net: { fetchImpl: routerFetch(...handlers) }, randomBytes: (n) => new Uint8Array(n).fill(3) } };
}

describe('stamping through a transient calendar failure', () => {
  const failures: [string, () => Response][] = [
    ['an HTTP 503', () => text('busy', 503)],
    ['a dropped connection', () => { throw new TypeError('Failed to fetch'); }],
  ];
  for (const [name, fail] of failures) {
    it(`succeeds after ${name}, sending the same blinded commitment again`, async () => {
      const { cfg, seen } = network((attempt) => (attempt === 1 ? fail() : null));
      const r = await stamp(digest, cfg);
      expect(r.calendars).toEqual(CAL.map((url) => ({ url, ok: true })));
      const bob = seen.get(host(CAL[1]!))!;
      expect(bob).toHaveLength(2);
      expect(new Set(bob).size).toBe(1);
      expect(bob[0]).not.toBe(toHex(digest));
      expect(seen.get(host(CAL[0]!))).toHaveLength(1);
      expect(collectAttestations(parseProof(r.ots).root)).toHaveLength(2);
    });
  }

  it('still fails when the calendar fails twice', async () => {
    const { cfg, seen } = network(() => text('busy', 500));
    await expect(stamp(digest, cfg)).rejects.toMatchObject({ code: 'NET_FAILED', calendars: [{ ok: true }, { ok: false, error: 'The server answered with status 500.' }] });
    expect(seen.get(host(CAL[1]!))).toHaveLength(2);
  });

  it('does not repeat a refusal or a malformed answer', async () => {
    for (const reply of [() => text('no', 400), () => text('slow down', 429), () => text('<html>maintenance</html>')]) {
      const { cfg, seen } = network(reply);
      await expect(stamp(digest, cfg)).rejects.toMatchObject({ code: 'NET_FAILED' });
      expect(seen.get(host(CAL[1]!))).toHaveLength(1);
    }
  });
});

describe('upgrading does not repeat a failed lookup', () => {
  const pending = serializeProof({ digest, root: { msg: digest, attestations: [{ kind: 'pending', uri: CAL[1]! }], children: [] } });
  // In a browser a normal pending reply is unreadable and looks exactly like an outage (ADR-014).
  for (const [name, fail] of [['an unreadable reply', () => { throw new TypeError('Failed to fetch'); }], ['an HTTP 503', () => text('busy', 503)]] as [string, () => Response][]) {
    it(`asks once after ${name}`, async () => {
      const { cfg, seen } = network(fail);
      const r = await upgrade(pending, cfg);
      expect(r).toMatchObject({ status: 'pending', changed: false });
      expect(seen.get(host(CAL[1]!))).toHaveLength(1);
    });
  }
});
