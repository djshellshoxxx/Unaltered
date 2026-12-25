import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { EXIF_KINDS } from '../../src/core/strip';
import { CORE_ES, CORE_ES_PATTERNS, coreKey, coreText, matchingEntries } from '../../src/ui/core-text';
import { setLang } from '../../src/ui/strings';

// Every fixed English message src/core can hand to the browser UI needs a Spanish entry. The sources are parsed, so a
// new core message fails this test until it is added to src/ui/core-text.ts (or listed below with a reason).
const EXEMPT: Record<string, string> = {
  'The supplied fingerprint matches the receipt and the receipt is anchored in Bitcoin.': 'JSON report only; the UI shows its own link text',
  'The supplied fingerprint matches the receipt. It is not anchored in Bitcoin yet.': 'JSON report only',
  'The supplied fingerprint differs from the fingerprint in the receipt.': 'JSON report only',
  '7 No file was checked.': 'JSON report only',
  'Verification failed': 'batch rows show their own translated label, never this text',
  'Invalid hashing stall timeout.': 'developer option; the UI never sets it',
  'Invalid file or hashing chunk size.': 'developer option; the UI never sets it',
  'The network resource limits are invalid.': 'fixed limits in code; a programming error only',
  'Cannot serialise an empty timestamp.': 'internal invariant: the UI serialises only parsed or calendar-answered trees',
  'A detached receipt requires a 32-byte SHA-256 fingerprint.': 'internal invariant: the UI always passes a SHA-256 digest',
  'Cannot combine receipts for different data.': 'internal invariant: branches are merged only at the same commitment',
  'Invalid hexadecimal text.': 'internal helper; UI input is pattern-checked before it gets there',
  'Invalid number.': 'internal serializer argument check',
  'The cross-check input is too large.': 'the hasher only cross-checks files within the limit',
  // What the JPEG and PNG self-checks found. Shown only after a cleaner bug, as a labelled code for a bug report.
  ...Object.fromEntries([
    'missing SOI', 'Adobe header size', 'bad marker alignment', 'data after EOI', 'forbidden marker 0x7', 'JFIF with thumbnail', 'JFIF thumbnail dimensions',
    'truncated scan', 'no EOI', 'missing signature', 'truncated', 'invalid chunk length', 'forbidden chunk 7', 'bad crc', 'data after IEND', 'no IEND',
  ].map((code) => [code, 'self-check diagnostic code, shown untranslated inside a translated message'])),
};
// 'Something went wrong.' is safeMessage()'s plain return value, which the scan does not collect; it has its own entry.

const HOLE = '7';
const CALLS = new Set(['UnalteredError', 'rej', 'uns', 'note', 'malformed', 'report', 'fail', 'refuse', 'push']);
const KEYS = new Set(['reason', 'detail', 'error']);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []);
}

function scan(path: string): string[] {
  const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const consts = new Map<string, ts.Expression>();
  const found: string[] = [];
  const walk = (node: ts.Node, visit: (n: ts.Node) => void): void => {
    visit(node);
    ts.forEachChild(node, (c) => walk(c, visit));
  };
  walk(file, (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) consts.set(n.name.text, n.initializer);
  });
  const literals = (e: ts.Expression, seen = new Set<string>()): void => {
    if (ts.isStringLiteralLike(e)) found.push(e.text);
    else if (ts.isTemplateExpression(e)) found.push(e.head.text + e.templateSpans.map((s) => HOLE + s.literal.text).join(''));
    else if (ts.isConditionalExpression(e)) [e.whenTrue, e.whenFalse].forEach((x) => literals(x, seen));
    else if (ts.isBinaryExpression(e)) [e.left, e.right].forEach((x) => literals(x, seen));
    else if (ts.isParenthesizedExpression(e)) literals(e.expression, seen);
    else if (ts.isElementAccessExpression(e) && ts.isIdentifier(e.expression)) literals(e.expression, seen);
    else if (ts.isObjectLiteralExpression(e)) e.properties.forEach((p) => ts.isPropertyAssignment(p) && literals(p.initializer, seen));
    else if (ts.isIdentifier(e) && !seen.has(e.text)) {
      const value = consts.get(e.text);
      if (value) literals(value, seen.add(e.text));
    }
  };
  walk(file, (n) => {
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const name = ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : n.expression.getText();
      // `fail` is only the receipt reader's method; `push` only the cleaners' removed[] list.
      if (!CALLS.has(name) || (name === 'fail' && !ts.isPropertyAccessExpression(n.expression))) return;
      if (name === 'push' && !/^removed\.push$/.test(n.expression.getText())) return;
      const args = [...(n.arguments ?? [])];
      (name === 'UnalteredError' || name === 'report' ? args.slice(1) : args).forEach((a) => literals(a));
    } else if (ts.isPropertyAssignment(n) && KEYS.has(n.name.getText())) literals(n.initializer);
    // Self-check results end up inside "Internal self-check failed: …".
    else if (ts.isReturnStatement(n) && n.expression && ts.isStringLiteral(n.expression) && /^[A-Z].* .*\.$/.test(n.expression.text)) found.push(n.expression.text);
  });
  // Self-check findings are bare fragments, so they are collected by function rather than by shape.
  walk(file, (n) => {
    if (!ts.isFunctionDeclaration(n) || !n.name?.text.startsWith('selfCheck')) return;
    walk(n, (r) => {
      if (ts.isReturnStatement(r) && r.expression) literals(r.expression);
    });
  });
  return found;
}

// The EXIF kinds are listed in a constant, which the call scan does not reach.
const messages = [...new Set([...EXIF_KINDS, ...sources('src/core').flatMap(scan)].filter((s) => s in EXEMPT || / |^[A-Z][a-z]+\.?$/.test(s)))];

describe('Spanish catalogue for core messages', () => {
  afterEach(() => setLang('en'));

  it('scans a meaningful number of messages from every form', () => {
    expect(messages.length).toBeGreaterThan(100);
    for (const sample of ['Cancelled.', 'Comment', 'Not yet confirmed.', 'Not a JPEG file.', 'ID3v1 tag', 'broadcast info (bext)', 'The receipt could not be read.',
      'The file differs from the receipt.', 'The receipt ends unexpectedly.', 'The server answered with status 7.']) {
      expect(messages).toContain(sample);
    }
  });

  it('has a Spanish entry for every message that can reach the UI', () => {
    const missing = messages.filter((m) => !(m in EXEMPT) && matchingEntries(m).length === 0).map((m) => `'${coreKey(m)}': '…', // ${m}`);
    expect(missing).toEqual([]);
  });

  it('ships no entry for a message that core no longer has', () => {
    const used = new Set([...messages.flatMap(matchingEntries), coreKey('Something went wrong.')]);
    expect([...Object.keys(CORE_ES), ...CORE_ES_PATTERNS.map(([en]) => en)].filter((k) => !used.has(k))).toEqual([]);
  });

  it('never lets one entry match another message', () => {
    expect(new Set(messages.map(coreKey)).size).toBe(messages.length);
    for (const m of messages) expect(matchingEntries(m).length, m).toBeLessThanOrEqual(1);
    for (const [en] of CORE_ES_PATTERNS) expect(matchingEntries(en.replace(/[#*]/g, '7')), en).toEqual([en]);
  });

  it('labels self-check codes as diagnostics and accepts an empty chunk name', () => {
    setLang('es');
    expect(coreText('Internal self-check failed: no IEND')).toBe('Falló la comprobación interna (código de diagnóstico: no IEND)');
    // A WAV chunk id of four spaces trims to nothing.
    expect(coreText('unknown chunk ()')).toBe('bloque desconocido ()');
  });

  it('keys every exact entry by the English text written beside it', () => {
    const lines = readFileSync('src/ui/core-text.ts', 'utf8').matchAll(/^ {2}'([0-9a-z]+)': '.*', \/\/ (.+)$/gm);
    const pairs = [...lines].map(([, key, en]) => [key!, en!] as const);
    expect(pairs).toHaveLength(Object.keys(CORE_ES).length);
    for (const [key, en] of pairs) expect(coreKey(en), en).toBe(key);
  });

  it('keeps placeholders in step between the languages', () => {
    for (const [en, es] of CORE_ES_PATTERNS) expect(es.match(/[#*]/g), en).toEqual(en.match(/[#*]/g));
    for (const es of Object.values(CORE_ES)) expect(es).not.toBe('');
  });

  it('leaves English and unknown text unchanged, and translates exact and variable messages', () => {
    setLang('en');
    expect(coreText('Not a JPEG file.')).toBe('Not a JPEG file.');
    setLang('es');
    expect(coreText('Not a JPEG file.')).toBe('No es un archivo JPEG.');
    expect(coreText('The server answered with status 503.')).toContain('503');
    expect(coreText('Only 1 of the 2 required calendar servers accepted the fingerprint.')).toMatch(/1 de los 2/);
    expect(coreText('Hidden data after the end of the image (12 bytes)')).toContain('(12 bytes)');
    expect(coreText('Internal self-check failed: Cleaned WAV is not stable.')).toContain('no es estable');
    for (const unknown of ['Something new from core.', 'The server answered with status abc.', 'x Not a JPEG file.', 'constructor']) {
      expect(coreText(unknown)).toBe(unknown);
    }
  });
});
