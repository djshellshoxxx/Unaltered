// Checks on what `npm run build` ships (SR-1, SR-3, SR-4, SPEC 13, docs/RELEASE.md). Each build runs on a private copy
// of the build inputs in a temporary folder, so the repository's dist/ is never read or written. Tests that need other
// inputs change only their own copy.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { makeTarGz, makeZip } from '../../scripts/lib/archive.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const { version } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
const prefix = `unaltered-${version}`;
const scratch = [];
const links = [];
after(() => {
  // Remove the links to the shared node_modules first, so cleanup can never reach into it.
  for (const link of links) unlinkSync(link);
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'unaltered-build-test-'));
  scratch.push(dir);
  return dir;
}

/** Builds a private copy of the sources. `edit(dir)` may change the copy first. */
function build(edit) {
  const dir = tempDir();
  for (const p of ['src', 'scripts', 'package.json', 'LICENSE', 'tsconfig.json']) cpSync(join(repo, p), join(dir, p), { recursive: true });
  symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'), 'junction');
  links.push(join(dir, 'node_modules'));
  edit?.(dir);
  const run = spawnSync(process.execPath, [join('scripts', 'build.mjs')], { cwd: dir, encoding: 'utf8' });
  return { status: run.status, output: `${run.stdout}${run.stderr}`, dist: join(dir, 'dist') };
}

/** Entries of a stored zip as scripts/lib/archive.mjs writes it: local headers in order, no compression. */
function unzip(buf) {
  const files = new Map();
  for (let at = 0; buf.readUInt32LE(at) === 0x04034b50;) {
    const size = buf.readUInt32LE(at + 18);
    const nameLength = buf.readUInt16LE(at + 26);
    const start = at + 30 + nameLength + buf.readUInt16LE(at + 28);
    files.set(buf.toString('ascii', at + 30, at + 30 + nameLength), buf.subarray(start, start + size));
    at = start + size;
  }
  return files;
}

function untar(gz) {
  const buf = gunzipSync(gz);
  const files = new Map();
  for (let at = 0; at + 512 <= buf.length && buf[at] !== 0;) {
    const name = buf.toString('ascii', at, at + 100).replace(/\0[\s\S]*$/, '');
    const size = parseInt(buf.toString('ascii', at + 124, at + 136), 8);
    files.set(name, buf.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

const text = (buf) => buf.toString('utf8').replace(/\r\n/g, '\n');
const sri = (buf) => `sha384-${createHash('sha384').update(buf).digest('base64')}`;
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const parseSums = (s) => new Map(s.trim().split('\n').map((line) => /^([0-9a-f]{64}) {2}(.+)$/.exec(line)).map((m) => [m[2], m[1]]));
const cspOf = (html) => Object.fromEntries(
  /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)[1].split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]),
);
const scriptTags = (html) => [...html.matchAll(/<script\b([^>]*)>/g)]
  .map((m) => Object.fromEntries([...m[1].matchAll(/([a-z-]+)(?:="([^"]*)")?/g)].map((a) => [a[1], a[2] ?? ''])));
const buildCode = (html) => /<span id="build-hash">([^<]*)<\/span>/.exec(html)[1];
/** README text as sentences: wrapped lines joined, split after a full stop that ends a sentence. */
const sentences = (s) => s.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=[A-Z0-9"])/);

const base = build();
assert.equal(base.status, 0, base.output);
const web = new Map(readdirSync(join(base.dist, 'web')).map((n) => [n, readFileSync(join(base.dist, 'web', n))]));
const singleHtml = readFileSync(join(base.dist, `${prefix}.html`), 'utf8');
const publishedSums = readFileSync(join(base.dist, 'SHA256SUMS'), 'utf8');
const packages = [
  { os: 'windows', archive: `${prefix}.zip`, open: unzip, helper: 'Verify-Checksums.ps1' },
  { os: 'linux', archive: `${prefix}-linux.tar.gz`, open: untar, helper: 'verify-checksums.sh' },
  { os: 'macos', archive: `${prefix}-macos.zip`, open: unzip, helper: 'verify-checksums.sh' },
].map((p) => {
  const all = p.open(readFileSync(join(base.dist, p.archive)));
  const files = new Map([...all].map(([name, data]) => [name.slice(prefix.length + 1), data]));
  return { ...p, files };
});

// ---- 1. the hashing worker is covered by SRI and by the page CSP --------------------------------------------------

/** Every script file the site serves must be loaded by a <script> whose SRI hash pins its exact bytes. */
function assertScriptsPinned(where, files) {
  const html = text(files.get('index.html'));
  const tags = scriptTags(html);
  for (const [name, data] of files) {
    if (!name.endsWith('.js')) continue;
    const tag = tags.find((t) => t.src === `./${name}`);
    assert.ok(tag, `${where}: ${name} is served but index.html loads it with no <script integrity> (SR-3)`);
    assert.equal(tag.integrity, sri(data), `${where}: ${name} SRI hash`);
  }
}

test('every script file in the multi-file site is pinned by SRI from index.html (SR-3)', () => {
  assertScriptsPinned('dist/web', web);
  for (const p of packages) assertScriptsPinned(p.archive, p.files);
});

test('workers may start only from blob: URLs, which inherit the page CSP and Trusted Types (SR-1)', () => {
  // A worker loaded from its own URL takes its policy from that response's HTTP headers, never from this <meta> CSP.
  for (const [where, html] of [['dist/web/index.html', text(web.get('index.html'))], [`${prefix}.html`, singleHtml]]) {
    assert.deepEqual(cspOf(html)['worker-src'], ['blob:'], `${where} worker-src`);
  }
});

// HTML preprocessing replaces CRLF and lone CR with LF before tokenization. CSP checks inline content after that
// preprocessing, so hashing the raw stylesheet would block the offline build from a Windows-line-ending checkout.
// https://html.spec.whatwg.org/multipage/parsing.html#preprocessing-the-input-stream
for (const [label, newline] of [['CRLF', '\r\n'], ['CR', '\r']]) {
  test(`${label} build inputs keep browser-valid CSP hashes and byte-identical distributions`, () => {
    const edited = build((dir) => {
      for (const path of ['src/styles.css', 'src/index.html', 'LICENSE', 'package.json']) {
        const target = join(dir, path);
        writeFileSync(target, readFileSync(target, 'utf8').replace(/\r\n?|\n/g, newline));
      }
    });
    assert.equal(edited.status, 0, edited.output);
    const parsed = readFileSync(join(edited.dist, `${prefix}.html`), 'utf8').replace(/\r\n?/g, '\n');
    const style = /<style>([\s\S]*?)<\/style>/.exec(parsed)?.[1];
    assert.notEqual(style, undefined, 'the offline page has an inline stylesheet');
    const hash = `'sha256-${createHash('sha256').update(style).digest('base64')}'`;
    assert.ok(cspOf(parsed)['style-src'].includes(hash), 'CSP must authorize the stylesheet the HTML parser exposes');
    const paths = [...readdirSync(base.dist).filter((p) => p !== 'web'), ...[...web.keys()].map((p) => `web/${p}`)];
    for (const path of paths) {
      assert.deepEqual(readFileSync(join(edited.dist, path)), readFileSync(join(base.dist, path)), `${path} differs from LF build`);
    }
  });
}

test('hosted Pages metadata has valid line boundaries and stays out of portable pages', () => {
  const url = 'https://djshellshoxxx.github.io/Unaltered/';
  assert.equal(text(web.get('robots.txt')), `User-agent: *\nAllow: /Unaltered/\nSitemap: ${url}sitemap.xml\n`);
  assert.equal(text(web.get('sitemap.xml')), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${url}</loc></url></urlset>\n`);
  const hosted = text(web.get('index.html')).split('</head>')[0];
  assert.ok(hosted.includes('<title>Free File Timestamp &amp; Bitcoin Proof Verification | Unaltered</title>'));
  assert.ok(hosted.includes('SHA-256 hashing runs locally without uploading your files.'));
  assert.match(text(web.get('index.html')), /<header itemscope itemtype="https:\/\/schema\.org\/SoftwareApplication">[\s\S]*?itemprop="name"[^>]*>Unaltered<\/a>/);
  assert.ok(hosted.includes(`<link rel="canonical" href="${url}">`));
  assert.ok(hosted.includes(`<meta property="og:url" content="${url}">`));
  assert.ok(!hosted.includes('\\n'));
  for (const html of [singleHtml, ...packages.map((p) => text(p.files.get('index.html')))]) {
    assert.doesNotMatch(html.split('</head>')[0], /rel="canonical"|property="og:url"/);
  }
});

test('web and portable artifacts contain only declared runtime and distribution files', () => {
  assert.deepEqual([...web.keys()].sort(), ['SHA256SUMS', 'favicon.png', 'index.html', 'main.js', 'robots.txt', 'sitemap.xml', 'styles.css', `${prefix}.html`]);
  assert.deepEqual(web.get(`${prefix}.html`), readFileSync(join(base.dist, `${prefix}.html`)));
  assert.equal(text(web.get('SHA256SUMS')), `${sha256(web.get(`${prefix}.html`))}  ${prefix}.html\n`);
  const hosted = 'https://djshellshoxxx.github.io/Unaltered/';
  assert.ok(text(web.get('index.html')).includes('rel="canonical" href="' + hosted + '"'));
  assert.equal(text(web.get('robots.txt')), 'User-agent: *\nAllow: /Unaltered/\nSitemap: ' + hosted + 'sitemap.xml\n');
  for (const pkg of packages) assert.ok(!text(pkg.files.get('index.html')).includes('rel="canonical"'));
  const common = ['favicon.png', 'index.html', 'main.js', 'styles.css', `${prefix}.html`, `unaltered-cli-${version}.mjs`, 'LICENSE', 'README.txt', 'SHA256SUMS'];
  for (const [i, launcher] of ['Open-Unaltered.cmd', 'open-unaltered.sh', 'Open-Unaltered.command'].entries()) {
    const p = packages[i];
    const wrapper = p.os === 'windows' ? 'unaltered.cmd' : 'unaltered';
    assert.deepEqual([...p.files.keys()].sort(), [...common, p.helper, launcher, wrapper].sort(), p.archive);
    assert.ok(parseSums(text(p.files.get('SHA256SUMS'))).has(wrapper), `${p.os}: ${wrapper} is listed in SHA256SUMS`);
  }
});

// ---- 2. package checksum helpers and the genuineness check ------------------------------------------------------

test('each package README checks genuineness on the downloaded archive against the published SHA256SUMS', () => {
  const published = parseSums(publishedSums);
  for (const p of packages) {
    assert.equal(published.get(p.archive), sha256(readFileSync(join(base.dist, p.archive))), `${p.archive} is in the published SHA256SUMS`);
    const genuine = sentences(text(p.files.get('README.txt'))).filter((s) => /genuine/i.test(s));
    assert.ok(genuine.length > 0, `${p.os}: README says how to check that the copy is genuine`);
    for (const s of genuine.filter((x) => !/\b(?:not|cannot)\b/.test(x))) {
      assert.doesNotMatch(s, /verify-checksums/i, `${p.os}: the in-folder helper cannot establish genuineness: "${s}"`);
    }
    assert.ok(genuine.some((s) => s.includes(p.archive) && s.includes('SHA256SUMS')),
      `${p.os}: README checks ${p.archive} against the published SHA256SUMS; got ${JSON.stringify(genuine)}`);
  }
});

test('each package README says its checksum helper only compares the folder with its own SHA256SUMS', () => {
  for (const p of packages) {
    const about = sentences(text(p.files.get('README.txt'))).filter((s) => s.includes(p.helper));
    assert.ok(about.some((s) => /\bonly\b/.test(s) && /SHA256SUMS inside/.test(s)), `${p.os}: ${JSON.stringify(about)}`);
  }
});

test('Verify-Checksums.ps1 describes what it does and says that a match is not proof of genuineness', () => {
  const ps1 = text(packages[0].files.get('Verify-Checksums.ps1'));
  const header = ps1.split('\n').filter((l) => l.startsWith('#')).join(' ');
  if (/prints the sha-256/i.test(header)) assert.match(ps1, /Write-Host[^\n]*\$actual/, 'header claims hash values are printed');
  assert.match(ps1, /Write-Host[^\n]*published[^\n]*\n/, 'the result points to the published SHA256SUMS');
  assert.ok(ps1.includes(`${prefix}.zip`), 'the result names the archive to check');
});

test('verify-checksums.sh on a changed copy with a regenerated SHA256SUMS does not report it as genuine', (t) => {
  if (process.platform === 'win32' || spawnSync('sha256sum', ['--version']).error) return t.skip('needs sh and sha256sum');
  const linux = packages[1];
  const dir = tempDir();
  for (const [name, data] of linux.files) writeFileSync(join(dir, name), data);
  chmodSync(join(dir, 'verify-checksums.sh'), 0o755);
  // Synthetic tampering, as a redistributor could do it: change a file, then regenerate the folder's own list.
  appendFileSync(join(dir, 'main.js'), '\n/* changed */\n');
  const names = [...linux.files.keys()].filter((n) => n !== 'SHA256SUMS').sort();
  writeFileSync(join(dir, 'SHA256SUMS'), names.map((n) => `${sha256(readFileSync(join(dir, n)))}  ${n}`).join('\n') + '\n');
  const run = spawnSync('sh', [join(dir, 'verify-checksums.sh')], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr); // Self-consistent: the helper cannot detect this, so it must say so.
  assert.match(run.stdout, /published/);
  assert.ok(run.stdout.includes(linux.archive), run.stdout);
});

for (const p of packages.filter((p) => p.os !== 'windows')) {
  test(`${p.os} checksum helper refuses malformed entries even when another entry matches`, (t) => {
    const command = p.os === 'linux' ? 'sha256sum' : 'shasum';
    const probe = spawnSync(command, ['--version'], { encoding: 'utf8' });
    if (process.platform === 'win32' || probe.status !== 0 || !probe.stdout?.trim()) return t.skip(`needs sh and ${command}`);
    const dir = tempDir();
    for (const [name, data] of p.files) writeFileSync(join(dir, name), data);
    const clean = spawnSync('sh', [join(dir, p.helper)], { encoding: 'utf8' });
    assert.equal(clean.status, 0, `${clean.stdout}${clean.stderr}`);
    assert.match(clean.stdout, /All files match/);
    const valid = `${sha256(p.files.get('main.js'))}  main.js\n`;
    for (const manifest of ['', 'not a checksum\n', `${valid}not a checksum\n`, null]) {
      if (manifest === null) unlinkSync(join(dir, 'SHA256SUMS'));
      else writeFileSync(join(dir, 'SHA256SUMS'), manifest);
      const run = spawnSync('sh', [join(dir, p.helper)], { encoding: 'utf8' });
      assert.notEqual(run.status, 0, `${p.os} accepted ${JSON.stringify(manifest)}: ${run.stdout}${run.stderr}`);
      assert.doesNotMatch(run.stdout, /All files match/);
    }
  });
}

test('Windows checksum helper refuses empty, malformed, duplicate and unsafe checksum lists', (t) => {
  if (spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).error) return t.skip('needs PowerShell; executed by Windows CI');
  const p = packages[0];
  const dir = tempDir();
  for (const [name, data] of p.files) writeFileSync(join(dir, name), data);
  const invoke = () => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', 'function Read-Host { }; & $env:UNALTERED_CHECKSUM_HELPER'], {
    encoding: 'utf8', env: { ...process.env, UNALTERED_CHECKSUM_HELPER: join(dir, p.helper) },
  });
  const clean = invoke();
  assert.equal(clean.status, 0, `${clean.stdout}${clean.stderr}`);
  assert.match(clean.stdout, /All files match/);
  const valid = `${sha256(p.files.get('main.js'))}  main.js\n`;
  for (const manifest of ['', 'not a checksum\n', `${valid}not a checksum\n`, valid + valid, `${sha256(Buffer.alloc(0))}  ../outside.txt\n`, null]) {
    if (manifest === null) unlinkSync(join(dir, 'SHA256SUMS'));
    else writeFileSync(join(dir, 'SHA256SUMS'), manifest);
    const run = invoke();
    assert.doesNotMatch(run.stdout, /All files match/, `accepted ${JSON.stringify(manifest)}`);
    assert.match(run.stdout, /problem\(s\)/, `${JSON.stringify(manifest)}: ${run.stdout}${run.stderr}`);
  }
});

// ---- 3. index.html is not offered for opening from disk ----------------------------------------------------------

test('package READMEs say the multi-file index.html needs a web server (SRI blocks it from disk)', () => {
  for (const p of packages) {
    for (const s of sentences(text(p.files.get('README.txt'))).filter((x) => x.includes('index.html'))) {
      assert.match(s, /web server/, `${p.os}: "${s}"`);
    }
  }
});

// ---- 4. the footer build code is published and covers the CSP ---------------------------------------------------

test('the footer build code is published with the release checksums', () => {
  const code = buildCode(text(web.get('index.html')));
  assert.match(code, /^[0-9a-f]{16}$/);
  assert.equal(buildCode(singleHtml), code);
  const notesPath = join(base.dist, 'RELEASE-NOTES.md');
  assert.ok(existsSync(notesPath), 'the build writes the release notes that carry the build code');
  const notes = readFileSync(notesPath, 'utf8');
  assert.match(notes, new RegExp(`Build code[^\\n]*\\b${code}\\b`));
  for (const line of publishedSums.trim().split('\n')) assert.ok(notes.includes(line), `notes list ${line}`);
  const release = readFileSync(join(repo, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.match(release, /dist\/RELEASE-NOTES\.md/, 'the release build uploads the notes');
  assert.match(release, /--notes-file\s+\S+/, 'the draft release uses the generated notes');
  assert.match(release, /linux\/RELEASE-NOTES\.md/, 'the draft notes come from the checked Linux build');
});

test('the build code changes when only the CSP changes', () => {
  const edited = build((dir) => {
    const path = join(dir, 'scripts', 'build.mjs');
    const before = readFileSync(path, 'utf8');
    const after = before.replace(`"img-src 'self' blob:"`, `"img-src 'self' blob: data:"`);
    assert.notEqual(after, before, 'test edit applies');
    writeFileSync(path, after);
  });
  assert.equal(edited.status, 0, edited.output);
  const html = readFileSync(join(edited.dist, 'web', 'index.html'), 'utf8');
  assert.notDeepEqual(cspOf(html), cspOf(text(web.get('index.html'))));
  assert.notEqual(buildCode(html), buildCode(text(web.get('index.html'))));
  assert.notEqual(buildCode(readFileSync(join(edited.dist, `${prefix}.html`), 'utf8')), buildCode(singleHtml));
});

// ---- 5. the SR-4 bundle gate covers every bundle and every string-to-code form ---------------------------------

for (const [label, file, line] of [
  ['Function() called without new in the hashing worker', 'src/core/hash/hasher.worker.ts', "(globalThis as Record<string, unknown>).probe = Function('return this')();"],
  ['an indirect eval in the hashing worker', 'src/core/hash/hasher.worker.ts', "(globalThis as Record<string, unknown>).probe = (0, eval)('6*7');"],
  ['an indirect eval in the QR scan worker', 'src/core/archive/qr-scan.worker.ts', "(globalThis as Record<string, unknown>).probe = (0, eval)('6*7');"],
  ['an indirect eval in the cleaning worker', 'src/core/strip/media.worker.ts', "(globalThis as Record<string, unknown>).probe = (0, eval)('6*7');"],
  ['an indirect eval in the page script', 'src/main.ts', "(globalThis as Record<string, unknown>).probe = (0, eval)('6*7');"],
  // The old gate skipped "string literals" by quote matching, lost track at a quote inside another literal, and missed
  // even this at the end of the page script.
  ['new Function in the page script', 'src/main.ts', "(globalThis as Record<string, unknown>).probe = new Function('return 1');"],
  ['Function() called without new in the CLI', 'src/cli/main.ts', "(globalThis as Record<string, unknown>).probe = Function('return this')();"],
]) {
  test(`the build refuses ${label} (SR-4)`, () => {
    const r = build((dir) => appendFileSync(join(dir, file), `\n${line}\n`));
    assert.notEqual(r.status, 0, `build succeeded: ${r.output}`);
    // The page script carries the worker sources, so only the named bundle shows that the worker itself was scanned.
    // QR scanning ships inside the cleaning worker's bundle (ADR-016).
    const bundle = { 'src/cli/main.ts': `unaltered-cli-${version}.mjs`, 'src/core/archive/qr-scan.worker.ts': 'src/core/strip/media.worker.ts' }[file] ?? file;
    assert.ok(r.output.includes(`eval found in bundle: ${bundle}`), r.output);
    assert.equal(existsSync(join(r.dist, 'SHA256SUMS')), false);
  });
}

// ---- 6. command-line wrappers ------------------------------------------------------------------------------------

const cliName = `unaltered-cli-${version}.mjs`;
const posix = process.platform !== 'win32';
/** A package unpacked into a folder whose name needs quoting everywhere. */
function unpack(p, name = "pkg with space & 100% $HOME 'q' !x") {
  const dir = join(tempDir(), name);
  mkdirSync(dir);
  for (const [file, data] of p.files) writeFileSync(join(dir, file), data);
  return dir;
}
const awkward = ['plain', 'two words', '"double"', "it's", '100%PATH%', 'bang!', 'a&b|c', '$HOME', '`id`', '*', '', '-n', '--', 'back\\slash'];
/** Replaces the CLI with a probe that prints its arguments and exits with a code of its own. */
const probe = (dir) => writeFileSync(join(dir, cliName), 'process.stdout.write(JSON.stringify(process.argv.slice(2)));process.exitCode=7;\n');

test('the Linux and macOS packages record the command-line wrapper as executable', () => {
  const tar = gunzipSync(readFileSync(join(base.dist, `${prefix}-linux.tar.gz`)));
  let linuxMode;
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const name = tar.toString('ascii', at, at + 100).replace(/\0[\s\S]*$/, '');
    if (name === `${prefix}/unaltered`) linuxMode = parseInt(tar.toString('ascii', at + 100, at + 107), 8);
    at += 512 + Math.ceil(parseInt(tar.toString('ascii', at + 124, at + 136), 8) / 512) * 512;
  }
  assert.equal(linuxMode, 0o755);
  const zip = readFileSync(join(base.dist, `${prefix}-macos.zip`));
  let macMode;
  for (let i = zip.indexOf('PK\x01\x02'); i >= 0; i = zip.indexOf('PK\x01\x02', i + 4)) {
    if (zip.toString('ascii', i + 46, i + 46 + zip.readUInt16LE(i + 28)) === `${prefix}/unaltered`) macMode = zip.readUInt32LE(i + 38) >>> 16;
  }
  assert.equal(macMode, 0o100755);
});

test('the sh wrapper passes every argument unchanged and returns the CLI exit code', { skip: !posix }, () => {
  const dir = unpack(packages[1]);
  probe(dir);
  for (const argv of [[join(dir, 'unaltered')], ['sh', join(dir, 'unaltered')]]) {
    if (argv.length === 1) chmodSync(argv[0], 0o755);
    const run = spawnSync(argv[0], [...argv.slice(1), ...awkward], { encoding: 'utf8' });
    assert.equal(run.status, 7, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), awkward);
  }
});

test('the sh wrapper finds its package through symlinks, a relative path and a hostile CDPATH', { skip: !posix }, () => {
  const root = tempDir();
  const dir = join(root, 'pkg dir');
  mkdirSync(dir);
  for (const [file, data] of packages[1].files) writeFileSync(join(dir, file), data);
  chmodSync(join(dir, 'unaltered'), 0o755);
  probe(dir);
  const bin = join(root, 'my bin');
  mkdirSync(bin);
  symlinkSync(join(dir, 'unaltered'), join(bin, 'absolute'));
  symlinkSync('absolute', join(bin, 'chain'));
  symlinkSync(join('..', 'pkg dir', 'unaltered'), join(bin, 'relative'));
  symlinkSync(dir, join(root, 'dirlink'));
  // A decoy of the same relative name, reachable only if CDPATH is honoured.
  const decoy = join(root, 'decoy', 'pkg dir');
  mkdirSync(decoy, { recursive: true });
  writeFileSync(join(decoy, cliName), 'process.exitCode=99;\n');
  for (const command of [join(bin, 'absolute'), join(bin, 'chain'), join(bin, 'relative'), join(root, 'dirlink', 'unaltered'), 'pkg dir/unaltered']) {
    const run = spawnSync('sh', [command, 'ok'], { cwd: root, encoding: 'utf8', env: { ...process.env, CDPATH: join(root, 'decoy') } });
    assert.equal(run.status, 7, `${command}: ${run.stderr}`);
  }
});

test('the sh wrapper says what is wrong when node is missing or too old', { skip: !posix }, () => {
  const dir = unpack(packages[1], 'pkg');
  probe(dir);
  const tools = tempDir();
  for (const tool of ['dirname', 'readlink']) {
    symlinkSync(spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim(), join(tools, tool));
  }
  const run = () => spawnSync('/bin/sh', [join(dir, 'unaltered'), 'hash', 'x'], { encoding: 'utf8', env: { PATH: tools } });
  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Node\.js 22 or newer is required, and no "node" was found/);
  writeFileSync(join(tools, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const old = run();
  assert.equal(old.status, 1);
  assert.match(old.stderr, /older or does not start/);
  assert.ok(!old.stderr.includes(dir), 'no paths in the message (SR-8)');
  assert.equal(old.stdout, '');
});

test('both wrappers require Node 22 or newer', () => {
  for (const [p, name] of [[packages[0], 'unaltered.cmd'], [packages[1], 'unaltered'], [packages[2], 'unaltered']]) {
    const check = /-e "([^"]+)"/.exec(text(p.files.get(name)))[1];
    for (const [node, code] of [['18.20.4', 1], ['21.9.0', 1], ['22.0.0', 0], ['100.0.0', 0]]) {
      let status;
      runInNewContext(check, { process: { versions: { node }, exit: (c) => { status = c; } } });
      assert.equal(status, code, `${name} with Node ${node}`);
    }
  }
});

test('unaltered.cmd has CRLF line ends and does not expand arguments twice or search the current folder', () => {
  const raw = packages[0].files.get('unaltered.cmd').toString('utf8');
  assert.doesNotMatch(raw, /(?<!\r)\n/);
  const lines = raw.trimEnd().split('\r\n');
  // The last line's exit code is the script's, also for && and ||. No parentheses may enclose %*: an argument can hold one.
  assert.equal(lines.at(-1), `if defined unaltered_stop ("%ComSpec%" /d /c exit 1) else node.exe "%~dp0${cliName}" %*`);
  assert.ok(!lines.some((l) => /^\s*exit\b/i.test(l)));
  assert.ok(lines.includes('setlocal DisableDelayedExpansion'));
  assert.ok(lines.includes('set "NoDefaultCurrentDirectoryInExePath=1"'));
  assert.ok(!lines.some((l) => /^\s*call\b/i.test(l)));
});

test('unaltered.cmd passes arguments and the exit code through cmd.exe', { skip: posix }, () => {
  const dir = unpack(packages[0], 'pkg with space & 100% (x) !y');
  probe(dir);
  const args = ['plain', 'two words', 'bang!', 'a&b|c', '100%', 'x(y)^z'];
  const line = `"${join(dir, 'unaltered.cmd')}" ${args.map((a) => `"${a}"`).join(' ')}`;
  const run = spawnSync('cmd.exe', ['/d', '/s', '/c', `"${line}"`], { encoding: 'utf8', windowsVerbatimArguments: true });
  assert.equal(run.status, 7, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), args);
});

// `&&` and `||` do not read %ERRORLEVEL% the way `cmd /c` reports it, so a failed verify must be checked through them
// too: it must never take the success branch. The batch file is run without `call`, as typed at a prompt.
test('unaltered.cmd takes the failure branch of && and || when it fails', { skip: posix }, () => {
  const dir = unpack(packages[0], 'pkg with space');
  probe(dir);
  const branch = (env) => {
    const line = `"${join(dir, 'unaltered.cmd')}" x && echo took-success || echo took-failure`;
    return spawnSync(process.env.ComSpec, ['/d', '/s', '/c', `"${line}"`], { encoding: 'utf8', env, windowsVerbatimArguments: true }).stdout;
  };
  assert.match(branch(process.env), /took-failure/, 'non-zero exit of the command line');
  const noNodeEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'));
  noNodeEnv.PATH = join(process.env.SystemRoot, 'System32');
  assert.match(branch(noNodeEnv), /took-failure/, 'no node on PATH');
  const stale = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', `""${join(dir, 'unaltered.cmd')}" x"`], { encoding: 'utf8', env: { ...process.env, unaltered_stop: '1' }, windowsVerbatimArguments: true });
  assert.equal(stale.status, 7, 'an inherited variable does not stop the command line');
});

test('the command-line wrapper runs the packaged CLI for real', { skip: !posix }, () => {
  const dir = unpack(packages[1]);
  const file = join(dir, "a file 'with' %odd% & !names.txt");
  writeFileSync(file, 'hello\n');
  const run = spawnSync('sh', [join(dir, 'unaltered'), 'hash', file], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(run.stdout.replace(/\s/g, '').includes(sha256(Buffer.from('hello\n'))), run.stdout);
  const missing = spawnSync('sh', [join(dir, 'unaltered'), 'hash', join(dir, 'absent')], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
});

test('the Linux checksum helper checks its own folder, whatever CDPATH says', (t) => {
  if (!posix || spawnSync('sha256sum', ['--version']).error) return t.skip('needs sh and sha256sum');
  const root = tempDir();
  for (const sub of ['pkg', join('decoy', 'pkg')]) {
    mkdirSync(join(root, sub), { recursive: true });
    for (const [file, data] of packages[1].files) writeFileSync(join(root, sub, file), data);
  }
  appendFileSync(join(root, 'pkg', 'main.js'), 'damaged');
  const run = spawnSync('sh', ['pkg/verify-checksums.sh'], { cwd: root, encoding: 'utf8', env: { ...process.env, CDPATH: join(root, 'decoy') } });
  assert.notEqual(run.status, 0, `${run.stdout}${run.stderr}`);
});

test('the archive writers refuse names that could leave the folder or collide', () => {
  const data = Buffer.from('x');
  for (const make of [makeZip, makeTarGz]) {
    assert.ok(make([{ name: 'a/b.txt', data }, { name: 'c.txt', data }]).length > 0);
    for (const name of ['', '/a', '../a', 'a/../b', 'a//b', './a', 'a/', 'a\\b', 'C:a', 'a\nb', 'a\0b', 'año', 'a b']) {
      assert.throws(() => make([{ name, data }]), /unsafe archive entry name/, JSON.stringify(name));
    }
    assert.throws(() => make([{ name: 'A.txt', data }, { name: 'a.txt', data }]), /duplicate archive entry name/);
  }
  assert.throws(() => makeZip(Array.from({ length: 0x10000 }, (_, i) => ({ name: `f${i}`, data }))), /too many archive entries/);
});
