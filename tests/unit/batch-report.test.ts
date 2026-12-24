import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256 } from '@noble/hashes/sha2.js';
import { afterEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli/run';
import { toHex } from '../../src/core/bytes';
import { serializeProof } from '../../src/core/ots/codec';
import { verify } from '../../src/core/ots/verify';
import { createBatchReportJson, summarizeBatch } from '../../src/core/reports/batch-report';
import { verifyBatch } from '../../src/core/reports/batch-verify';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const content = new TextEncoder().encode('batch report');
const digest = sha256(content);
const pending = serializeProof({ digest, root: { msg: digest, children: [], attestations: [{ kind: 'pending', uri: 'https://calendar.example' }] } });

describe('batch verification report', () => {
  it('is byte-for-byte the document the CLI writes for the same items', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'unaltered-batch-report-'));
    dirs.push(dir);
    const match = join(dir, 'match.txt');
    const other = join(dir, 'other.txt');
    writeFileSync(match, content);
    writeFileSync(other, 'different');
    writeFileSync(`${match}.ots`, pending);
    writeFileSync(`${other}.ots`, pending);
    let cli = '';
    await run(['batch', '--json', match, other], { out: (s) => void (cli += s), err: () => {} });

    const inputs = [match, other].map((fileName) => ({ fileName, receiptName: `${fileName}.ots` }));
    const results = await verifyBatch(inputs, (i) => verify(i.fileName === match ? digest : sha256(new TextEncoder().encode('different')), pending, { sources: [], minSources: 2 }));
    const hexes = new Map([[match, toHex(digest)], [other, toHex(sha256(new TextEncoder().encode('different')))]]);
    expect(createBatchReportJson(results, (name) => hexes.get(name))).toBe(cli);
  });

  it('never counts pending or errors as verified and marks a stopped run incomplete', () => {
    const results = [
      { input: { fileName: 'a', receiptName: 'a.ots' }, status: 'PENDING' as const, report: { state: 'PENDING' as const, detail: '' } },
      { input: { fileName: 'b', receiptName: 'b.ots' }, status: 'ERROR' as const, error: 'Something went wrong.' },
    ];
    expect(summarizeBatch(results)).toEqual({ verified: 0, pending: 1, notVerified: 1 });
    const json = JSON.parse(createBatchReportJson(results, () => '0'.repeat(64), 3)) as Record<string, unknown>;
    expect(json.incomplete).toEqual({ checked: 2, selected: 3 });
    expect(JSON.parse(createBatchReportJson(results, () => '0'.repeat(64)))).not.toHaveProperty('incomplete');
  });
});
