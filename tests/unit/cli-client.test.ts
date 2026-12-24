// The CLI's file-creating commands (stamp, upgrade, clean), multi-file hash, offline JSON and cancellation (ADR-015).
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run } from '../../src/cli/run';
import { concat, fromHex, toHex } from '../../src/core/bytes';
import { collectAttestations, parseProof, serializeProof } from '../../src/core/ots/codec';
import type { TsNode } from '../../src/core/ots/types';
import { upgradedName } from '../../src/ui/download';
import { calendar, makeHeader, routerFetch } from '../helpers/chain';
import { makeJpeg } from '../helpers/images';

const HOSTS = ['alice.btc.calendar.opentimestamps.org', 'bob.btc.calendar.opentimestamps.org', 'finney.calendar.eternitywall.com'];
const sha = (data: string | Uint8Array): Uint8Array => new Uint8Array(createHash('sha256').update(data).digest());

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'unaltered-cli-client-'));
  dirs.push(d);
  return d;
};
const put = (dir: string, name: string, data: string | Uint8Array): string => {
  writeFileSync(join(dir, name), data);
  return join(dir, name);
};
async function cli(argv: string[], signal?: AbortSignal): Promise<{ code: number; out: string; err: string }> {
  const o = { out: '', err: '' };
  const code = await run(argv, { out: (s) => void (o.out += s), err: (s) => void (o.err += s) }, signal);
  return { code, ...o };
}

let requests: string[];
/** Records every request, then routes it; anything unrouted fails. */
function network(...handlers: Parameters<typeof routerFetch>): void {
  const route = routerFetch(...handlers);
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(String(input));
    return route(input, init);
  }) as typeof fetch);
}
const allCalendars = () => HOSTS.map((h) => calendar(h));

beforeEach(() => {
  requests = [];
  network();
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('cli stamp', () => {
  it('writes one pending receipt per file from a single submission', async () => {
    network(...allCalendars());
    const d = tmp();
    const a = put(d, 'a.txt', 'abc');
    const b = put(d, 'b.txt', 'def');
    const r = await cli(['stamp', a, b]);
    expect(r.code).toBe(0);
    expect(requests).toHaveLength(3); // one POST per calendar, not per file
    expect(r.out).toContain('status: PENDING');
    expect(r.out).toContain('not yet proof');
    expect(r.err).toBe('');
    for (const [file, content] of [[a, 'abc'], [b, 'def']] as const) {
      const proof = parseProof(readFileSync(`${file}.ots`));
      expect(toHex(proof.digest)).toBe(toHex(sha(content)));
      expect(collectAttestations(proof.root).every((x) => x.attestation.kind === 'pending')).toBe(true);
      expect((await cli(['verify', file])).code).toBe(2);
      expect(readFileSync(file, 'utf8')).toBe(content);
    }
  });

  it('prints accepted and failed calendars and emits JSON', async () => {
    network(calendar(HOSTS[0]!), calendar(HOSTS[1]!), calendar(HOSTS[2]!, { status: 500 }));
    const f = put(tmp(), 'a.txt', 'abc');
    const r = await cli(['stamp', '--json', f]);
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out) as { format: string; status: string; items: { written: boolean }[]; calendars: { ok: boolean }[] };
    expect(j).toMatchObject({ format: 'UNALTERED-STAMP/1', status: 'PENDING', items: [{ written: true }] });
    expect(j.calendars.map((c) => c.ok)).toEqual([true, true, false]);
  });

  it('writes nothing and exits 6 when too few calendars accept', async () => {
    network(calendar(HOSTS[0]!), calendar(HOSTS[1]!, { status: 503 }), calendar(HOSTS[2]!, { status: 500 }));
    const d = tmp();
    const r = await cli(['stamp', put(d, 'a.txt', 'abc')]);
    expect(r.code).toBe(6);
    expect(r.err).toBe('error: Only 1 of the 2 required calendar servers accepted the fingerprint. No receipt was written.\n');
    expect(r.out).toContain('failed (The server answered with status 503.)');
    expect(readdirSync(d)).toEqual(['a.txt']);
  });

  it('refuses an existing receipt, or a dangling link there, before any request', async () => {
    const d = tmp();
    const a = put(d, 'a.txt', 'abc');
    const b = put(d, 'b.txt', 'def');
    put(d, 'b.txt.ots', 'keep me');
    let r = await cli(['stamp', a, b]);
    expect(r).toMatchObject({ code: 1, out: '', err: 'error: file 2 of 2: the output file already exists\n' });
    expect(readFileSync(`${b}.ots`, 'utf8')).toBe('keep me');
    symlinkSync(join(d, 'elsewhere'), `${a}.ots`);
    r = await cli(['stamp', a]);
    expect(r).toMatchObject({ code: 1, err: 'error: the output file already exists\n' });
    expect(existsSync(join(d, 'elsewhere'))).toBe(false);
    expect(requests).toEqual([]);
  });

  it.runIf(process.platform !== 'win32')('refuses bad inputs before any request', async () => {
    const d = tmp();
    const a = put(d, 'a.txt', 'abc');
    execFileSync('mkfifo', [join(d, 'pipe')]);
    mkdirSync(join(d, 'sub'));
    for (const [args, message] of [
      [[a, join(d, '.', 'a.txt')], 'duplicate file paths are ambiguous'],
      [[put(d, 'a\nb', 'x')], 'the file name contains control characters'],
      [[join(d, 'pipe')], 'not a regular file'],
      [[join(d, 'sub')], 'not a regular file'],
      [[join(d, 'missing')], 'file not found'],
      [Array.from({ length: 51 }, (_, i) => join(d, `f${i}`)), 'choose between 1 and 50 files'],
    ] as const) {
      const r = await cli(['stamp', ...args]);
      expect(r, message).toEqual({ code: 1, out: '', err: `error: ${message}\n` });
    }
    expect(requests).toEqual([]);
  });

  // Root ignores directory permissions.
  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)('refuses an unwritable folder before any request', async () => {
    const d = tmp();
    const a = put(d, 'a.txt', 'abc');
    chmodSync(d, 0o500);
    try {
      expect(await cli(['stamp', a])).toEqual({ code: 1, out: '', err: 'error: the output folder is not writable\n' });
    } finally {
      chmodSync(d, 0o700);
    }
    expect(requests).toEqual([]);
  });

  it('keeps the other receipts and exits 8 when one cannot be written after stamping', async () => {
    const d = tmp();
    const a = put(d, 'a.txt', 'abc');
    const b = put(d, 'b.txt', 'def');
    // Someone else creates b.txt.ots while the calendars are answering.
    network((url) => { if (url.host === HOSTS[0]) writeFileSync(`${b}.ots`, 'theirs'); return null; }, ...allCalendars());
    const r = await cli(['stamp', a, b]);
    expect(r.code).toBe(8);
    expect(r.err).toBe('error: file 2 of 2: the receipt was not written: the output file already exists\n');
    expect(r.out).toContain('NOT WRITTEN');
    expect(readFileSync(`${b}.ots`, 'utf8')).toBe('theirs');
    expect(parseProof(readFileSync(`${a}.ots`)).digest).toEqual(sha('abc'));
  });

  it('notes hidden metadata without cleaning anything', async () => {
    network(...allCalendars());
    const d = tmp();
    const jpg = put(d, 'p.jpg', makeJpeg({ exif: { gps: true } }));
    const pdf = put(d, 'r.pdf', '%PDF-1.7 x');
    const r = await cli(['stamp', jpg, pdf]);
    expect(r.code).toBe(0);
    expect(r.err).toContain(`note: ${jpg} may hold hidden data`);
    expect(r.err).toContain('"clean <file> <out>"');
    expect(r.err).toContain(`note: ${pdf} may hold hidden data that this tool cannot remove.`);
    expect(parseProof(readFileSync(`${jpg}.ots`)).digest).toEqual(sha(readFileSync(jpg)));
    expect(readdirSync(d)).toHaveLength(4);
  });

  it.each([['SIGINT', 130], ['SIGTERM', 143]] as const)('stops on %s during submission and leaves no receipt', async (name, code) => {
    const controller = new AbortController();
    vi.stubGlobal('fetch', ((_u: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      controller.abort(name);
    })) as typeof fetch);
    const d = tmp();
    const r = await cli(['stamp', put(d, 'a.txt', 'abc')], controller.signal);
    expect(r).toEqual({ code, out: '', err: 'error: cancelled\n' });
    expect(readdirSync(d)).toEqual(['a.txt']);
  });
});

/** A calendar answer that anchors `commitment` in a block, with the Merkle root that block would need. */
function anchored(commitment: Uint8Array, height = 42): { tree: TsNode; root: Uint8Array } {
  const joined = concat(commitment, Uint8Array.of(9));
  const root = sha(joined);
  const end: TsNode = { msg: root, attestations: [{ kind: 'bitcoin', height }], children: [] };
  const mid: TsNode = { msg: joined, attestations: [], children: [{ op: { kind: 'sha256' }, node: end }] };
  return { tree: { msg: commitment, attestations: [], children: [{ op: { kind: 'append', arg: Uint8Array.of(9) }, node: mid }] }, root };
}
const pendingReceipt = (content: string, uri = `https://${HOSTS[0]}`): Uint8Array => {
  const digest = sha(content);
  return serializeProof({ digest, root: { msg: digest, attestations: [{ kind: 'pending', uri }], children: [] } });
};
const confirm = () => calendar(HOSTS[0]!, { onTimestamp: (c) => anchored(c).tree });

describe('cli upgrade', () => {
  it('writes <name>.upgraded.ots, leaves the input alone and does not claim verification', async () => {
    network(confirm());
    const d = tmp();
    const bytes = pendingReceipt('abc');
    const input = put(d, 'a.txt.ots', bytes);
    const r = await cli(['upgrade', input]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Bitcoin data added (not verified), claimed block 42');
    expect(r.out).toContain('Upgrading is not verification.');
    expect(readFileSync(input)).toEqual(Buffer.from(bytes));
    const out = join(d, upgradedName('a.txt.ots'));
    expect(collectAttestations(parseProof(readFileSync(out)).root).map((x) => x.attestation.kind)).toEqual(['bitcoin']);

    const again = await cli(['upgrade', '--json', out]);
    expect(again.code).toBe(0);
    expect(JSON.parse(again.out)).toMatchObject({ format: 'UNALTERED-UPGRADE/1', items: [{ result: 'BITCOIN_PRESENT', output: null, bitcoinHeights: [42] }] });
    expect(readdirSync(d)).toHaveLength(2);
  });

  it('asks once for a commitment shared by several receipts', async () => {
    network(confirm());
    const d = tmp();
    const r = await cli(['upgrade', put(d, 'one.ots', pendingReceipt('abc')), put(d, 'two.ots', pendingReceipt('abc'))]);
    expect(r.code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(readdirSync(d).sort()).toEqual(['one.ots', 'one.upgraded.ots', 'two.ots', 'two.upgraded.ots']);
  });

  it('tells pending, calendar failure and unknown calendar apart and writes nothing', async () => {
    network(calendar(HOSTS[0]!), calendar(HOSTS[1]!, { onTimestamp: () => { throw new Error('down'); } }));
    const d = tmp();
    const pending = put(d, 'p.ots', pendingReceipt('p'));
    const r = await cli(['upgrade', pending]);
    expect(r.code).toBe(2);
    expect(r.out).toContain('still pending: not yet proof');
    const all = await cli(['upgrade', pending, put(d, 'f.ots', pendingReceipt('f', `https://${HOSTS[1]}`)), put(d, 'u.ots', pendingReceipt('u', 'https://calendar.invalid'))]);
    expect(all.code).toBe(8);
    expect(all.out).toContain('calendar failed: the receipt is still pending');
    expect(all.out).toContain('unknown calendar, not contacted');
    expect(requests.some((u) => u.includes('calendar.invalid'))).toBe(false);
    expect(readdirSync(d).sort()).toEqual(['f.ots', 'p.ots', 'u.ots']);
  });

  it('reports a damaged receipt and an existing output per item, without overwriting', async () => {
    network(confirm());
    const d = tmp();
    const bad = put(d, 'bad.ots', 'not a receipt');
    const taken = put(d, 'taken.ots', pendingReceipt('t'));
    put(d, 'taken.upgraded.ots', 'keep me');
    const good = put(d, 'good.ots', pendingReceipt('g'));
    const r = await cli(['upgrade', '--json', bad, taken, good]);
    expect(r.code).toBe(8);
    const items = (JSON.parse(r.out) as { items: { result: string; output: string | null; error?: string }[] }).items;
    expect(items[0]).toMatchObject({ result: 'ERROR', output: null });
    expect(items[0]!.error).toBeTruthy();
    expect(items[1]).toMatchObject({ output: null, error: 'the output file already exists' });
    expect(items[2]).toMatchObject({ result: 'BITCOIN_ADDED', output: join(d, 'good.upgraded.ots') });
    expect(readFileSync(join(d, 'taken.upgraded.ots'), 'utf8')).toBe('keep me');
  });

  it('refuses duplicate receipts and stops when interrupted', async () => {
    const d = tmp();
    const f = put(d, 'a.ots', pendingReceipt('a'));
    expect((await cli(['upgrade', f, f])).err).toBe('error: duplicate file paths are ambiguous\n');
    const controller = new AbortController();
    controller.abort('SIGINT');
    expect(await cli(['upgrade', f], controller.signal)).toEqual({ code: 130, out: '', err: 'error: cancelled\n' });
    expect(readdirSync(d)).toEqual(['a.ots']);
    expect(requests).toEqual([]);
  });
});

describe('cli clean', () => {
  it('writes a cleaned copy with its fingerprint and leaves the original alone', async () => {
    const d = tmp();
    const bytes = makeJpeg({ exif: { gps: true, orientation: 6 } });
    const input = put(d, 'p.jpg', bytes);
    const out = join(d, 'c.jpg');
    const r = await cli(['clean', input, out]);
    expect(r.code).toBe(0);
    const cleaned = readFileSync(out);
    expect(cleaned.includes('SECRET-GPS-LOCATION')).toBe(false);
    expect(r.out).toContain('Camera data (EXIF), including GPS location');
    expect(r.out).toContain('stored rotated');
    expect(r.out).toContain('Only hidden metadata is removed.');
    expect(r.out.replaceAll(' ', '')).toContain(toHex(sha(cleaned)));
    expect(readFileSync(input)).toEqual(Buffer.from(bytes));

    const json = await cli(['clean', '--json', input, join(d, 'c2.jpg')]);
    expect(JSON.parse(json.out)).toMatchObject({ format: 'UNALTERED-CLEAN/1', status: 'CLEANED', type: 'jpeg', orientation: 6, sha256: toHex(sha(cleaned)) });
  });

  it('never overwrites, not even the input', async () => {
    const d = tmp();
    const input = put(d, 'p.jpg', makeJpeg({ exif: { gps: true } }));
    const before = readFileSync(input);
    const r = await cli(['clean', input, input]);
    expect(r).toEqual({ code: 1, out: '', err: 'error: the output file already exists\n' });
    expect(readFileSync(input)).toEqual(before);
  });

  it('gives unsupported and rejected files distinct codes and writes nothing', async () => {
    const d = tmp();
    const pdf = put(d, 'r.pdf', '%PDF-1.7 x');
    const broken = put(d, 'broken.jpg', fromHex('ffd8ffe000'));
    const huge = put(d, 'huge.jpg', fromHex('ffd8ff'));
    truncateSync(huge, 256 * 1024 * 1024 + 1); // sparse
    expect((await cli(['clean', pdf, join(d, 'o1')])).code).toBe(3);
    expect((await cli(['clean', broken, join(d, 'o2')])).code).toBe(4);
    const big = await cli(['clean', huge, join(d, 'o3')]);
    expect(big.code).toBe(4);
    expect(big.err).toBe('error: The file is too large to clean (256 MiB limit). Nothing was written.\n');
    expect(readdirSync(d).sort()).toEqual(['broken.jpg', 'huge.jpg', 'r.pdf']);
  });
});

describe('cli hash of several files', () => {
  it('prints one checksum line per file and goes on past a failure', async () => {
    const d = tmp();
    const a = put(d, 'a', 'abc');
    const b = put(d, 'b', 'def');
    const r = await cli(['hash', a, join(d, 'missing'), b]);
    expect(r).toEqual({ code: 1, out: `${toHex(sha('abc'))}  ${a}\n${toHex(sha('def'))}  ${b}\n`, err: 'error: file 2 of 3: file not found\n' });
  });

  it('hashes a file past the cross-check limit', async () => {
    const f = put(tmp(), 'big', 'abc');
    truncateSync(f, 64 * 1024 * 1024 + 5);
    const expected = toHex(sha(readFileSync(f)));
    expect(await cli(['hash', f])).toEqual({ code: 0, out: `${expected}  ${f}\n`, err: '' });
  });

  it('stops between chunks when interrupted', async () => {
    const f = put(tmp(), 'big', 'abc');
    truncateSync(f, 64 * 1024 * 1024 + 5);
    const controller = new AbortController();
    const pending = cli(['hash', f], controller.signal);
    controller.abort('SIGINT');
    expect(await pending).toEqual({ code: 130, out: '', err: 'error: cancelled\n' });
  });
});

describe('cli verify-offline --json', () => {
  it('reports the supplied-header result as JSON', async () => {
    const d = tmp();
    const digest = sha('abc');
    const file = put(d, 'a', 'abc');
    const { tree, root } = anchored(digest, 7);
    const ots = put(d, 'a.ots', serializeProof({ digest, root: tree }));
    const header = makeHeader(root);
    const hex = put(d, 'h.hex', `${toHex(header.raw)}\n`);
    const r = await cli(['verify-offline', '--json', file, ots, '7', header.hashHex, hex]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ format: 'UNALTERED-OFFLINE-VERIFICATION/1', status: 'MATCHED_TRUSTED_HEADER', trust: 'USER_SUPPLIED_HEADER', header: { height: 7 } });
    const other = await cli(['verify-offline', '--json', put(d, 'b', 'zzz'), ots, '7', header.hashHex, hex]);
    expect(other.code).toBe(3);
    expect(JSON.parse(other.out)).toMatchObject({ status: 'NO_MATCH_FILE', header: null });
    expect(requests).toEqual([]);
  });
});

describe('cli --help and --version', () => {
  it('prints to stdout and exits 0', async () => {
    const help = await cli(['--help']);
    expect(help.code).toBe(0);
    for (const word of ['stamp <file>...', 'upgrade <receipt.ots>...', 'clean <file> <out>']) expect(help.out).toContain(word);
    expect(await cli(['--version'])).toEqual({ code: 0, out: 'unaltered dev\n', err: '' });
    expect((await cli(['constructor'])).code).toBe(1);
  });
});

describe.runIf(process.platform === 'linux')('cli process signals', () => {
  it.each([['SIGINT', 130], ['SIGTERM', 143]] as const)('exits on %s while hashing', async (name, expected) => {
    const d = tmp();
    const bundle = join(d, 'cli.mjs');
    await build({ entryPoints: ['src/cli/main.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm' });
    const big = put(d, 'big', '');
    truncateSync(big, 8 * 1024 * 1024 * 1024); // sparse; far longer to hash than the test waits
    // The first output line shows the handlers are installed and the second file is being hashed.
    const child = spawn(process.execPath, [bundle, 'hash', put(d, 'small', 'abc'), big], { timeout: 8000, killSignal: 'SIGKILL' });
    let err = '';
    child.stderr.on('data', (c: Buffer) => { err += c.toString(); });
    child.stdout.once('data', () => child.kill(name));
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    expect({ code, err }).toEqual({ code: expected, err: 'error: cancelled\n' });
  }, 15_000);
});
