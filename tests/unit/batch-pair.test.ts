import { describe, expect, it } from 'vitest';
import { receiptName, upgradedName } from '../../src/ui/download';
import { pairEvidenceFiles, planEvidencePairs } from '../../src/core/reports/batch-pair';

describe('batch file/receipt pairing', () => {
  it('pairs exact original filenames with .ots receipts regardless of input order', () => {
    const result = pairEvidenceFiles(['a.txt', 'b.txt'], ['b.txt.ots', 'a.txt.ots']);
    expect(result).toEqual([{ fileName: 'a.txt', receiptName: 'a.txt.ots' }, { fileName: 'b.txt', receiptName: 'b.txt.ots' }]);
  });
  it('pairs browser downloads by their exact sanitized or shortened names and preserves explicit sibling names', () => {
    const long = 'a'.repeat(205);
    const originals = [long, '.draft', 'a?b', 'other?.txt'];
    const receipts = ['_draft.ots', 'a_b.ots', 'other?.txt.ots', 'a'.repeat(196) + '.ots'];
    expect(pairEvidenceFiles(originals, receipts, receiptName).map(pair => pair.receiptName)).toEqual([
      receipts[3], receipts[0], receipts[1], receipts[2],
    ]);
  });
  it('rejects colliding download names even with an unrelated extra receipt or reversed inputs', () => {
    const names = ['a?', 'a_'];
    for (const originals of [names, [...names].reverse()]) {
      expect(() => pairEvidenceFiles(originals, ['a_.ots', 'unused.ots'], receiptName)).toThrow(/ambiguous/);
    }
  });
  it('rejects missing and duplicate names instead of silently pairing wrong files', () => {
    expect(() => pairEvidenceFiles(['a.txt'], ['b.txt.ots'])).toThrow();
    expect(() => pairEvidenceFiles(['a.txt', 'a.txt'], ['a.txt.ots'])).toThrow();
    expect(() => pairEvidenceFiles(['a.txt'], ['a.txt.ots', 'a.txt.ots'])).toThrow();
  });
  it('enforces a bounded count and rejects unpaired extras', () => {
    expect(() => pairEvidenceFiles(['a'], ['a.ots', 'b.ots'])).toThrow();
    expect(() => pairEvidenceFiles(Array.from({ length: 51 }, (_, i) => String(i)), [])).toThrow();
  });
  it('rejects unnamed originals and receipts before creating misleading evidence pairs', () => {
    expect(() => pairEvidenceFiles([''], ['.ots'])).toThrow(/non-empty/i);
    expect(() => pairEvidenceFiles(['named.txt'], [''])).toThrow(/non-empty/i);
    expect(() => pairEvidenceFiles(['named.txt', ''], ['named.txt.ots', '.ots'])).toThrow(/non-empty/i);
  });
  it('preserves exact-case and Unicode filename identity without guessing', () => {
    expect(pairEvidenceFiles(['Résumé.txt', 'notes.ots'], ['notes.ots.ots', 'Résumé.txt.ots']))
      .toEqual([
        { fileName: 'Résumé.txt', receiptName: 'Résumé.txt.ots' },
        { fileName: 'notes.ots', receiptName: 'notes.ots.ots' },
      ]);
    expect(() => pairEvidenceFiles(['Résumé.txt'], ['résumé.txt.ots'])).toThrow();
    expect(() => pairEvidenceFiles(['é.txt'], ['e\u0301.txt.ots'])).toThrow();
  });
  it('accepts exactly 50 unambiguous pairs regardless of receipt order', () => {
    const originals = Array.from({ length: 50 }, (_, i) => `file-${i}.bin`);
    const receipts = originals.map(name => name + '.ots').reverse();
    const result = pairEvidenceFiles(originals, receipts);
    expect(result).toHaveLength(50);
    expect(result[0]).toEqual({ fileName: 'file-0.bin', receiptName: 'file-0.bin.ots' });
    expect(result[49]).toEqual({ fileName: 'file-49.bin', receiptName: 'file-49.bin.ots' });
  });
});

describe('pairing with upgraded receipts and named problems', () => {
  const plan = (files: string[], receipts: string[]): ReturnType<typeof planEvidencePairs> =>
    planEvidencePairs(files, receipts, receiptName, upgradedName);

  it('accepts the upgraded download name only when no plain receipt is present', () => {
    expect(plan(['a.txt'], ['a.txt.upgraded.ots']).pairs).toEqual([{ fileName: 'a.txt', receiptName: 'a.txt.upgraded.ots' }]);
    expect(plan(['.draft'], ['_draft.upgraded.ots']).pairs).toEqual([{ fileName: '.draft', receiptName: '_draft.upgraded.ots' }]);
    const long = 'a'.repeat(205);
    const saved = upgradedName(receiptName(long));
    expect(plan([long], [saved]).pairs).toEqual([{ fileName: long, receiptName: saved }]);
  });
  it('refuses to choose between a plain and an upgraded receipt', () => {
    const r = plan(['a.txt'], ['a.txt.upgraded.ots', 'a.txt.ots']);
    expect(r.pairs).toEqual([]);
    expect(r.problems).toEqual([{ kind: 'ambiguous', name: 'a.txt', receipts: ['a.txt.ots', 'a.txt.upgraded.ots'] }]);
  });
  it('gives an exact receipt to its own file before reading it as an upgraded name', () => {
    expect(plan(['a', 'a.upgraded'], ['a.upgraded.ots', 'a.ots']).pairs).toEqual([
      { fileName: 'a', receiptName: 'a.ots' }, { fileName: 'a.upgraded', receiptName: 'a.upgraded.ots' },
    ]);
    expect(plan(['a', 'a.upgraded'], ['a.upgraded.ots']).problems).toEqual([{ kind: 'missing', name: 'a' }]);
  });
  it('names every file without a receipt and every unused receipt, never pairing by order', () => {
    expect(plan(['a.txt', 'b.txt'], ['c.txt.ots']).problems).toEqual([
      { kind: 'missing', name: 'a.txt' }, { kind: 'missing', name: 'b.txt' }, { kind: 'unused', name: 'c.txt.ots' },
    ]);
    expect(plan(['a.txt', 'a.txt'], ['a.txt.ots']).problems).toEqual([{ kind: 'duplicate', name: 'a.txt' }]);
    expect(plan([], []).problems).toEqual([{ kind: 'limit' }]);
  });
});
