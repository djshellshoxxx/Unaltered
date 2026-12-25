import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { concat, fromHex, toHex, writeVaruint } from '../../src/core/bytes';
import { collectAttestations, mergeTree, parseProof, parseTimestampBody, serializeProof } from '../../src/core/ots/codec';
import { ATT_BITCOIN, ATT_PENDING, HEADER_MAGIC, LIMITS } from '../../src/core/ots/types';

const dir = 'tests/fixtures/ots';
const load = (n: string): Uint8Array => new Uint8Array(readFileSync(join(dir, n)));
const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8')) as Record<string, any>;
const configuredPython = process.env.UNALTERED_PYTHON;
const referencePython = configuredPython ?? '/tmp/venv/bin/python';
const hasReferencePython = existsSync(referencePython);

describe('codec vs reference fixtures (python-opentimestamps)', () => {
  for (const f of ['pending.ots', 'confirmed.ots', 'batch0.ots', 'batch1.ots', 'batch2.ots']) {
    it(`${f}: parses and re-serialises byte-identically`, () => {
      const bytes = load(f);
      const p = parseProof(bytes);
      expect(toHex(serializeProof(p))).toBe(toHex(bytes));
    });
  }

  it('reads attestations and commitments like the reference', () => {
    const p = parseProof(load('confirmed.ots'));
    const atts = collectAttestations(p.root);
    const btc = atts.filter((a) => a.attestation.kind === 'bitcoin');
    expect(toHex(p.digest)).toBe(expected['confirmed.ots'].digest);
    expect(btc).toHaveLength(1);
    expect(toHex(btc[0]!.node.msg)).toBe(expected['confirmed.ots'].bitcoin[0].commitment);
    expect((btc[0]!.attestation as { height: number }).height).toBe(358391);
    const pend = atts.filter((a) => a.attestation.kind === 'pending');
    expect(pend.map((a) => (a.attestation as { uri: string }).uri)).toEqual(expected['confirmed.ots'].pending);
  });

  it('batch proofs share the same tip commitment', () => {
    const tips = [0, 1, 2].map((i) => {
      const p = parseProof(load(`batch${i}.ots`));
      expect(toHex(p.digest)).toBe(expected.batch.digests[i]);
      const l = collectAttestations(p.root).filter((a) => a.attestation.kind === 'pending');
      expect(l).toHaveLength(1);
      return toHex(l[0]!.node.msg);
    });
    expect(new Set(tips)).toEqual(new Set([expected.batch.tip]));
  });

  it('fails closed on a Litecoin attestation', () => {
    expect(() => parseProof(load('litecoin.ots'))).toThrowError(/Litecoin/);
  });

  (configuredPython || hasReferencePython ? it : it.skip)('python reference reads what we serialise (when python-opentimestamps is available)', () => {
    // Explicit CI configuration is a required oracle: fail clearly if its interpreter is missing.
    expect(existsSync(referencePython), `Reference interpreter not found: ${referencePython}`).toBe(true);
    const tmp = mkdtempSync(join(tmpdir(), 'ots-'));
    const files: string[] = [];
    for (const f of ['pending.ots', 'confirmed.ots', 'batch0.ots']) {
      const out = join(tmp, f);
      writeFileSync(out, serializeProof(parseProof(load(f))));
      files.push(out);
    }
    const res = JSON.parse(execFileSync(referencePython, ['-I', 'tests/differential/read_ours.py', ...files], { encoding: 'utf8' })) as Record<string, any>;
    expect(res[files[1]!].digest).toBe(expected['confirmed.ots'].digest);
    expect(res[files[1]!].attestations.filter((a: any) => a.type === 'bitcoin')[0].height).toBe(358391);
    expect(res[files[0]!].attestations[0].commitment).toBe(expected['pending.ots'].commitment);
  });

  (configuredPython || hasReferencePython ? it : it.skip)('agrees with the reference on random, merged and damaged receipts', () => {
    const lines = execFileSync(referencePython, ['-I', 'tests/differential/random_receipts.py', '20261224', '1500'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim().split('\n');
    const seen: Record<string, number> = {};
    for (const line of lines) {
      const c = JSON.parse(line) as { kind: string; raw: string; other?: string; canon: string | null };
      let ours: string | null = null;
      let refusal = '';
      try {
        const p = parseProof(fromHex(c.raw));
        if (c.other) mergeTree(p.root, parseProof(fromHex(c.other)).root);
        ours = toHex(serializeProof(p));
      } catch (e) {
        refusal = (e as Error).message;
      }
      const outcome = ours === null ? (c.canon === null ? 'both refuse' : 'only we refuse') : c.canon === null ? 'only we accept' : 'both accept';
      seen[`${c.kind}: ${outcome}`] = (seen[`${c.kind}: ${outcome}`] ?? 0) + 1;
      if (outcome === 'both accept') expect(ours).toBe(c.canon);
      // Deliberately stricter (SPEC section 6, SR-12): unsupported operations and attestations, and repeated operations.
      if (outcome === 'only we refuse') expect(refusal).toMatch(/does not support|not supported|unknown attestation type|repeats an operation/);
    }
    expect(seen).toMatchObject({ 'valid: both accept': 1500, 'merge: both accept': 1500 });
    expect(seen).not.toHaveProperty(['damaged: only we accept']);
    expect(seen['damaged: both refuse']).toBeGreaterThan(1000);
    expect(seen['damaged: both accept']).toBeGreaterThan(500);
  }, 60_000);
});

describe('codec rejects hostile input (SR-9, SR-10)', () => {
  const good = load('confirmed.ots');

  it('rejects wrong magic, empty and tiny input', () => {
    expect(() => parseProof(new Uint8Array(0))).toThrow();
    expect(() => parseProof(Uint8Array.of(1, 2, 3))).toThrow();
    const bad = good.slice();
    bad[3] = bad[3]! ^ 0xff;
    expect(() => parseProof(bad)).toThrow(/not an OpenTimestamps/);
  });

  it('rejects every truncation of a valid proof', () => {
    for (let n = 0; n < good.length; n++) expect(() => parseProof(good.slice(0, n))).toThrow();
  });

  it('rejects trailing bytes', () => {
    expect(() => parseProof(concat(good, Uint8Array.of(0)))).toThrow(/after the end/);
  });

  it('rejects unknown op and attestation tags', () => {
    const head = concat(HEADER_MAGIC, Uint8Array.of(1, 0x08), new Uint8Array(32));
    expect(() => parseProof(concat(head, Uint8Array.of(0x42)))).toThrow(/unknown operation/);
    expect(() => parseProof(concat(head, Uint8Array.of(0x00), new Uint8Array(8).fill(7), Uint8Array.of(0)))).toThrow(/unknown attestation/);
    expect(() => parseProof(concat(head, Uint8Array.of(0x02)))).toThrow(/not support/); // sha1 recognised but refused
  });

  it('rejects non-SHA-256 file digest (SR-12) and unsupported version', () => {
    expect(() => parseProof(concat(HEADER_MAGIC, Uint8Array.of(1, 0x02), new Uint8Array(20), Uint8Array.of(0x08)))).toThrow(/other than SHA-256/);
    expect(() => parseProof(concat(HEADER_MAGIC, Uint8Array.of(2, 0x08), new Uint8Array(32)))).toThrow(/version/);
  });

  it('enforces size, depth and length caps without recursion', () => {
    expect(() => parseProof(new Uint8Array(LIMITS.maxInputBytes + 1))).toThrow(/too large/);
    // 300 nested sha256 ops (depth cap 256)
    const deep = concat(HEADER_MAGIC, Uint8Array.of(1, 0x08), new Uint8Array(32), new Uint8Array(300).fill(0x08), Uint8Array.of(0));
    expect(() => parseProof(deep)).toThrow(/nested|malformed|ends/i);
    // append with huge declared length
    const huge = concat(HEADER_MAGIC, Uint8Array.of(1, 0x08), new Uint8Array(32), Uint8Array.of(0xf0, 0xff, 0xff, 0xff, 0x7f));
    expect(() => parseProof(huge)).toThrow(/invalid length/);
    // pending URI with illegal characters
    const uri = new TextEncoder().encode('https://x/<script>');
    const att = concat(Uint8Array.of(uri.length), uri);
    const bad = concat(HEADER_MAGIC, Uint8Array.of(1, 0x08), new Uint8Array(32), Uint8Array.of(0), fromHex('83dfe30d2ef90c8e'), Uint8Array.of(att.length), att);
    expect(() => parseProof(bad)).toThrow(/invalid calendar/);
  });

  it('never throws anything but typed errors on random mutations, and stays fast (fuzz)', () => {
    fc.assert(
      fc.property(fc.nat(good.length - 1), fc.uint8Array({ minLength: 1, maxLength: 8 }), (at, patch) => {
        const m = good.slice();
        m.set(patch.subarray(0, Math.min(patch.length, m.length - at)), at);
        let p: ReturnType<typeof parseProof>;
        try {
          p = parseProof(m);
        } catch (e) {
          expect((e as { name: string }).name).toBe('UnalteredError');
          return;
        }
        const canonical = serializeProof(p);
        const reparsed = parseProof(canonical);
        expect(serializeProof(reparsed)).toEqual(canonical);
        expect(reparsed.digest).toEqual(p.digest);
        const commitments = (proof: typeof p): string[] => collectAttestations(proof.root)
          .map(({ node, attestation }) => `${toHex(node.msg)}:${JSON.stringify(attestation)}`).sort();
        expect(commitments(reparsed)).toEqual(commitments(p));
      }),
      { seed: 20261024, numRuns: 3000 },
    );
  });

  it('random garbage never crashes the parser', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 400 }), (b) => {
        try {
          parseProof(concat(HEADER_MAGIC, Uint8Array.of(1, 0x08), new Uint8Array(32), b));
        } catch (e) {
          expect((e as { name: string }).name).toBe('UnalteredError');
        }
      }),
      { seed: 20261025, numRuns: 3000 },
    );
  });
});

describe('serializer input integrity', () => {
  it('refuses a file fingerprint that is not exactly SHA-256 length', () => {
    const root = { msg: new Uint8Array(32), children: [], attestations: [{ kind: 'bitcoin' as const, height: 1 }] };
    for (const length of [0, 20, 31, 33, 64]) {
      expect(() => serializeProof({ digest: new Uint8Array(length), root })).toThrowError(/32-byte SHA-256/);
    }
  });
  it('refuses a timestamp tree root that does not match its file fingerprint', () => {
    const digest = new Uint8Array(32);
    const root = { msg: Uint8Array.from({ length: 32 }, () => 1), children: [], attestations: [{ kind: 'bitcoin' as const, height: 1 }] };
    expect(() => serializeProof({ digest, root })).toThrowError(/root commitment/);
  });
});

describe('codec exact parser boundaries (SPEC 6)', () => {
  const digest = new Uint8Array(32);
  const head = concat(HEADER_MAGIC, Uint8Array.of(1, 8), digest);
  const varbytes = (bytes: Uint8Array): Uint8Array => concat(Uint8Array.from(writeVaruint(bytes.length)), bytes);
  const bitcoin = concat(Uint8Array.of(0), ATT_BITCOIN, Uint8Array.of(1, 1));
  const chain = (operations: number): Uint8Array => concat(new Uint8Array(operations).fill(8), bitcoin);

  it('accepts the maximum depth and refuses one additional operation in file and calendar bodies', () => {
    const valid = chain(LIMITS.maxDepth - 1);
    expect(collectAttestations(parseProof(concat(head, valid)).root)).toHaveLength(1);
    expect(collectAttestations(parseTimestampBody(valid, digest))).toHaveLength(1);
    for (const parse of [(bytes: Uint8Array) => parseProof(concat(head, bytes)), (bytes: Uint8Array) => parseTimestampBody(bytes, digest)]) {
      expect(() => parse(chain(LIMITS.maxDepth))).toThrowError(/nested too deeply/);
    }
  });

  it('accepts the attestation cap and rejects the next attestation', () => {
    // Distinct heights keep this at the wire-count boundary without duplicate-set normalization changing the count.
    const repeated = (count: number): Uint8Array => concat(...Array.from({ length: count }, (_, i) => concat(
      i + 1 < count ? Uint8Array.of(0xff) : new Uint8Array(), Uint8Array.of(0), ATT_BITCOIN,
      varbytes(Uint8Array.from(writeVaruint(i))),
    )));
    expect(collectAttestations(parseProof(concat(head, repeated(LIMITS.maxAttestations))).root)).toHaveLength(LIMITS.maxAttestations);
    expect(() => parseProof(concat(head, repeated(LIMITS.maxAttestations + 1)))).toThrowError(/too many attestations/);
  });

  it('enforces the total node cap across shallow branches before other caps', () => {
    const tree = (nodes: number): Uint8Array => {
      const branches = Math.ceil((nodes - 1) / (LIMITS.maxDepth - 1));
      let left = nodes - 1;
      return concat(...Array.from({ length: branches }, (_, i) => {
        const operations = Math.min(left, LIMITS.maxDepth - 1);
        left -= operations;
        // Give each sibling a unique append edge, then preserve the exact number of nodes with SHA-256 descendants.
        return concat(i + 1 < branches ? Uint8Array.of(0xff) : new Uint8Array(), Uint8Array.of(0xf0, 1, i), chain(operations - 1));
      }));
    };
    expect(collectAttestations(parseProof(concat(head, tree(LIMITS.maxNodes))).root)).toHaveLength(79);
    expect(() => parseProof(concat(head, tree(LIMITS.maxNodes + 1)))).toThrowError(/too complex/);
  });

  it('enforces operation argument, accumulated message, URI and payload length caps', () => {
    const append = (length: number): Uint8Array => concat(Uint8Array.of(0xf0), varbytes(new Uint8Array(length)));
    const full = append(LIMITS.maxMsg - digest.length);
    expect(parseProof(concat(head, full, bitcoin)).root.children[0]!.node.msg).toHaveLength(LIMITS.maxMsg);
    expect(() => parseProof(concat(head, full, append(1), bitcoin))).toThrowError(/oversized value/);
    expect(() => parseProof(concat(head, append(LIMITS.maxOpArg + 1), bitcoin))).toThrowError(/invalid length/);
    const pending = (length: number): Uint8Array => concat(Uint8Array.of(0), ATT_PENDING, varbytes(varbytes(new Uint8Array(length).fill(0x61))));
    expect(collectAttestations(parseProof(concat(head, pending(LIMITS.maxUri))).root)).toHaveLength(1);
    expect(() => parseProof(concat(head, pending(LIMITS.maxUri + 1)))).toThrowError(/invalid length/);
    expect(() => parseProof(concat(head, Uint8Array.of(0), ATT_PENDING, varbytes(new Uint8Array(LIMITS.maxAttPayload + 1))))).toThrowError(/invalid length/);
    expect(() => parseTimestampBody(new Uint8Array(LIMITS.maxInputBytes + 1), digest)).toThrowError(/too large/);
  });
});
