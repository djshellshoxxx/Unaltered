// FR-1 differential check in the CLI: a native digest that disagrees with @noble/hashes is never printed.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { run } from '../../src/cli/run';

vi.mock('node:crypto', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:crypto')>();
  return { ...real, createHash: () => ({ update: () => undefined, digest: () => Buffer.alloc(32) }) };
});

it('fails with an internal error instead of printing either digest', async () => {
  const d = mkdtempSync(join(tmpdir(), 'unaltered-cli-mismatch-'));
  try {
    writeFileSync(join(d, 'a'), 'abc');
    const o = { out: '', err: '' };
    expect(await run(['hash', join(d, 'a')], { out: (s) => void (o.out += s), err: (s) => void (o.err += s) })).toBe(1);
    expect(o).toEqual({ out: '', err: 'error: internal error: two SHA-256 implementations disagree\n' });
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
