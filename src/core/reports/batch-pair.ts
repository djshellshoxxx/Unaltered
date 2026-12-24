/** Why a selection cannot be paired; `name` is the file or receipt concerned (shown locally only). */
export type PairProblem =
  | { kind: 'limit' | 'empty' }
  | { kind: 'duplicate' | 'missing' | 'unused' | 'shared'; name: string }
  | { kind: 'ambiguous'; name: string; receipts: string[] };

export interface EvidencePair { fileName: string; receiptName: string }

/** One pass: a whole folder of receipts can be selected, and this runs on the main thread. */
function repeated(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const again = new Set<string>();
  for (const name of names) (seen.has(name) ? again : seen).add(name);
  return [...again];
}

/**
 * Match by naming convention only, never by list position. A receipt named for the file comes first (exact, or the
 * name Stamp saved); without one, the name Upgrade saves is accepted. When both exist nothing is chosen: the names
 * alone do not show that the upgraded receipt belongs to the same stamp.
 */
export function planEvidencePairs(
  fileNames: readonly string[],
  receiptNames: readonly string[],
  downloadedName?: (fileName: string) => string,
  upgradedName?: (receiptName: string) => string,
): { pairs: EvidencePair[]; problems: PairProblem[] } {
  const fail = (problems: PairProblem[]): { pairs: EvidencePair[]; problems: PairProblem[] } => ({ pairs: [], problems });
  if (fileNames.length === 0 || fileNames.length > 50) return fail([{ kind: 'limit' }]);
  if (fileNames.some((name) => !name) || receiptNames.some((name) => !name)) return fail([{ kind: 'empty' }]);
  const duplicates = [...repeated(fileNames), ...repeated(receiptNames)];
  if (duplicates.length > 0) return fail(duplicates.map((name) => ({ kind: 'duplicate', name })));

  const receipts = new Set(receiptNames);
  const plain = fileNames.map((fileName) => [fileName + '.ots', downloadedName?.(fileName)].find((n): n is string => !!n && receipts.has(n)));
  const plainClaims = new Set(plain);
  const problems: PairProblem[] = [];
  const claimed = new Set<string>();
  const pairs: EvidencePair[] = [];
  fileNames.forEach((fileName, i) => {
    const upgraded = [...new Set([fileName + '.upgraded.ots', upgradedName?.(fileName + '.ots')])]
      .filter((n): n is string => !!n && receipts.has(n) && !plainClaims.has(n));
    const candidates = plain[i] ? [plain[i], ...upgraded] : upgraded;
    const [receiptName] = candidates;
    if (receiptName === undefined) problems.push({ kind: 'missing', name: fileName });
    else if (candidates.length > 1) {
      problems.push({ kind: 'ambiguous', name: fileName, receipts: candidates });
      for (const n of candidates) claimed.add(n);
    } else if (claimed.has(receiptName)) problems.push({ kind: 'shared', name: receiptName });
    else {
      claimed.add(receiptName);
      pairs.push({ fileName, receiptName });
    }
  });
  for (const name of receiptNames) if (!claimed.has(name)) problems.push({ kind: 'unused', name });
  return problems.length > 0 ? fail(problems) : { pairs, problems };
}

/** Strict form for callers that only need the pairs. */
export function pairEvidenceFiles(
  fileNames: readonly string[],
  receiptNames: readonly string[],
  downloadedName?: (fileName: string) => string,
): EvidencePair[] {
  const { pairs, problems } = planEvidencePairs(fileNames, receiptNames, downloadedName);
  const problem = problems.find((p) => p.kind === 'shared') ?? problems[0];
  if (!problem) return pairs;
  if (problem.kind === 'empty') throw new Error('Original filenames and receipt names must be non-empty');
  if (problem.kind === 'duplicate' || problem.kind === 'shared' || problem.kind === 'ambiguous')
    throw new Error('Duplicate filenames are ambiguous; rename files before batch verification');
  if (problem.kind === 'missing') throw new Error('Missing matching receipt: ' + problem.name + '.ots');
  throw new Error('Select between 1 and 50 files and exactly one .ots receipt per file');
}
