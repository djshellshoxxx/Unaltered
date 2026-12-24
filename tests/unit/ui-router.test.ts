import { describe, expect, it } from 'vitest';
import { parseHash } from '../../src/ui/router';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

describe('router hostile input (FR-11)', () => {
  it('handles multi-megabyte fragments quickly and without a match', () => {
    const t0 = Date.now();
    expect(parseHash('#' + '&'.repeat(3_000_000))).toEqual({ view: 'stamp', h: null, badLink: false });
    // A damaged link opens Verify, which says so.
    expect(parseHash('#h=' + 'a'.repeat(3_000_000))).toEqual({ view: 'verify', h: null, badLink: true });
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it('rejects near-misses of a fingerprint', () => {
    for (const bad of [`h=${A}0`, `h=${A.slice(1)}`, `h=${A}%0a`, `h=${'g'.repeat(64)}`, `H=${A}`, `h =${A}`, `h=${A} `]) expect(parseHash(`#${bad}`).h, bad).toBeNull();
  });
  it('does not pick one of two conflicting fingerprints', () => {
    expect(parseHash(`#h=${A}&h=${B}`).h).toBeNull();
    expect(parseHash(`#h=${A}&h=${A.toUpperCase()}`).h).toBe(A);
  });
  it('flags a damaged or conflicting link and opens Verify unless another view is named', () => {
    for (const bad of ['#h=', `#h=${A.slice(2)}`, `#h=${A}.`, `#h=${A}&h=${B}`]) expect(parseHash(bad), bad).toEqual({ view: 'verify', h: null, badLink: true });
    expect(parseHash('#about&h=broken')).toEqual({ view: 'about', h: null, badLink: true });
    // One good fingerprint beside a damaged part is still a single valid result.
    expect(parseHash(`#h=${A}&h=broken`)).toEqual({ view: 'verify', h: A, badLink: false });
    expect(parseHash(`#H=${A}`)).toEqual({ view: 'stamp', h: null, badLink: false });
  });
  it('ignores prototype-ish tokens', () => {
    expect(parseHash('#__proto__&constructor').view).toBe('stamp');
  });
});
