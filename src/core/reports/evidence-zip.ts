import { createEvidenceManifest } from './evidence-manifest';
import { createStoredZip } from './stored-zip';

const MAX_BYTES = 16 * 1024 * 1024;

/** Stored ZIP, no compression or external dependencies. Bounded to avoid excessive browser allocations. */
export async function createEvidenceZip(original: Uint8Array, receipt: Uint8Array): Promise<Uint8Array> {
  if (!receipt.length) throw new Error('The evidence receipt must not be empty');
  if (original.length + receipt.length > MAX_BYTES)
    throw new Error('Evidence bundle inputs must be at most 16 MiB combined');
  // Snapshot once, before any await: the caller may reuse its buffers while hashes are computed.
  // The manifest digests, stored ZIP entries and CRCs must describe the same exact bytes.
  const originalBytes = Uint8Array.from(original);
  const receiptBytes = Uint8Array.from(receipt);
  const manifest = await createEvidenceManifest(originalBytes, receiptBytes);
  return createStoredZip([
    { name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(manifest, null, 2) + '\n') },
    { name: 'original.bin', data: originalBytes },
    { name: 'receipt.ots', data: receiptBytes },
  ]);
}
