import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { concat } from '../../src/core/bytes';
import { EXIF_KINDS, inspectExif, type ExifKind } from '../../src/core/strip/exif';
import { cleanJpeg } from '../../src/core/strip/jpeg';
import { cleanPng } from '../../src/core/strip/png';
import { chunk, makePng } from '../helpers/images';
import { afterSoi, JPEG_RESTART, segment } from '../helpers/jpeg-fixtures';

type Tags = readonly (readonly [tag: number, value?: number])[];
const MAIN = 8;

/** A TIFF block with the main directory and optional linked ones. Values are placeholders: only the tags matter. */
function tiff(dirs: { main?: Tags; exif?: Tags; gps?: Tags; thumbnail?: Tags }, le = true): Uint8Array {
  const size = (tags: Tags): number => 2 + 12 * tags.length + 4;
  const main = [...(dirs.main ?? []), ...(dirs.exif ? [[0x8769, -1]] : []), ...(dirs.gps ? [[0x8825, -2]] : [])] as [number, number?][];
  const exifAt = MAIN + size(main);
  const gpsAt = exifAt + size(dirs.exif ?? []);
  const thumbAt = gpsAt + size(dirs.gps ?? []);
  const out = new Uint8Array(thumbAt + size(dirs.thumbnail ?? []));
  const dv = new DataView(out.buffer);
  out.set(le ? [0x49, 0x49] : [0x4d, 0x4d]);
  dv.setUint16(2, 42, le);
  dv.setUint32(4, MAIN, le);
  const write = (at: number, tags: Tags, next: number): void => {
    dv.setUint16(at, tags.length, le);
    tags.forEach(([tag, value = 1], i) => {
      const e = at + 2 + 12 * i;
      dv.setUint16(e, tag, le);
      dv.setUint16(e + 2, value < 0 ? 4 : 3, le);
      dv.setUint32(e + 4, 1, le);
      if (value < 0) dv.setUint32(e + 8, value === -1 ? exifAt : gpsAt, le);
      else dv.setUint16(e + 8, value, le);
    });
    dv.setUint32(at + 2 + 12 * tags.length, next, le);
  };
  write(MAIN, main, dirs.thumbnail ? thumbAt : 0);
  write(exifAt, dirs.exif ?? [], 0);
  write(gpsAt, dirs.gps ?? [], 0);
  write(thumbAt, dirs.thumbnail ?? [], 0);
  return out;
}

const jpegWith = (block: Uint8Array): Uint8Array => afterSoi(JPEG_RESTART, segment(0xe1, concat(new TextEncoder().encode('Exif\0\0'), block)));

describe('EXIF kinds', () => {
  const CASES: readonly (readonly [ExifKind, Parameters<typeof tiff>[0]])[] = [
    ['including GPS location', { gps: [[0], [1], [2], [3], [4]] }],
    ['including camera make or model', { main: [[0x010f]] }],
    ['including camera make or model', { main: [[0x0110]] }],
    ['including serial number', { exif: [[0xa431]] }],
    ['including serial number', { exif: [[0xa435]] }],
    ['including serial number', { main: [[0xc62f]] }],
    ['including date and time', { exif: [[0x9003]] }],
    ['including date and time', { exif: [[0x9004]] }],
    ['including date and time', { main: [[0x0132]] }],
    ['including software name', { main: [[0x0131]] }],
    ['including embedded thumbnail', { thumbnail: [[0x0201], [0x0202]] }],
    ['including embedded thumbnail', { thumbnail: [[0x0111]] }],
  ];

  it('is a small fixed list, and every kind is reachable in both byte orders', () => {
    expect(new Set(CASES.map(([kind]) => kind))).toEqual(new Set(EXIF_KINDS));
    for (const le of [true, false]) for (const [kind, dirs] of CASES) expect(inspectExif(tiff(dirs, le)).kinds, kind).toEqual([kind]);
  });

  it('reports all kinds in list order', () => {
    const all = tiff({ main: [[0x0131], [0x0132], [0x010f]], exif: [[0xa431]], gps: [[2]], thumbnail: [[0x0201]] });
    expect(inspectExif(all).kinds).toEqual([...EXIF_KINDS]);
  });

  it('does not call a GPS block that holds only its version a location, but keeps the warning for one it cannot read', () => {
    expect(inspectExif(tiff({ gps: [[0]] })).kinds).toEqual([]);
    expect(inspectExif(tiff({ gps: [] })).kinds).toEqual([]);
    expect(inspectExif(tiff({ main: [[0x8825, 0xfff0]] })).kinds).toEqual(['including GPS location']);
  });

  it('counts a rotation in the camera directory and one of several values, which Chromium applies too', () => {
    expect(inspectExif(tiff({ exif: [[0x0112, 6]] })).orientation).toBe(6);
    expect(inspectExif(tiff({ main: [[0x0112, 1]], exif: [[0x0112, 8]] })).orientation).toBe(8);
    for (const values of [[6, 1], [1, 6], [0, 6], [6, 9]]) expect(inspectExif(tiff({ main: values.map((v) => [0x0112, v] as const) })).orientation, String(values)).toBe(6);
    expect(inspectExif(tiff({ main: [[0x0112, 1]], thumbnail: [[0x0112, 6]] })).orientation).toBe(1);
  });

  it('follows every link to a camera or location directory, as Chromium does, but not without a bound', () => {
    const base = tiff({ main: [[0x8769, 0], [0x8769, 0], [0x8825, 0], [0x8825, 0]], exif: [[0x0112, 6], [0x9003]], gps: [[0], [2]] });
    const dv = new DataView(base.buffer);
    const link = (i: number): number => MAIN + 2 + 12 * i + 8;
    const [exifAt, gpsAt] = [dv.getUint32(link(4), true), dv.getUint32(link(5), true)];
    for (const [i, at] of [exifAt, 0xfff0, gpsAt, exifAt, 0xfff0, exifAt].entries()) dv.setUint32(link(i), at, true); // the good one is not the last
    expect(inspectExif(base)).toEqual({ orientation: 6, kinds: ['including GPS location', 'including date and time'] });

    // 65,000 links to directories of 65,000 entries each would take minutes.
    const many = new Uint8Array(2_000_000);
    many.set([0x49, 0x49, 42, 0, 8, 0, 0, 0, 0xe8, 0xfd]);
    const view = new DataView(many.buffer);
    for (let i = 0; i < 65_000; i++) { view.setUint16(10 + 12 * i, 0x8769, true); view.setUint32(18 + 12 * i, 800_000 + 2 * i, true); }
    for (let at = 800_000; at < 1_000_000; at += 2) view.setUint16(at, 65_000, true);
    const start = performance.now();
    inspectExif(many);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it('returns only orientations a viewer applies', () => {
    for (let value = 1; value <= 8; value++) expect(inspectExif(tiff({ main: [[0x0112, value]] })).orientation).toBe(value);
    for (const value of [0, 9, 0xffff]) expect(inspectExif(tiff({ main: [[0x0112, value]] }))).not.toHaveProperty('orientation');
  });
});

describe('inspection only reports', () => {
  const block = tiff({ main: [[0x0112, 6], [0x010f]], exif: [[0xa431], [0x9003]], gps: [[2]], thumbnail: [[0x0201]] });

  it('JPEG and PNG list the same kinds after the general label, and never a value', () => {
    const jpeg = cleanJpeg(jpegWith(block));
    const base = makePng();
    const png = cleanPng(concat(base.subarray(0, 33), chunk('eXIf', block), base.subarray(33)));
    const kinds = EXIF_KINDS.filter((kind) => kind !== 'including software name');
    expect(jpeg.kind === 'cleaned' && jpeg.removed).toEqual(['Camera data (EXIF)', ...kinds]);
    expect(png.kind === 'cleaned' && png.removed).toEqual(['Camera data (EXIF)', ...kinds]);
  });

  it('PNG: reports the orientation too, because browsers rotate by the eXIf chunk', () => {
    const base = makePng();
    const withBlock = (b: Uint8Array): Uint8Array => concat(base.subarray(0, 33), chunk('eXIf', b), base.subarray(33));
    expect(cleanPng(withBlock(block))).toMatchObject({ kind: 'cleaned', orientation: 6, output: base });
    expect(cleanPng(withBlock(tiff({ main: [[0x010f]] })))).not.toHaveProperty('orientation');
    expect(cleanPng(base)).not.toHaveProperty('orientation');
  });

  it('reports a rotation from any of several blocks: which one a viewer applies is not defined', () => {
    const base = makePng();
    const turned = tiff({ main: [[0x0112, 6]] });
    const upright = tiff({ main: [[0x0112, 1]] });
    const silent = tiff({ main: [[0x010f]] });
    for (const [first, second, expected] of [
      [turned, upright, 6], [upright, turned, 6], [turned, silent, 6], [silent, turned, 6], [turned, tiff({ main: [[0x0112, 3]] }), 6],
      [upright, silent, 1], [silent, upright, 1], [silent, silent, undefined],
    ] as const) {
      const jpeg = cleanJpeg(afterSoi(JPEG_RESTART, ...[first, second].map((b) => segment(0xe1, concat(new TextEncoder().encode('Exif\0\0'), b)))));
      const together = cleanPng(concat(base.subarray(0, 33), chunk('eXIf', first), chunk('eXIf', second), base.subarray(33)));
      const apart = cleanPng(concat(base.subarray(0, 33), chunk('eXIf', first), base.subarray(33, -12), chunk('eXIf', second), base.subarray(-12)));
      for (const r of [jpeg, together, apart]) expect(r.kind === 'cleaned' && r.orientation).toBe(expected);
    }
  });

  it('JPEG: recognises a block whose sixth header byte is not zero, as Chromium does', () => {
    const r = cleanJpeg(afterSoi(JPEG_RESTART, segment(0xe1, concat(Uint8Array.of(0x45, 0x78, 0x69, 0x66, 0, 0xff), tiff({ main: [[0x0112, 6]] })))));
    expect(r).toMatchObject({ kind: 'cleaned', orientation: 6, removed: ['Camera data (EXIF)'] });
  });

  it('property: no EXIF content throws, leaks into a label, or changes the cleaned picture', () => {
    const bytes = fc.oneof(
      fc.uint8Array({ maxLength: 200 }),
      // Mutations of a valid block reach the directory walk far more often than random bytes do.
      fc.tuple(fc.nat(block.length - 1), fc.uint8Array({ minLength: 1, maxLength: 8 }), fc.nat(block.length)).map(([at, patch, cut]) => {
        const b = block.slice();
        b.set(patch.subarray(0, b.length - at), at);
        return b.slice(0, cut);
      }),
    );
    fc.assert(fc.property(bytes, (b) => {
      const { kinds, orientation } = inspectExif(b);
      for (const kind of kinds) expect(EXIF_KINDS).toContain(kind);
      if (orientation !== undefined) expect(orientation >= 1 && orientation <= 8).toBe(true);
      const r = cleanJpeg(jpegWith(b));
      expect(r.kind === 'cleaned' && r.output).toEqual(JPEG_RESTART);
    }), { seed: 20261224, numRuns: 3000 });
  });
});
