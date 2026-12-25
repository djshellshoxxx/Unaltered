import { sha256 } from '@noble/hashes/sha2.js';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { toHex } from '../../src/core/bytes';
import { UnalteredError } from '../../src/core/errors';
import { serializeProof } from '../../src/core/ots/codec';
import { verifyWithTrustedHeader, type TrustedHeaderEvidence } from '../../src/core/ots/trusted-header';
import { verify } from '../../src/core/ots/verify';
import { createVerificationReportJson, parseSavedHeaderEvidence } from '../../src/core/reports/verification';
import { makeHeader } from '../helpers/chain';

const digest = 'a'.repeat(64);
describe('portable verification report', () => {
  it('preserves the pending state without implying Bitcoin confirmation', () => {
    const report = JSON.parse(createVerificationReportJson(digest, { state: 'PENDING', detail: 'Not confirmed', pendingCalendars: ['https://alice.btc.calendar.opentimestamps.org'] }));
    expect(report.format).toBe('UNALTERED-VERIFICATION-REPORT/1');
    expect(report.fileSha256).toBe(digest);
    expect(report.status).toBe('PENDING');
    expect(report.digestSource).toBe('file');
    expect(report.bitcoin).toBeNull();
    expect(report.warning).toContain('not');
  });
  it('includes independently checkable block evidence only for verified results', () => {
    const report = JSON.parse(createVerificationReportJson(digest, { state: 'VERIFIED', detail: 'Confirmed', bitcoin: { height: 100, blockHash: 'b'.repeat(64), blockTimeUtc: '2020-01-01T00:00:00Z', sourcesAgreeing: ['mempool.space', 'blockstream.info'] } }));
    expect(report.bitcoin.height).toBe(100);
    expect(report.bitcoin.sourcesAgreeing).toHaveLength(2);
  });
  it('identifies a supplied fingerprint in every share-link verdict, without claiming to have hashed a file', () => {
    for (const state of ['VERIFIED', 'PENDING', 'NO_MATCH_FILE', 'INVALID_PROOF', 'SOURCES_DISAGREE', 'UNREACHABLE'] as const) {
      const bitcoin = { height: 100, blockHash: 'b'.repeat(64), blockTimeUtc: '2020-01-01T00:00:00Z', sourcesAgreeing: ['a', 'b'] };
      const detail = ['VERIFIED', 'PENDING', 'NO_MATCH_FILE'].includes(state) ? 'The file was checked.' : 'Diagnostic detail.';
      const report = JSON.parse(createVerificationReportJson(digest, { state, detail, bitcoin }, 'share-link'));
      expect(report.digestSource).toBe('share-link');
      expect(report.detail).toContain('No file was checked.');
      expect(report.detail).not.toContain('The file was checked.');
      if (detail === 'Diagnostic detail.') expect(report.detail).toContain(detail);
    }
  });
  it('rejects invalid file digests', () => {
    expect(() => createVerificationReportJson('not-a-hash', { state: 'PENDING', detail: 'pending' })).toThrow();
  });
});

describe('saved report as offline header evidence', () => {
  const root = sha256(new TextEncoder().encode('saved report'));
  const receipt = serializeProof({ digest: root, root: { msg: root, attestations: [{ kind: 'bitcoin', height: 700_000 }], children: [] } });
  const header = makeHeader(root, 1_650_000_000);
  const sources = ['mempool.space', 'blockstream.info'].map((id) => ({ id, fetchHeader: async () => header.raw }));
  const saved = async (): Promise<string> => createVerificationReportJson(toHex(root), await verify(root, receipt, { sources, minSources: 2 }));
  /** The saved report with one change, as a text editor or an attacker would leave it. */
  const changed = async (edit: (report: any) => void): Promise<string> => {
    const report = JSON.parse(await saved());
    edit(report);
    return JSON.stringify(report);
  };
  const refuses = (text: string, message?: RegExp): void => {
    let thrown: unknown;
    try { parseSavedHeaderEvidence(text); } catch (e) { thrown = e; }
    expect(thrown, String(text).slice(0, 200)).toBeInstanceOf(UnalteredError);
    if (message) expect((thrown as Error).message).toMatch(message);
  };

  it('adds the raw header after the existing keys, without changing their order', async () => {
    const report = JSON.parse(await saved());
    expect(Object.keys(report)).toEqual(['format', 'fileSha256', 'digestSource', 'status', 'bitcoin', 'pendingCalendars', 'detail', 'warning']);
    expect(Object.keys(report.bitcoin)).toEqual(['height', 'blockHash', 'blockTimeUtc', 'sourcesAgreeing', 'headerHex']);
    expect(report.bitcoin.headerHex).toBe(toHex(header.raw));
    expect(report.bitcoin.headerHex).toMatch(/^[0-9a-f]{160}$/);
  });

  it('round-trips into the offline comparison for the right file only', async () => {
    const evidence = parseSavedHeaderEvidence(await saved());
    expect(evidence).toEqual({ height: 700_000, hashHex: header.hashHex, raw: header.raw });
    expect(verifyWithTrustedHeader(root, receipt, evidence)).toMatchObject({ state: 'MATCHED_TRUSTED_HEADER', trust: 'USER_SUPPLIED_HEADER' });
    expect(verifyWithTrustedHeader(sha256(root), receipt, evidence).state).toBe('NO_MATCH_FILE');
    const moved = parseSavedHeaderEvidence(await changed((r) => { r.bitcoin.height = 700_001; }));
    expect(verifyWithTrustedHeader(root, receipt, moved).state).toBe('MISSING_HEADER');
    const other = makeHeader(sha256(root), 1_650_000_000);
    const forged = parseSavedHeaderEvidence(await changed((r) => { r.bitcoin.headerHex = toHex(other.raw); r.bitcoin.blockHash = other.hashHex; }));
    expect(verifyWithTrustedHeader(root, receipt, forged).state).toBe('NO_MATCH_HEADER');
  });

  it('reads a report that was re-indented, saved with CRLF, or extended with new keys', async () => {
    for (const text of [(await saved()).replace(/\n/g, '\r\n'), await changed((r) => { r.later = 1; r.bitcoin.later = {}; }), await changed((r) => { r.digestSource = 'share-link'; })]) {
      expect(parseSavedHeaderEvidence(text).hashHex).toBe(header.hashHex);
    }
  });

  it('refuses every result other than VERIFIED, including a relabelled one', async () => {
    for (const state of ['PENDING', 'NO_MATCH_FILE', 'INVALID_PROOF', 'SOURCES_DISAGREE', 'UNREACHABLE'] as const) {
      refuses(createVerificationReportJson(digest, { state, detail: 'x' }), /does not record a confirmed Bitcoin result/);
      refuses(await changed((r) => { r.status = state; }), /does not record a confirmed Bitcoin result/);
      refuses(JSON.stringify({ ...JSON.parse(createVerificationReportJson(digest, { state, detail: 'x' })), status: 'VERIFIED' }));
    }
  });

  it('explains that an older report has no header', async () => {
    refuses(await changed((r) => { delete r.bitcoin.headerHex; }), /does not include the block header/);
  });

  it('refuses a header, hash or time that do not belong together', async () => {
    const hex = toHex(header.raw);
    for (let i = 0; i < hex.length; i += 7) {
      const flipped = (parseInt(hex[i]!, 16) ^ 1).toString(16);
      refuses(await changed((r) => { r.bitcoin.headerHex = hex.slice(0, i) + flipped + hex.slice(i + 1); }), /does not match its expected block hash/);
    }
    refuses(await changed((r) => { r.bitcoin.blockHash = '0'.repeat(64); }), /does not match its expected block hash/);
    refuses(await changed((r) => { r.bitcoin.blockTimeUtc = '2001-01-01T00:00:00Z'; }));
  });

  it('refuses wrong types and values in every field it relies on', async () => {
    const edits: ((r: any) => void)[] = [
      ...[undefined, null, 1, 'UNALTERED-VERIFICATION-REPORT/2', 'UNALTERED-BATCH-VERIFICATION/1', ['UNALTERED-VERIFICATION-REPORT/1']].map((v) => (r: any) => { r.format = v; }),
      ...[undefined, true, ['VERIFIED'], 'verified', 'VERIFIED '].map((v) => (r: any) => { r.status = v; }),
      ...[undefined, 5, 'abc', 'A'.repeat(64), ['a'.repeat(64)]].map((v) => (r: any) => { r.fileSha256 = v; }),
      ...[undefined, 'other', 1].map((v) => (r: any) => { r.digestSource = v; }),
      ...[undefined, null, [], 'x', 1].map((v) => (r: any) => { r.bitcoin = v; }),
      (r) => { r.bitcoin = [r.bitcoin]; },
      ...[undefined, null, '700000', -1, 1.5, 2 ** 32, 1e300, [700_000]].map((v) => (r: any) => { r.bitcoin.height = v; }),
      ...[undefined, 1, header.hashHex.toUpperCase(), ` ${header.hashHex}`, `${header.hashHex}\n`, header.hashHex.slice(1), [header.hashHex]].map((v) => (r: any) => { r.bitcoin.blockHash = v; }),
      ...[null, 1, toHex(header.raw).toUpperCase(), `${toHex(header.raw)}\n`, `${toHex(header.raw)}00`, toHex(header.raw).slice(2), 'g'.repeat(160), [toHex(header.raw)], {}].map((v) => (r: any) => { r.bitcoin.headerHex = v; }),
      ...[undefined, 1_650_000_000, '', ['x']].map((v) => (r: any) => { r.bitcoin.blockTimeUtc = v; }),
      ...[undefined, null, 'mempool.space', [], ['mempool.space'], ['mempool.space', 'mempool.space'], ['mempool.space', 1], ['mempool.space', ''], { length: 2 }].map((v) => (r: any) => { r.bitcoin.sourcesAgreeing = v; }),
    ];
    for (const edit of edits) refuses(await changed(edit));
  });

  it('accepts nothing but a self-consistent header, whatever value is replaced', async () => {
    const report = JSON.parse(await saved());
    const paths = [...Object.keys(report).map((k) => [k]), ...Object.keys(report.bitcoin).map((k) => ['bitcoin', k])];
    fc.assert(fc.property(fc.constantFrom(...paths), fc.oneof(fc.jsonValue(), fc.nat(), fc.constantFrom(toHex(makeHeader(root, 1).raw), makeHeader(root, 1).hashHex)), ([a, b], value) => {
      const copy = structuredClone(report);
      if (b) copy[a!][b] = value;
      else copy[a!] = value;
      let evidence: TrustedHeaderEvidence;
      try {
        evidence = parseSavedHeaderEvidence(JSON.stringify(copy));
      } catch (e) {
        expect(e).toBeInstanceOf(UnalteredError);
        return;
      }
      expect(copy.status).toBe('VERIFIED');
      expect(evidence).toEqual({ height: copy.bitcoin.height, hashHex: header.hashHex, raw: header.raw });
    }), { seed: 20261224, numRuns: 2000 });
    fc.assert(fc.property(fc.oneof(fc.json(), fc.string()), (text) => { expect(() => parseSavedHeaderEvidence(text)).toThrow(UnalteredError); }), { seed: 20261224, numRuns: 1000 });
  });

  it('refuses text that is not one report', async () => {
    const text = await saved();
    for (const bad of ['', 'null', '1', '"x"', '[]', '{}', `[${text}]`, text.slice(0, -4), `${text}{}`, '['.repeat(60_000), `{"__proto__":${text}}`, `${text}${' '.repeat(70_000)}`]) refuses(bad);
    refuses(undefined as unknown as string);
    refuses(new Uint8Array(4) as unknown as string);
  });
});

describe('explorers named in the exported report', () => {
  it('records failed and disagreeing explorers only when there are any', () => {
    const plain = JSON.parse(createVerificationReportJson(digest, { state: 'UNREACHABLE', detail: 'x' }));
    expect(plain).not.toHaveProperty('sourcesFailed');
    expect(plain).not.toHaveProperty('sourcesDisagreeing');
    const groups = [{ hosts: ['mempool.space'], blockHash: 'a'.repeat(64) }, { hosts: ['blockstream.info'], blockHash: 'b'.repeat(64) }];
    const full = JSON.parse(createVerificationReportJson(digest, { state: 'SOURCES_DISAGREE', detail: 'x', sourcesFailed: ['third.example'], sourcesDisagreeing: groups }));
    expect(full).toMatchObject({ status: 'SOURCES_DISAGREE', bitcoin: null, sourcesFailed: ['third.example'], sourcesDisagreeing: groups });
  });
});
