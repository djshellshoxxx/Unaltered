// Read-only look inside an EXIF block (a TIFF structure), so the cleaning report can say which kinds of identifying data
// it held. Kinds only, never values. The whole block is removed whatever this finds: a hostile or damaged structure can
// at worst change the wording. Every read is bounds-checked and the number of directories visited is limited.

/** Report labels, in report order; they follow 'Camera data (EXIF)'. Translations and tests enumerate this list. */
export const EXIF_KINDS = [
  'including GPS location',
  'including camera make or model',
  'including serial number',
  'including date and time',
  'including software name',
  'including embedded thumbnail',
] as const;
export type ExifKind = (typeof EXIF_KINDS)[number];

export interface ExifInfo {
  /** EXIF orientation 1-8; absent when the file has none or a value viewers ignore. */
  orientation?: number;
  kinds: ExifKind[];
}

const EXIF = 0x8769;
const GPS = 0x8825;
/** A real file has one link of each kind. Chromium follows repeated ones too, so a few are, but not thousands. */
const MAX_LINKS = 16;

interface Directory {
  tags: Set<number>;
  /** The camera and location directories this one points to. */
  links: { tag: number; at: number }[];
  complete: boolean;
  next: number;
  orientation: number | undefined;
}

/**
 * The orientation to report once another block, directory or entry says `next`. A file should state it once, and which of
 * several a viewer applies is not defined, so a rotation counts wherever it is: a needless warning is better than a
 * missing one.
 */
export const mergeOrientation = (seen: number | undefined, next: number | undefined): number | undefined =>
  seen === undefined || seen === 1 ? next ?? seen : seen;

/** `tiff` starts at the byte order mark: after "Exif\0\0" in JPEG, at the first byte of a PNG eXIf chunk. */
export function inspectExif(tiff: Uint8Array): ExifInfo {
  const n = tiff.length;
  const le = tiff[0] === 0x49 && tiff[1] === 0x49;
  if (n < 8 || (!le && !(tiff[0] === 0x4d && tiff[1] === 0x4d))) return { kinds: [] };
  const dv = new DataView(tiff.buffer, tiff.byteOffset, n);
  if (dv.getUint16(2, le) !== 42) return { kinds: [] };

  const directory = (at: number): Directory => {
    const tags = new Set<number>();
    const links: Directory['links'] = [];
    let orientation: number | undefined;
    if (at + 2 > n) return { tags, links, complete: false, next: 0, orientation };
    const end = at + 2 + 12 * dv.getUint16(at, le);
    let entry = at + 2;
    for (; entry < end && entry + 12 <= n; entry += 12) {
      const tag = dv.getUint16(entry, le);
      tags.add(tag);
      if (tag === EXIF || tag === GPS) links.push({ tag, at: dv.getUint32(entry + 8, le) });
      const value = dv.getUint16(entry + 8, le);
      if (tag === 0x0112 && value >= 1 && value <= 8) orientation = mergeOrientation(orientation, value);
    }
    return { tags, links, complete: entry === end, next: entry === end && end + 4 <= n ? dv.getUint32(end, le) : 0, orientation };
  };
  const main = directory(dv.getUint32(4, le));
  const linked = (tag: number): Directory[] =>
    [...new Set(main.links.filter((link) => link.tag === tag).map((link) => link.at))].slice(0, MAX_LINKS).map(directory);
  const has = (dirs: readonly Directory[], ...tags: number[]): boolean => dirs.some((dir) => tags.some((tag) => dir.tags.has(tag)));

  const exif = linked(EXIF);
  const gps = linked(GPS);
  const thumbnail = main.next === 0 ? [] : [directory(main.next)];
  const found: Record<ExifKind, boolean> = {
    // Cameras without a fix often write a GPS block holding only its version (tag 0). One we cannot read counts as a location.
    'including GPS location': gps.some((dir) => !dir.complete || [...dir.tags].some((tag) => tag !== 0)),
    'including camera make or model': has([main], 0x010f, 0x0110),
    'including serial number': has(exif, 0xa431, 0xa435) || has([main], 0xc62f), // camera body, lens, DNG camera
    'including date and time': has(exif, 0x9003, 0x9004) || has([main], 0x0132),
    'including software name': has([main], 0x0131),
    'including embedded thumbnail': has(thumbnail, 0x0201, 0x0111), // JPEG or uncompressed preview
  };
  const kinds = EXIF_KINDS.filter((kind) => found[kind]);
  const orientation = exif.reduce((seen, dir) => mergeOrientation(seen, dir.orientation), main.orientation); // Chromium looks in all of them
  return orientation === undefined ? { kinds } : { orientation, kinds };
}
