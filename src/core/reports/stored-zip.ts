// Deterministic stored (uncompressed) ZIP writer for browser and CLI downloads. No dependency, no timestamps.
import { concatParts } from '../bytes';
import { crc32 } from '../crc32';

export interface ZipEntry {
  /** Flat, already sanitised file name. Path separators, `.`/`..` and duplicates are refused. */
  readonly name: string;
  readonly data: Uint8Array;
}

/** Kept well below the 65535-entry and 4 GiB limits that would need ZIP64. */
export const MAX_ZIP_ENTRIES = 1000;
export const MAX_ZIP_BYTES = 512 * 1024 * 1024;

const DOS_DATE_1980 = 0x0021;
const UTF8_NAMES = 0x0800;

/**
 * What two names must differ in. Windows and macOS extract case-insensitively, and UTF-8 encoding turns every unpaired
 * surrogate into the same replacement character, so names equal in either way would overwrite each other.
 */
const nameId = (name: string): string => new TextDecoder().decode(new TextEncoder().encode(name)).normalize('NFC').toLowerCase();

export function createStoredZip(entries: readonly ZipEntry[]): Uint8Array {
  if (entries.length === 0 || entries.length > MAX_ZIP_ENTRIES) throw new Error('A ZIP needs between 1 and 1000 files');
  if (entries.reduce((sum, e) => sum + e.data.length, 0) > MAX_ZIP_BYTES) throw new Error('The files are too large for one ZIP');
  const encoder = new TextEncoder();
  const seen = new Set<string>();
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    if (name === '' || name === '.' || name === '..' || /[\\/\0]/.test(name)) throw new Error('A ZIP entry name is not a plain file name');
    const id = nameId(name);
    if (seen.has(id)) throw new Error('ZIP entry names must be unique');
    seen.add(id);
    const encoded = encoder.encode(name);
    if (encoded.length > 0xffff) throw new Error('A ZIP entry name is too long');
    // Names stay byte-identical for ASCII; bit 11 marks other names as UTF-8 so extractors do not guess a code page.
    const flags = encoded.length === name.length ? 0 : UTF8_NAMES;
    const crc = crc32(data);
    const local = new Uint8Array(30 + encoded.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(6, flags, true);
    l.setUint16(12, DOS_DATE_1980, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, data.length, true);
    l.setUint32(22, data.length, true);
    l.setUint16(26, encoded.length, true);
    local.set(encoded, 30);
    const central = new Uint8Array(46 + encoded.length);
    const c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, flags, true);
    c.setUint16(14, DOS_DATE_1980, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, data.length, true);
    c.setUint16(28, encoded.length, true);
    c.setUint32(42, offset, true);
    central.set(encoded, 46);
    parts.push(local, data);
    directory.push(central);
    offset += local.length + data.length;
  }
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, entries.length, true);
  e.setUint16(10, entries.length, true);
  e.setUint32(12, directory.reduce((sum, d) => sum + d.length, 0), true);
  e.setUint32(16, offset, true);
  return concatParts([...parts, ...directory, end]);
}

/**
 * Make flat names unique for one archive, keeping the first occurrence unchanged and numbering later ones before the
 * suffix: `a.jpg.ots`, `a.jpg (2).ots`. Comparison ignores case for case-insensitive file systems.
 */
export function uniqueNames(names: readonly string[], suffix = ''): string[] {
  const id = nameId;
  const taken = new Set(names.map(id));
  const used = new Set<string>();
  return names.map((name) => {
    if (!used.has(id(name))) {
      used.add(id(name));
      return name;
    }
    const stem = suffix !== '' && name.toLowerCase().endsWith(suffix.toLowerCase()) ? name.slice(0, -suffix.length) : name;
    const tail = name.slice(stem.length);
    for (let n = 2; ; n++) {
      const next = `${stem} (${n})${tail}`;
      if (taken.has(id(next)) || used.has(id(next))) continue;
      used.add(id(next));
      return next;
    }
  });
}
