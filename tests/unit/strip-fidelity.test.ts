// Cleaning must not change the picture or the sound, and must not refuse what ordinary encoders write.
// Decoded pixels are compared in a browser by tests/e2e/strip-worker.spec.ts; here the coded data itself is compared.
import { deflateSync, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { concat, toHex } from '../../src/core/bytes';
import { stripMetadata } from '../../src/core/strip';
import { cleanMp3, cleanWav, selfCheckAudio } from '../../src/core/strip/audio';
import { cleanJpeg, selfCheckJpeg } from '../../src/core/strip/jpeg';
import { cleanPng } from '../../src/core/strip/png';
import { FRAME, makeWav, PCM } from '../helpers/audio';
import { chunk, contains, exifPayload } from '../helpers/images';
import { afterSoi, JPEG_ADOBE_RGB, JPEG_CMYK, JPEG_LOSSLESS, JPEG_PROGRESSIVE, JPEG_RESTART, segment, withFillBytes } from '../helpers/jpeg-fixtures';

const text = (s: string): Uint8Array => new TextEncoder().encode(s);
type Cleaned<T> = Extract<T, { kind: 'cleaned' }>;
function cleaned<T extends { kind: string }>(r: T): Cleaned<T> {
  if (r.kind !== 'cleaned') throw new Error(JSON.stringify(r));
  return r as Cleaned<T>;
}

describe('JPEG variants real encoders write', () => {
  const metadata = [segment(0xe1, exifPayload({ gps: true })), segment(0xfe, text('SECRET-COMMENT'))];

  for (const [name, input] of [['baseline with restart markers', JPEG_RESTART], ['progressive', JPEG_PROGRESSIVE], ['CMYK with an Adobe header', JPEG_CMYK],
    ['RGB with an Adobe header', JPEG_ADOBE_RGB]] as const) {
    it(`${name}: only the added metadata goes, every other byte stays`, () => {
      expect(toHex(cleaned(cleanJpeg(input)).output)).toBe(toHex(input));
      expect(toHex(cleaned(cleanJpeg(afterSoi(input, ...metadata))).output)).toBe(toHex(input));
    });
  }

  it('keeps a restart interval that changes between scans', () => {
    const secondScan = JPEG_PROGRESSIVE.indexOf(0xda, JPEG_PROGRESSIVE.indexOf(0xda) + 1) - 1;
    expect(JPEG_PROGRESSIVE[secondScan]).toBe(0xff);
    const input = concat(JPEG_PROGRESSIVE.subarray(0, secondScan), segment(0xdd, Uint8Array.of(0, 4)), JPEG_PROGRESSIVE.subarray(secondScan));
    expect(toHex(cleaned(cleanJpeg(input)).output)).toBe(toHex(input));
  });

  it('keeps a 12-bit frame with 16-bit quantisation values', () => {
    const input = concat(Uint8Array.of(0xff, 0xd8), segment(0xdb, concat(Uint8Array.of(0x10), new Uint8Array(128).fill(1))),
      segment(0xc1, Uint8Array.of(12, 0, 8, 0, 8, 1, 1, 0x11, 0)), segment(0xc4, concat(Uint8Array.of(0x03, 1), new Uint8Array(15), Uint8Array.of(0))),
      segment(0xda, Uint8Array.of(1, 1, 0x30, 0, 63, 0)), Uint8Array.of(0x12, 0xff, 0x00, 0x34, 0xff, 0xd9));
    expect(toHex(cleaned(cleanJpeg(input)).output)).toBe(toHex(input));
  });

  it('accepts a lossless JPEG, which has no quantisation table', () => {
    const r = cleaned(cleanJpeg(JPEG_LOSSLESS));
    expect(selfCheckJpeg(r.output)).toBeNull();
    expect(r.removed).toEqual([]);
  });

  it('still refuses any other JPEG without a quantisation table', () => {
    const at = JPEG_ADOBE_RGB.findIndex((v, i) => v === 0xff && JPEG_ADOBE_RGB[i + 1] === 0xdb);
    const length = (JPEG_ADOBE_RGB[at + 2]! << 8) | JPEG_ADOBE_RGB[at + 3]!;
    expect(cleanJpeg(concat(JPEG_ADOBE_RGB.subarray(0, at), JPEG_ADOBE_RGB.subarray(at + 2 + length))).kind).toBe('rejected');
  });

  it('accepts fill bytes before restart markers and drops them, in single- and multi-scan files', () => {
    for (const input of [JPEG_RESTART, JPEG_PROGRESSIVE]) {
      const padded = withFillBytes(input);
      expect(padded.length).toBeGreaterThan(input.length);
      const r = cleaned(cleanJpeg(padded));
      expect(toHex(r.output)).toBe(toHex(input));
      expect(selfCheckJpeg(r.output)).toBeNull();
    }
  });

  it('refuses a stuffed zero after a fill byte: that is neither data nor a marker', () => {
    const at = JPEG_PROGRESSIVE.lastIndexOf(0xd6) - 1; // a restart marker inside the last scan
    const broken = JPEG_PROGRESSIVE.slice();
    broken.set([0xff, 0xff, 0x00], at - 1);
    expect(cleanJpeg(broken)).toEqual({ kind: 'rejected', reason: 'Invalid JPEG marker.' });
  });

  it('keeps the colour transform of an over-long Adobe header, without the extra bytes', () => {
    const at = JPEG_ADOBE_RGB.findIndex((v, i) => v === 0xff && JPEG_ADOBE_RGB[i + 1] === 0xee);
    const header = JPEG_ADOBE_RGB.subarray(at + 4, at + 16);
    const long = concat(JPEG_ADOBE_RGB.subarray(0, at), segment(0xee, concat(header, text('SECRET'))), JPEG_ADOBE_RGB.subarray(at + 16));
    const r = cleaned(cleanJpeg(long));
    expect(toHex(r.output)).toBe(toHex(JPEG_ADOBE_RGB));
    expect(r.removed).toEqual(['Other application data (APP14)']);
  });

  it('keeps a first JFIF header that stands after the frame header: decoders still take the colours from it', () => {
    const late = (jpeg: Uint8Array): Uint8Array => {
      const dht = jpeg.findIndex((b, i) => b === 0xff && jpeg[i + 1] === 0xc4);
      return concat(jpeg.subarray(0, dht), JFIF, jpeg.subarray(dht));
    };
    const JFIF = segment(0xe0, concat(new TextEncoder().encode('JFIF\0'), Uint8Array.of(1, 1, 0, 0, 1, 0, 1, 0, 0)));
    expect(cleanJpeg(late(JPEG_ADOBE_RGB))).toMatchObject({ kind: 'cleaned', output: late(JPEG_ADOBE_RGB), removed: [] });
    // A second one still goes.
    expect(cleanJpeg(late(JPEG_RESTART))).toMatchObject({ kind: 'cleaned', output: JPEG_RESTART, removed: ['Extra JFIF header'] });
  });

  it('keeps the last of several Adobe headers, as decoders do', () => {
    const ycc = text('Adobe\0d\0\0\0\0\x01');
    expect(ycc).toHaveLength(12);
    expect(toHex(cleaned(cleanJpeg(afterSoi(JPEG_ADOBE_RGB, segment(0xee, ycc)))).output)).toBe(toHex(JPEG_ADOBE_RGB));
  });
});

describe('colour profiles and multi-picture data are told apart', () => {
  const icc = segment(0xe2, concat(text('ICC_PROFILE\0'), Uint8Array.of(1, 1), new Uint8Array(20)));
  const mpf = segment(0xe2, concat(text('MPF\0'), text('II*\0'), new Uint8Array(20)));

  it('JPEG: reports the kind and flags only a dropped profile', () => {
    const both = cleaned(cleanJpeg(afterSoi(JPEG_RESTART, icc, icc, mpf)));
    expect(both.removed).toEqual(['Colour profile (ICC)', 'Multi-picture data (MPF)']);
    expect(both.colorProfileRemoved).toBe(true);
    expect(toHex(both.output)).toBe(toHex(JPEG_RESTART));
    const pictures = cleaned(cleanJpeg(afterSoi(JPEG_RESTART, mpf)));
    expect(pictures.removed).toEqual(['Multi-picture data (MPF)']);
    expect(pictures).not.toHaveProperty('colorProfileRemoved');
    expect(cleaned(cleanJpeg(afterSoi(JPEG_RESTART, segment(0xe2, text('FPXR\0'))))).removed).toEqual(['Other application data (APP2)']);
    expect(cleaned(cleanJpeg(JPEG_RESTART))).not.toHaveProperty('colorProfileRemoved');
  });
});

describe('PNG picture data', () => {
  const be32 = (n: number): Uint8Array => Uint8Array.of(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  const signature = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  const W = 9;
  const H = 5;
  function png(depth: number, color: number, channels: number, before: Uint8Array[] = []): { file: Uint8Array; raw: Uint8Array } {
    const raw = new Uint8Array(H * (1 + Math.ceil((W * channels * depth) / 8)));
    const stride = raw.length / H;
    for (let i = 0; i < raw.length; i++) raw[i] = i % stride === 0 ? 0 : (i * 37) & 0xff;
    const data = deflateSync(raw);
    const file = concat(signature, chunk('IHDR', concat(be32(W), be32(H), Uint8Array.of(depth, color, 0, 0, 0))), ...before,
      chunk('IDAT', data.subarray(0, 7)), chunk('IDAT', data.subarray(7)), chunk('IEND'));
    return { file, raw };
  }
  function parse(file: Uint8Array): Map<string, Uint8Array> {
    const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const parts = new Map<string, Uint8Array>();
    for (let pos = 8; pos < file.length;) {
      const length = dv.getUint32(pos);
      const type = new TextDecoder('latin1').decode(file.subarray(pos + 4, pos + 8));
      parts.set(type, concat(parts.get(type) ?? new Uint8Array(), file.subarray(pos + 8, pos + 8 + length)));
      pos += 12 + length;
    }
    return parts;
  }

  it('decodes to the same samples, header, palette and transparency for every colour type', () => {
    const palette = chunk('PLTE', Uint8Array.from({ length: 768 }, (_, i) => i & 0xff));
    const metadata = [chunk('iCCP', text('p\0\0xxxx')), chunk('tEXt', text('Author\0SECRET'))];
    for (const [depth, color, channels, extra] of [
      [1, 0, 1, []], [16, 0, 1, [chunk('tRNS', Uint8Array.of(1, 2))]], [8, 2, 3, [chunk('tRNS', Uint8Array.of(0, 1, 0, 2, 0, 3))]],
      [8, 3, 1, [palette, chunk('tRNS', Uint8Array.of(9, 8))]], [8, 4, 2, []], [16, 6, 4, []],
    ] as const) {
      const { file, raw } = png(depth, color, channels, [...metadata, ...extra]);
      const r = cleaned(cleanPng(file));
      const [a, b] = [parse(file), parse(r.output)];
      const label = `depth ${depth}, colour type ${color}`;
      expect(toHex(inflateSync(b.get('IDAT')!)), label).toBe(toHex(raw));
      for (const type of ['IHDR', 'PLTE', 'tRNS']) expect(b.get(type), label).toEqual(a.get(type));
      expect(contains(r.output, 'SECRET')).toBe(false);
      expect(r.removed).toContain('Colour profile (ICC)');
      expect(r.colorProfileRemoved).toBe(true);
    }
  });

  it('does not flag a colour profile that was not there', () => {
    expect(cleaned(cleanPng(png(8, 2, 3).file))).not.toHaveProperty('colorProfileRemoved');
  });

  it('flags every dropped chunk that can change the colours, under one label', () => {
    const gamma = (n: number): Uint8Array => chunk('gAMA', be32(n));
    const primaries = (...n: number[]): Uint8Array => chunk('cHRM', concat(...n.map(be32)));
    const srgbPrimaries = primaries(31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000);
    const p3Primaries = primaries(31270, 32900, 68000, 32000, 26500, 69000, 15000, 6000);
    const cicp = (...n: number[]): Uint8Array => chunk('cICP', Uint8Array.from(n));
    const srgb = chunk('sRGB', Uint8Array.of(0));
    for (const [label, chunks, flagged] of [
      ['Display P3', [cicp(12, 13, 0, 1)], true],
      ['HDR (PQ)', [cicp(9, 16, 0, 1)], true],
      ['cICP outranks the sRGB chunk that is kept', [srgb, cicp(12, 13, 0, 1)], true],
      ['wide-gamut primaries', [gamma(45455), p3Primaries], true],
      ['sRGB primaries still replace the sRGB curve by a plain gamma', [gamma(45455), srgbPrimaries], true],
      ['primaries alone, which not every viewer ignores', [p3Primaries], true],
      ['linear light', [gamma(100000)], true],
      ['cICP that says sRGB', [cicp(1, 13, 0, 1)], false],
      ['the gamma every viewer assumes anyway', [gamma(45455)], false],
      ['the same gamma, rounded down', [gamma(45454)], false],
      ['gamma and primaries that a kept sRGB chunk outranks', [gamma(100000), p3Primaries, srgb], false],
    ] as const) {
      const r = cleaned(cleanPng(png(8, 2, 3, [...chunks]).file));
      expect(r.removed, label).toEqual(['Colour space information']);
      expect(r.colorProfileRemoved, label).toBe(flagged ? true : undefined);
    }
  });
});

describe('WAV whose last chunk has an odd length and no pad byte', () => {
  // Python's wave module and other small writers leave the pad byte out; every decoder reads such files.
  const unpadded = (): Uint8Array => {
    const w = makeWav({ oddPad: 5 }).slice(0, -1);
    new DataView(w.buffer).setUint32(4, w.length - 8, true);
    return w;
  };

  it('keeps all samples and writes the missing pad byte', () => {
    const r = cleaned(cleanWav(unpadded()));
    expect(toHex(r.output)).toBe(toHex(makeWav({ oddPad: 5 })));
    expect(r.removed).toEqual([]);
    expect(selfCheckAudio('wav', r.output)).toBeNull();
  });

  it('accepts a pad byte the container size does not count', () => {
    const w = makeWav({ oddPad: 5 });
    new DataView(w.buffer).setUint32(4, w.length - 9, true);
    expect(toHex(cleaned(cleanWav(w)).output)).toBe(toHex(makeWav({ oddPad: 5 })));
  });

  it('still refuses a chunk that claims more bytes than the container has', () => {
    const w = unpadded();
    new DataView(w.buffer).setUint32(40, 6, true); // the data chunk claims one sample byte that is not there
    expect(cleanWav(w).kind).toBe('rejected');
  });

  it('still refuses a missing pad byte between chunks, where the rest can no longer be read reliably', () => {
    const base = makeWav();
    const odd = concat(text('LIST'), Uint8Array.of(3, 0, 0, 0), text('abc'));
    const w = concat(base.subarray(0, 36), odd, base.subarray(36));
    new DataView(w.buffer).setUint32(4, w.length - 8, true);
    expect(cleanWav(w).kind).toBe('rejected');
  });
});

describe('WAV whose header never got the length of its audio', () => {
  // A recorder that is interrupted, or writes to a pipe, leaves the size it started with. Players then read to the end
  // of the file, but here nothing says where the audio stops, so it must never be dropped as something else.
  const LENGTHLESS = 'The WAV header gives no length for the audio. The recording may be unfinished.';
  const withSizes = (samples: Uint8Array, riff: number | null, data: number): Uint8Array => {
    const w = makeWav({ samples });
    const dv = new DataView(w.buffer);
    if (riff !== null) dv.setUint32(4, riff, true);
    dv.setUint32(40, data, true);
    return w;
  };
  const sound = Uint8Array.from({ length: 64 }, (_, i) => i + 1);

  it('refuses a zero length instead of returning a copy without sound', async () => {
    for (const [label, input] of [
      ['container ends at the empty chunk', withSizes(sound, 36, 0)],
      ['container covers the file', withSizes(sound, null, 0)],
      ['silence, which also reads as empty chunks', withSizes(new Uint8Array(64), null, 0)],
      ['nothing recorded', withSizes(new Uint8Array(), null, 0)],
    ] as const) {
      expect(cleanWav(input), label).toEqual({ kind: 'rejected', reason: LENGTHLESS });
      expect(await stripMetadata(new Blob([input as BlobPart])), label).toEqual({ kind: 'rejected', reason: LENGTHLESS });
    }
  });

  it('refuses the largest length, the other placeholder', () => {
    expect(cleanWav(withSizes(sound, 0xffffffff, 0xffffffff)).kind).toBe('rejected');
    expect(cleanWav(withSizes(sound, null, 0xffffffff)).kind).toBe('rejected');
  });
});

describe('audio data', () => {
  it('WAV samples and MP3 frames are byte-identical after cleaning', () => {
    expect([...cleaned(cleanWav(makeWav({ extra: true }))).output.slice(-PCM.length)]).toEqual(PCM);
    const tagged = Uint8Array.from([...text('ID3'), 3, 0, 0, 0, 0, 0, 4, 1, 2, 3, 4, ...FRAME, ...FRAME]);
    expect([...cleaned(cleanMp3(tagged)).output]).toEqual([...FRAME, ...FRAME]);
  });
});
