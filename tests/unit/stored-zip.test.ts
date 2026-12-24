import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 as zlibCrc32 } from 'node:zlib';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { crc32 } from '../../src/core/crc32';
import { createStoredZip, uniqueNames } from '../../src/core/reports/stored-zip';

const bytes = (...b: number[]): Uint8Array => Uint8Array.from(b);

describe('CRC-32', () => {
  it('matches the published check value and zlib', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    fc.assert(fc.property(fc.uint8Array({ maxLength: 4096 }), (data) => crc32(data) === zlibCrc32(data)));
  });
});

describe('stored ZIP writer', () => {
  it('is read back byte for byte by an independent ZIP reader, including non-ASCII names', () => {
    const dir = mkdtempSync(join(tmpdir(), 'unaltered-zip-'));
    try {
      const path = join(dir, 'out.zip');
      writeFileSync(path, createStoredZip([
        { name: 'a.jpg.ots', data: bytes(1, 2, 3) },
        { name: 'año 日本.ots', data: bytes(0, 255) },
        { name: 'empty.ots', data: bytes() },
      ]));
      const script = 'import json,sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({i.filename:list(z.read(i)) for i in z.infolist()}))';
      const python = process.platform === 'win32' ? 'python' : 'python3';
      const read = JSON.parse(execFileSync(python, ['-I', '-c', script, path], { encoding: 'utf8' })) as unknown;
      expect(read).toEqual({ 'a.jpg.ots': [1, 2, 3], 'año 日本.ots': [0, 255], 'empty.ots': [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is deterministic', () => {
    const make = (): Uint8Array => createStoredZip([{ name: 'x', data: bytes(9) }]);
    expect(make()).toEqual(make());
  });

  it.each(['', '.', '..', 'a/b', 'a\\b', 'a\0b'])('refuses the unsafe entry name %j', (name) => {
    expect(() => createStoredZip([{ name, data: bytes(1) }])).toThrow();
  });

  it('refuses empty archives and names that collide on a case-insensitive file system', () => {
    expect(() => createStoredZip([])).toThrow();
    expect(() => createStoredZip([{ name: 'A.ots', data: bytes(1) }, { name: 'a.ots', data: bytes(2) }])).toThrow(/unique/);
    // Both unpaired surrogates are stored as the same replacement character.
    expect(() => createStoredZip([{ name: '\ud800.ots', data: bytes(1) }, { name: '\ud801.ots', data: bytes(2) }])).toThrow(/unique/);
    expect(uniqueNames(['\ud800.ots', '\ud801.ots'], '.ots')).toEqual(['\ud800.ots', '\ud801 (2).ots']);
  });
});

describe('unique archive names', () => {
  it('numbers later duplicates before the suffix and never takes a name used elsewhere', () => {
    expect(uniqueNames(['a.ots', 'A.ots', 'a (2).ots', 'a.ots'], '.ots')).toEqual(['a.ots', 'A (3).ots', 'a (2).ots', 'a (4).ots']);
    expect(uniqueNames(['x', 'x'])).toEqual(['x', 'x (2)']);
  });

  it('always yields names the ZIP writer accepts', () => {
    fc.assert(fc.property(fc.array(fc.constantFrom('a.ots', 'A.ots', 'a (2).ots', 'b.ots', 'á.ots', 'á.ots'), { minLength: 1, maxLength: 30 }), (names) => {
      const out = uniqueNames(names, '.ots');
      createStoredZip(out.map((name) => ({ name, data: bytes(1) })));
      return out.length === names.length;
    }));
  });
});
