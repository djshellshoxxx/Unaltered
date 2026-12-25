// Read-only description of the frames collected so far, for user guidance. It accepts nothing: every receipt still
// goes through recoverReceiptFrames (frames.ts) and the OTS parser before it can be exported.

export interface CertificateProgress {
  /** First eight hex digits of the proof identifier, as printed at the top of every certificate page. */
  id: string;
  total: number;
  /** Zero-based symbol indices present, ascending, and those still missing. */
  present: number[];
  missing: number[];
  /** Indices read with two different contents. */
  conflicting: number[];
  /** Positions in the input list that hold any copy of a conflicting index. */
  conflictSources: number[];
  /** Positions in the input list that hold at least one frame of this certificate. */
  sources: number[];
}

const hex = (bytes: Uint8Array): string => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

/** Printed page of a zero-based symbol index: two symbols on the cover, four on each continuation page. */
export const printedPage = (index: number): number => index < 2 ? 1 : 2 + Math.floor((index - 2) / 4);

/** "3–6, 9" for [2, 3, 4, 5, 8] (one-based for display). */
export function symbolRanges(indices: readonly number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < indices.length; i++) {
    let j = i;
    while (indices[j + 1] === indices[j]! + 1) j++;
    parts.push(j === i ? String(indices[i]! + 1) : `${indices[i]! + 1}–${indices[j]! + 1}`);
    i = j;
  }
  return parts.join(', ');
}

/** Group frames by the header fields that must agree within one certificate. Returns null if any is not a v1 frame. */
export function certificateProgress(inputs: readonly (readonly Uint8Array[])[]): CertificateProgress[] | null {
  const groups = new Map<string, { id: string; total: number; parts: Map<number, string>; conflicting: Set<number>; holders: Map<number, Set<number>>; sources: Set<number> }>();
  for (const [source, frames] of inputs.entries()) {
    for (const frame of frames) {
      if (frame.length <= 80 || frame.length > 2953 || String.fromCharCode(...frame.subarray(0, 8)) !== 'UOTSQR01') return null;
      const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
      const index = view.getUint32(28);
      const total = view.getUint32(32);
      if (!total || total > 4096 || index >= total) return null;
      const key = hex(frame.subarray(12, 28)) + hex(frame.subarray(32, 76));
      let group = groups.get(key);
      if (!group) groups.set(key, group = { id: hex(frame.subarray(12, 16)), total, parts: new Map(), conflicting: new Set(), holders: new Map(), sources: new Set() });
      const content = hex(frame);
      const previous = group.parts.get(index);
      if (previous !== undefined && previous !== content) group.conflicting.add(index);
      group.parts.set(index, content);
      let held = group.holders.get(index);
      if (!held) group.holders.set(index, held = new Set());
      held.add(source);
      group.sources.add(source);
    }
  }
  return Array.from(groups.values(), group => ({
    id: group.id,
    total: group.total,
    present: [...group.parts.keys()].sort((a, b) => a - b),
    missing: Array.from({ length: group.total }, (_, i) => i).filter(i => !group.parts.has(i)),
    conflicting: [...group.conflicting].sort((a, b) => a - b),
    conflictSources: [...new Set([...group.conflicting].flatMap(index => [...group.holders.get(index)!]))].sort((a, b) => a - b),
    sources: [...group.sources].sort((a, b) => a - b),
  }));
}
