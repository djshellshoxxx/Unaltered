// The browser build ships jsQR without its Kanji text table. What the app reads from it must not change.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type jsQR from 'jsqr';
import { withoutKanjiText } from '../../scripts/lib/qr-decoder.mjs';
import { qrcodegen } from '../../src/vendor/qrcodegen';

type Decode = typeof jsQR;
const require = createRequire(import.meta.url);
const source = readFileSync(require.resolve('jsqr'), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'unaltered-jsqr-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const load = (name: string, code: string): Decode => {
  writeFileSync(join(dir, name), code);
  const m = require(join(dir, name)) as Decode & { default?: Decode };
  return m.default ?? m;
};

function raster(qr: qrcodegen.QrCode, scale = 4): { data: Uint8ClampedArray; size: number } {
  const size = (qr.size + 8) * scale;
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (qr.getModule(Math.floor(x / scale) - 4, Math.floor(y / scale) - 4)) data.fill(0, (y * size + x) * 4, (y * size + x) * 4 + 3);
  }
  return { data, size };
}

describe('QR decoder in the browser build', () => {
  const original = load('pinned.cjs', source);
  const built = load('built.cjs', withoutKanjiText(source));

  it('reads the same bytes at the same place, also from Kanji and mixed symbols', () => {
    const { QrSegment, QrCode } = qrcodegen;
    const kanji = new QrSegment(QrSegment.Mode.KANJI, 2, [0xd9f, 0x1aaa].flatMap((v) => Array.from({ length: 13 }, (_, i) => (v >>> (12 - i)) & 1)));
    const bytes = QrSegment.makeBytes(Array.from({ length: 256 }, (_, i) => i));
    for (const segments of [[bytes], [kanji], [QrSegment.makeNumeric('0123456789'), kanji, bytes, QrSegment.makeAlphanumeric('A-Z 9')]]) {
      const { data, size } = raster(QrCode.encodeSegments(segments, QrCode.Ecc.MEDIUM));
      const expected = original(data, size, size);
      expect(expected?.binaryData.length).toBeGreaterThan(0);
      const actual = built(data, size, size);
      expect(actual?.binaryData).toEqual(expected?.binaryData);
      expect(actual?.location).toEqual(expected?.location);
    }
  });

  it('refuses a package that is not the expected one', () => {
    expect(source.length - withoutKanjiText(source).length).toBeGreaterThan(100_000);
    for (const changed of ['', source.replace('exports.shiftJISTable = {', 'exports.shiftJISTable = Object({'), `${source}\nx = shiftJISTable[c];`]) {
      expect(() => withoutKanjiText(changed)).toThrow('jsQR has changed');
    }
  });
});
