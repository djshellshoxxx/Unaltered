// TEMPORARY: same signature as parseSavedHeaderEvidence in core/reports/verification.ts, which is being added
// separately. Once that lands, offline-header.ts imports it from there and this file is deleted.
import { fromHex } from '../../core/bytes';
import { UnalteredError } from '../../core/errors';
import type { TrustedHeaderEvidence } from '../../core/ots/trusted-header';

/** The header carried by a saved verification report. It is evidence only as far as the report's source is trusted. */
export function parseSavedHeaderEvidence(text: string): TrustedHeaderEvidence {
  const bad = (): UnalteredError => new UnalteredError('SOURCE_INVALID', 'This is not a verification report with a block header.');
  let report: { format?: unknown; status?: unknown; bitcoin?: { height?: unknown; blockHash?: unknown; headerHex?: unknown } | null } | null;
  try { report = JSON.parse(text) as typeof report; } catch { throw bad(); }
  const b = report?.bitcoin;
  if (report?.format !== 'UNALTERED-VERIFICATION-REPORT/1' || report.status !== 'VERIFIED' || !b
    || typeof b.height !== 'number' || typeof b.blockHash !== 'string'
    || typeof b.headerHex !== 'string' || !/^[0-9a-fA-F]{160}$/.test(b.headerHex)) throw bad();
  return { height: b.height, hashHex: b.blockHash, raw: fromHex(b.headerHex.toLowerCase()) };
}
