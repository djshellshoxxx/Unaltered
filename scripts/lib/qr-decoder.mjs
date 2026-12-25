// jsQR carries a Shift JIS table of about 83 KB (minified) that only turns Kanji segments into text. The app reads
// `binaryData` and never that text, so the browser build leaves the table out. Bytes, errors and location stay the same.
const TABLE = /\bexports\.shiftJISTable = \{[^{}]*\};/g;
const USE = 'text += String.fromCharCode(shiftJISTable_1.shiftJISTable[c]);';

/** Fails instead of guessing when the pinned file is not the one this was written for. */
export function withoutKanjiText(source) {
  const uses = source.split('shiftJISTable[').length - 1;
  if (source.match(TABLE)?.length !== 1 || uses !== 1 || !source.includes(USE)) throw new Error('jsQR has changed: review its Kanji table before building');
  return source.replace(TABLE, 'exports.shiftJISTable = {};');
}
