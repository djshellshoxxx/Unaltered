import { describe, expect, it } from 'vitest';
import { verifyBatch } from '../../src/core/reports/batch-verify';

describe('bounded batch verification', () => {
  it('keeps per-item results and never upgrades a pending result to verified', async () => {
    const calls: string[] = [];
    const results = await verifyBatch(['one', 'two', 'three'], async (name) => {
      calls.push(name);
      if (name === 'two') throw new Error('Unreadable receipt');
      return { state: 'PENDING' as const, detail: 'Awaiting confirmation' };
    });
    expect(calls).toEqual(['one', 'two', 'three']);
    expect(results.map(r => r.status)).toEqual(['PENDING', 'ERROR', 'PENDING']);
    expect(results[1]!.error).toContain('Unreadable receipt');
  });
  it('rejects unbounded batches before executing any work', async () => {
    let called = false;
    await expect(verifyBatch(Array.from({ length: 51 }, (_, i) => i), async () => {
      called = true;
      return { state: 'PENDING' as const, detail: '' };
    })).rejects.toThrow();
    expect(called).toBe(false);
  });
  it('stops scheduling new items after cancellation', async () => {
    const controller = new AbortController();
    const visited: number[] = [];
    const result = await verifyBatch([1, 2, 3], async n => {
      visited.push(n);
      if (n === 1) controller.abort();
      return { state: 'PENDING' as const, detail: '' };
    }, controller.signal);
    expect(visited).toEqual([1]);
    expect(result).toHaveLength(1);
  });
  it('does not turn a cancelled in-flight verification into a misleading error result', async () => {
    const controller = new AbortController();
    const visited: string[] = [];
    const report = { state: 'PENDING' as const, detail: 'Awaiting confirmation' };
    const results = await verifyBatch(['first', 'cancelled', 'not-started'], async item => {
      visited.push(item);
      if (item === 'cancelled') {
        controller.abort();
        throw new DOMException('The operation was aborted', 'AbortError');
      }
      return report;
    }, controller.signal);
    expect(visited).toEqual(['first', 'cancelled']);
    expect(results).toEqual([{ input: 'first', status: 'PENDING', report }]);
  });
  it('rejects an empty batch', async () => {
    await expect(verifyBatch([], async () => ({ state: 'PENDING' as const, detail: '' }))).rejects.toThrow();
  });
  it('streams each completed result and never the one interrupted by cancellation', async () => {
    const controller = new AbortController();
    const seen: [string, number][] = [];
    const results = await verifyBatch(['first', 'second'], async item => {
      if (item === 'second') {
        controller.abort();
        throw new DOMException('The operation was aborted', 'AbortError');
      }
      return { state: 'PENDING' as const, detail: '' };
    }, controller.signal, (result, index) => seen.push([result.input, index]));
    expect(seen).toEqual([['first', 0]]);
    expect(results).toHaveLength(1);
  });
});
