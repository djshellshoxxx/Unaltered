import type { BatchResult } from './batch-verify';
import { createVerificationReportJson } from './verification';

export interface BatchItem { fileName: string; receiptName: string }

/** PENDING is counted apart: it is neither verified nor a failure. */
export function summarizeBatch(results: readonly BatchResult<unknown>[]): { verified: number; pending: number; notVerified: number } {
  const verified = results.filter((r) => r.status === 'VERIFIED').length;
  const pending = results.filter((r) => r.status === 'PENDING').length;
  return { verified, pending, notVerified: results.length - verified - pending };
}

/**
 * The UNALTERED-BATCH-VERIFICATION/1 document. `digestFor` returns the SHA-256 computed for a completed item.
 * `selected` is the number of files asked for: a stopped run that checked fewer is marked `incomplete`.
 */
export function createBatchReportJson(
  results: readonly BatchResult<BatchItem>[],
  digestFor: (fileName: string) => string | undefined,
  selected = results.length,
): string {
  return JSON.stringify({
    format: 'UNALTERED-BATCH-VERIFICATION/1',
    items: results.map((r) => {
      const names = { file: r.input.fileName, receipt: r.input.receiptName };
      return r.status === 'ERROR'
        ? { ...names, status: r.status, error: r.error }
        : { ...names, status: r.status, report: JSON.parse(createVerificationReportJson(digestFor(r.input.fileName) ?? '', r.report)) as unknown };
    }),
    summary: summarizeBatch(results),
    ...(results.length < selected ? { incomplete: { checked: results.length, selected } } : {}),
    warning: 'Each item is checked independently. This summary is not a cryptographic signature and does not replace the original files or .ots receipts.',
  }, null, 2) + '\n';
}
