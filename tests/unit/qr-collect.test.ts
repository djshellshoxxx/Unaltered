import { describe, expect, it } from 'vitest';
import { certificateProgress, printedPage, symbolRanges } from '../../src/core/archive/qr-collect';
import { encodeReceiptFrames } from '../../src/core/archive/frames';

const receipt = (seed: number): Uint8Array => Uint8Array.from({ length: 200 }, (_, i) => (i * seed) & 255);

describe('certificateProgress', () => {
  it('lists missing symbols and the inputs that hold each certificate', async () => {
    const frames = await encodeReceiptFrames(receipt(3), 100); // 10 symbols
    const [found] = certificateProgress([[frames[0]!, frames[1]!], [], [frames[6]!, frames[0]!]])!;
    expect(found).toMatchObject({ total: 10, present: [0, 1, 6], missing: [2, 3, 4, 5, 7, 8, 9], conflicting: [], sources: [0, 2] });
    expect(found!.id).toHaveLength(8);
    expect(symbolRanges(found!.missing)).toBe('3–6, 8–10');
  });
  it('keeps a foreign certificate apart and reports two different copies of one symbol', async () => {
    const a = await encodeReceiptFrames(receipt(3), 100);
    const b = await encodeReceiptFrames(receipt(5), 100);
    expect(certificateProgress([a, b])!.map(c => c.sources)).toEqual([[0], [1]]);
    const damaged = a[2]!.slice(); damaged[90]! ^= 1;
    expect(certificateProgress([a, [damaged]])![0]!.conflicting).toEqual([2]);
    expect(certificateProgress([[a[0]!], [a[2]!], [damaged]])![0]!.conflictSources).toEqual([1, 2]);
  });
  it('refuses anything that is not a version 1 frame', async () => {
    const [frame] = await encodeReceiptFrames(receipt(3), 300);
    const badMagic = frame!.slice(); badMagic[0]! ^= 1;
    const badIndex = frame!.slice(); badIndex[31] = 1;
    for (const bad of [new Uint8Array(10), badMagic, badIndex]) expect(certificateProgress([[bad]])).toBeNull();
  });
  it('matches the printed layout', () => {
    expect([0, 1, 2, 5, 6, 9].map(printedPage)).toEqual([1, 1, 2, 2, 3, 3]);
    expect(symbolRanges([])).toBe('');
  });
});
