import { describe, expect, it } from 'vitest';
import { symbolCandidates } from '../../src/core/archive/qr-decode';

/** A white page with one checkered (QR-like ink density) square of the given side. */
function page(side: number, width = 800, height = 1100): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    if ((Math.floor(x / 4) + Math.floor(y / 4)) % 2) data.fill(0, ((100 + y) * width + 100 + x) * 4, ((100 + y) * width + 100 + x) * 4 + 3);
  }
  return data;
}

describe('deskew retry candidates', () => {
  // A dense patch of text on the appendix page used to buy four extra decode passes (tens of seconds per page).
  it('ignores a patch far smaller than any printed or photographed symbol', () => {
    expect(symbolCandidates(page(60), 800, 1100, 'retry')).toEqual([]);
  });
  it('still retries a plausible symbol, and normal decoding still looks at small patches', () => {
    expect(symbolCandidates(page(120), 800, 1100, 'retry')).toHaveLength(1);
    expect(symbolCandidates(page(60), 800, 1100)).toHaveLength(1);
  });
});
