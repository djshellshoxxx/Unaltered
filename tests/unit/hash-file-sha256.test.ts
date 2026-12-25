import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { toHex } from '../../src/core/bytes';
import { FileSha256 } from '../../src/core/hash/file-sha256';

// FileSha256 borrows internals of @noble/hashes (compression function, padding, field names). These tests compare it
// with Node's independent implementation, so a dependency update that changes those internals fails here.
const reference = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');
const pattern = (length: number, seed = 1): Uint8Array => Uint8Array.from({ length }, (_, i) => (i * 167 + seed * 31) & 0xff);

describe('FileSha256', () => {
  it('matches the reference at every length around the block and padding boundaries', () => {
    for (let length = 0; length <= 260; length++) {
      const data = pattern(length);
      expect(toHex(new FileSha256().update(data).digest()), `length ${length}`).toBe(reference(data));
    }
  });

  it('matches the reference for state words with the top bit set and for extreme input words', () => {
    for (const byte of [0x00, 0x7f, 0x80, 0xff]) {
      const data = new Uint8Array(4096).fill(byte);
      expect(toHex(new FileSha256().update(data).digest())).toBe(reference(data));
    }
  });

  it('is independent of how the input is split and of its offset in a larger buffer (property)', () => {
    fc.assert(fc.property(
      fc.uint8Array({ maxLength: 3000 }), fc.array(fc.integer({ min: 0, max: 400 }), { maxLength: 40 }), fc.integer({ min: 0, max: 7 }),
      (data, cuts, offset) => {
        const backing = new Uint8Array(data.length + offset + 5).fill(0xaa);
        backing.set(data, offset);
        const view = backing.subarray(offset, offset + data.length);
        const h = new FileSha256();
        let pos = 0;
        for (const cut of cuts) { h.update(view.subarray(pos, pos + cut)); pos = Math.min(pos + cut, view.length); }
        h.update(view.subarray(pos));
        expect(toHex(h.digest())).toBe(reference(data));
      },
    ), { numRuns: 200 });
  });

  it('keeps interleaved hashes apart, including one that uses the library class', () => {
    // All instances share the library's message schedule buffer, so only the state words may carry over between calls.
    const inputs = [pattern(1000, 1), pattern(1000, 2), pattern(1000, 3)];
    const hashes = [new FileSha256(), sha256.create(), new FileSha256()];
    for (let pos = 0; pos < 1000; pos += 70) hashes.forEach((h, i) => h.update(inputs[i]!.subarray(pos, pos + 70)));
    expect(hashes.map((h) => toHex(h.digest()))).toEqual(inputs.map(reference));
  });

  it('clones a hash in progress without sharing its state', () => {
    const data = pattern(300);
    const h = new FileSha256().update(data.subarray(0, 100));
    const copy = h.clone();
    copy.update(new Uint8Array(200));
    expect(toHex(h.update(data.subarray(100)).digest())).toBe(reference(data));
    expect(toHex(copy.digest())).toBe(reference(Uint8Array.from([...data.subarray(0, 100), ...new Uint8Array(200)])));
  });

  it('wipes the state after the digest and refuses further use', () => {
    const h = new FileSha256().update(pattern(200));
    h.digest();
    expect(Array.from(h['state'].words)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(() => h.update(pattern(1))).toThrow();
    expect(() => h.digest()).toThrow();
  });

  it('needs only the approved sha2 entry point of the library (NFR-2, docs/DEPENDENCIES.md)', () => {
    const src = new URL('../../src/', import.meta.url);
    const imports = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))
      .flatMap((f) => readFileSync(new URL(f.replaceAll('\\', '/'), src), 'utf8').match(/(?<=from ')@noble\/hashes[^']*/g) ?? []);
    expect([...new Set(imports)]).toEqual(['@noble/hashes/sha2.js']);
  });
});
