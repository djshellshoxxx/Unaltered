// SHA-256 for whole files: @noble/hashes' own class and compression function, with the eight state words kept in an
// Int32Array. No cryptography is implemented here (OPSEC 4.5).
// Why: _SHA256 keeps the words in plain number fields. Small integers have 31 bits in 64-bit Chromium, so V8 stores
// 32-bit words as doubles there and runs all 64 rounds in floating point: about 55 instead of 140 MiB/s. Words read
// from an Int32Array are known to be integers. Speed in Node and JavaScriptCore is the same either way.
// The gain needs a page or worker where the library's own sha256 has not run: both share one compiled compression
// function, and the double fields slow it down for good. So do not call sha256 in the hash worker. The main-thread
// fallback shares the page with the receipt code and can drop to the old speed; the digest is the same.
// This relies on library internals (process, set, get, the names A to H): run tests/unit/hash-file-sha256.test.ts on
// every @noble/hashes update.
import { _SHA256 } from '@noble/hashes/sha2.js';

const compress = _SHA256.prototype['process'];

/** The state under the names the compression function reads (A to H) and writes (set). */
class State {
  readonly words = new Int32Array(8);
  get A(): number { return this.words[0]!; }
  get B(): number { return this.words[1]!; }
  get C(): number { return this.words[2]!; }
  get D(): number { return this.words[3]!; }
  get E(): number { return this.words[4]!; }
  get F(): number { return this.words[5]!; }
  get G(): number { return this.words[6]!; }
  get H(): number { return this.words[7]!; }
  set(A: number, B: number, C: number, D: number, E: number, F: number, G: number, H: number): void {
    const w = this.words;
    w[0] = A; w[1] = B; w[2] = C; w[3] = D; w[4] = E; w[5] = F; w[6] = G; w[7] = H;
  }
}

type Words = ReturnType<_SHA256['get']>;

/** The inherited number fields keep the public initial value and are not used after construction. */
export class FileSha256 extends _SHA256 {
  private readonly state = new State();

  constructor() { super(); this.state.set(...super.get()); }

  // The inherited digest, clone and destroy reach the state only through these.
  protected override get(): Words { return Array.from(this.state.words) as Words; }
  protected override set(...words: Words): void { this.state.set(...words); }
  protected override process(view: DataView, offset: number): void { compress.call(this.state as unknown as _SHA256, view, offset); }
}
