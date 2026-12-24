// Known-answer tests against real Bitcoin mainnet headers. Genesis is public knowledge; the other two were fetched from
// an explorer the app does not use and recorded in docs/evidence/r1-targets-20261105.json (independentHeaders).
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { fromHex, toHex } from '../../src/core/bytes';
import { esploraSource, parseHeader } from '../../src/core/ots/bitcoin';
import { serializeProof } from '../../src/core/ots/codec';
import { checkTrustedHeader } from '../../src/core/ots/trusted-header';
import { verify, type VerifyConfig } from '../../src/core/ots/verify';
import { routerFetch, text } from '../helpers/chain';

const KNOWN = [
  {
    height: 0, time: 1231006505, utc: '2009-01-03T18:15:05Z',
    hash: '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f',
    raw: '0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f49ffff001d1dac2b7c',
    // Display order, as block explorers and Bitcoin Core print it.
    merkle: '4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b',
  },
  {
    height: 429355, time: 1473631927, utc: '2016-09-11T22:12:07Z',
    hash: '000000000000000001a2d3983295ee55464c32cf0ce0b3fb8239e5bd0293ed9e',
    raw: '0000002003a430466b1615a304f7d55765a84336b3bd44589ae4800400000000000000003e6c99ec3eac0e17d96d4d3901a80ddce7dc56255db150161908066c559983c4b7d6d55708fb04180358b020',
    merkle: 'c48399556c0608191650b15d2556dce7dc0da801394d6dd9170eac3eec996c3e',
  },
  {
    height: 523367, time: 1526721733, utc: '2018-05-19T09:22:13Z',
    hash: '00000000000000000016051dc6f002cf4b205ccf278096ff5fd99dc9f4362c31',
    raw: '00000020361cfb493436b91763a47364c117924b19bba391117c38000000000000000000f8065c3c037e44d54680c84efcff14a4392be31d468f43f36a30bf0932c2ac66c5ecff5aa9ec4317b726848b',
    merkle: '66acc23209bf306af3438f461de32b39a414fffc4ec88046d5447e033c5c06f8',
  },
] as const;

const nodeHash = (raw: Uint8Array): string => createHash('sha256').update(createHash('sha256').update(raw).digest()).digest().reverse().toString('hex');

/** Both default explorers, answering with exactly these texts. */
function explorers(hash: string, raw: string): VerifyConfig {
  const fetchImpl = routerFetch((url) => (url.pathname.startsWith('/api/block-height/') ? text(hash) : url.pathname === `/api/block/${hash}/header` ? text(raw) : null));
  return { sources: ['mempool.space', 'blockstream.info'].map((h) => esploraSource(`https://${h}`, { fetchImpl })), minSources: 2 };
}

describe('real Bitcoin mainnet headers', () => {
  for (const k of KNOWN) {
    it(`block ${k.height}: hash, Merkle root and time`, () => {
      const h = parseHeader(fromHex(k.raw));
      expect(h.hashHex).toBe(k.hash);
      expect(h.hashHex).toBe(nodeHash(fromHex(k.raw)));
      expect(toHex(h.merkleRoot.slice().reverse())).toBe(k.merkle);
      expect(h.time).toBe(k.time);
    });

    it(`block ${k.height}: verifies a receipt that commits to its Merkle root, and no other`, async () => {
      const root = fromHex(k.merkle).reverse();
      const receipt = (digest: Uint8Array): Uint8Array => serializeProof({ digest, root: { msg: digest, attestations: [{ kind: 'bitcoin', height: k.height }], children: [] } });
      const r = await verify(root, receipt(root), explorers(k.hash, k.raw));
      expect(r).toMatchObject({ state: 'VERIFIED', bitcoin: { height: k.height, blockHash: k.hash, blockTimeUtc: k.utc, headerHex: k.raw } });
      const displayOrder = fromHex(k.merkle);
      expect((await verify(displayOrder, receipt(displayOrder), explorers(k.hash, k.raw))).state).toBe('INVALID_PROOF');
    });

    it(`block ${k.height}: any changed header byte is refused`, () => {
      for (let i = 0; i < 80; i++) {
        const raw = fromHex(k.raw);
        raw[i] = raw[i]! ^ 1;
        expect(() => checkTrustedHeader({ height: k.height, hashHex: k.hash, raw })).toThrowError(/does not match its expected block hash/);
      }
    });
  }
});
