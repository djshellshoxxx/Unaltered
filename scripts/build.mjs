// Deterministic build (NFR-7, SR-1, SR-3, FR-9). Produces in dist/:
//   web/                       multi-file site (external script/style with SRI; the hash worker is inside main.js)
//   unaltered-<v>.html         single self-contained offline file (inline script/style allowed by CSP hash)
//   unaltered-<v>.zip          Windows package: site + single file + .cmd launcher + PowerShell checksum helper (stored zip)
//   unaltered-<v>-linux.tar.gz Linux package: site + single file + xdg-open launcher + checksum script
//   unaltered-<v>-macos.zip    macOS package: site + single file + .command launcher + checksum script
//   SHA256SUMS                 checksums of the release artefacts
//   RELEASE-NOTES.md           draft release notes: the footer build code next to the SHA256SUMS lines (SPEC 13)
// No timestamps, absolute paths or environment data are embedded in any output.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTarGz, makeZip } from './lib/archive.mjs';
import { withoutKanjiText } from './lib/qr-decoder.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
// HTML preprocessing normalizes CRLF and lone CR before CSP hashes are checked. Canonicalize text inputs before
// hashing and packaging, including copies obtained without Git's eol=lf checkout rules (NFR-7 / SR-3).
const read = (p) => readFileSync(join(root, p), 'utf8').replace(/\r\n?/g, '\n');
const pkg = JSON.parse(read('package.json'));
const version = pkg.version;
const faviconBase64 = read('src/assets/favicon.png.b64').trim();
const faviconPng = Buffer.from(faviconBase64, 'base64');
if (faviconPng.toString('base64') !== faviconBase64 || faviconPng.length > 16_384 ||
    faviconPng.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('invalid local favicon');
// Loose HTML/JS/CLI downloads must retain both MIT notices, without relying on a neighbouring archive LICENSE.
// Use the installed, lockfile-pinned package's actual notice rather than reconstructing its permission text.
const noble = JSON.parse(read('node_modules/@noble/hashes/package.json'));
if (noble.version !== pkg.dependencies['@noble/hashes']) throw new Error('installed hash dependency differs from its exact manifest pin');
const qr = JSON.parse(read('node_modules/jsqr/package.json'));
if (qr.version !== pkg.dependencies.jsqr) throw new Error('installed QR decoder differs from its exact pin');
const notices = `Unaltered\n${read('LICENSE')}\n@noble/hashes ${noble.version}\n${read('node_modules/@noble/hashes/LICENSE')}\njsQR ${qr.version} (changed by Unaltered: the Shift JIS table for Kanji text is left out)\n${read('node_modules/jsqr/LICENSE')}\nProject Nayuki QR generator\n${read('src/vendor/qrcodegen-LICENSE.txt')}`;
if (notices.includes('*/')) throw new Error('a license notice cannot be embedded safely in a JavaScript comment');
const licenseBanner = `/*! Unaltered and dependency licenses\n\n${notices}\n*/`;

const sha = (data, algo, enc) => createHash(algo).update(data).digest(enc);
const hex256 = (d) => sha(d, 'sha256', 'hex');

// ---- allowlist (single source of truth for connect-src) -------------------------------------------------------
const allowlistSrc = read('src/core/net/allowlist.ts');
const hosts = [...allowlistSrc.matchAll(/host:\s*'([^']+)'/g)].map((m) => m[1]);
if (hosts.length < 3) throw new Error('could not read allowlist');
const connectSrc = hosts.map((h) => `https://${h}`).join(' ');

function csp({ scriptSrc, styleSrc, workerSrc }) {
  return [
    "default-src 'none'",
    `script-src ${scriptSrc}`,
    `style-src ${styleSrc}`,
    "img-src 'self' blob:",
    `connect-src ${connectSrc}`,
    `worker-src ${workerSrc}`,
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
    "require-trusted-types-for 'script'",
    'trusted-types unaltered-worker',
  ].join('; ');
}

// ---- bundles --------------------------------------------------------------------------------------------------
// Every bundle built here is recorded for the SR-4 gate, so a new worker cannot be left out of it.
const bundles = [];
let slimQrDecoders = 0;
const slimQrDecoder = {
  name: 'qr-decoder-without-kanji-text',
  setup: (b) => b.onLoad({ filter: /[\\/]jsqr[\\/]dist[\\/]jsQR\.js$/ }, ({ path }) => {
    slimQrDecoders++;
    return { contents: withoutKanjiText(readFileSync(path, 'utf8').replace(/\r\n?/g, '\n')) };
  }),
};
// Worker sources are inlined into main.js, so their notices ride on main.js's banner: a further copy costs between
// 0.2 and 6 KiB gzip, by how far it lands from another. The hash worker keeps its own, which the license contract
// (distributed-license.test.ts) reads.
const noticed = new Set(['src/main.ts', 'src/core/hash/hasher.worker.ts']);
async function bundle(entry, define) {
  const res = await build({
    absWorkingDir: root,
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'es2022',
    platform: 'browser',
    minify: true,
    legalComments: 'none',
    banner: noticed.has(entry) ? { js: licenseBanner } : {},
    charset: 'ascii',
    sourcemap: false,
    plugins: [slimQrDecoder],
    define,
    // Only orders the modules; no code uses an undeclared name that this one exports. gzip looks back 32 KiB: with the
    // cleaners first, the page's copy directly follows the worker's (the end of the source inlined in hasher.ts), which
    // saves about 8 KiB of the NFR-3 budget.
    inject: entry === 'src/main.ts' ? ['src/core/strip/index.ts'] : [],
    logLevel: 'error',
  });
  if (res.outputFiles.length !== 1) throw new Error('unexpected esbuild output');
  bundles.push([entry, res.outputFiles[0].text]);
  return res.outputFiles[0].text;
}

// Both pages start the hash worker from a blob: URL of this source, inlined in the page script. A blob: worker inherits
// the page's CSP and Trusted Types, and its code is pinned by main.js's SRI hash or the single file's CSP hash. A worker
// loaded from its own URL would take its CSP only from HTTP headers, which static hosts do not send, and
// `new Worker(url)` has no integrity check (SR-1, SR-3).
const workerJs = await bundle('src/core/hash/hasher.worker.ts', {});
// The second worker also cleans files (ADR-016). It is started through hasher.ts's makeQrWorker, hence the define's name.
const mediaWorkerJs = await bundle('src/core/strip/media.worker.ts', {});
if (slimQrDecoders !== 1) throw new Error('the QR decoder was not built the way its license notice says');
const mainSingle = await bundle('src/main.ts', { __WORKER_URL__: 'null', __WORKER_INLINE__: JSON.stringify(workerJs), __FAVICON_BASE64__: JSON.stringify(faviconBase64), __QR_WORKER_INLINE__: JSON.stringify(mediaWorkerJs) });
const mainMulti = mainSingle;
const cliJs = (
  await build({ absWorkingDir: root, entryPoints: ['src/cli/main.ts'], bundle: true, write: false, format: 'esm', target: 'node22', platform: 'node', define: { __CLI_VERSION__: JSON.stringify(version) }, minify: true, legalComments: 'none', charset: 'ascii', logLevel: 'error', banner: { js: `#!/usr/bin/env node\n${licenseBanner}` } })
).outputFiles[0].text;
const cliName = `unaltered-cli-${version}.mjs`;
bundles.push([cliName, cliJs]);
const css = read('src/styles.css') + read('src/core/archive/qr-print.css');
const template = read('src/index.html');
// Only the builder may insert script/style/link tags: their bytes are SRI- or CSP-hash-pinned below. Searching generated
// HTML for a src-like substring confuses attribute values with attributes, and HTML accepts `/` after a tag name.
// Fail closed even in template comments; documentation should describe these tags without spelling opening markup.
// https://html.spec.whatwg.org/multipage/parsing.html#tag-name-state (ASCII whitespace, slash and > delimit names).
if (/<(?:script|style|link)(?=[\t\n\f\r />])/i.test(template)) {
  throw new Error('script/style/link tags in the template must be generated by the build');
}

const b64 = (text) => sha(Buffer.from(text), 'sha256', 'base64');
const multiCsp = csp({ scriptSrc: "'self'", styleSrc: "'self'", workerSrc: 'blob:' });
const singleCsp = csp({ scriptSrc: `'sha256-${b64(mainSingle)}'`, styleSrc: `'sha256-${b64(css)}'`, workerSrc: 'blob:' });

// The footer build code covers everything the pages are made of except the code itself, including both CSPs: a build
// that changes only the policy must not show the same code.
const buildHash = hex256(Buffer.from(cliJs + '\0' + mainMulti + '\0' + workerJs + '\0' + css + '\0' + template + '\0' + multiCsp + '\0' + singleCsp)).slice(0, 16);

// One pass with a replacer function: string replacements would expand `$&`, `$'` and similar patterns inside the
// bundle or CSS, and sequential passes would fill a token that an earlier value happened to contain.
function fill(html, { cspValue, styles, script, favicon = '', offerDownloads = false }) {
  const values = { CSP: cspValue, STYLES: styles, SCRIPT: script, VERSION: version, BUILD: buildHash, FAVICON: favicon };
  const page = html.replace(/\{\{#DOWNLOADS\}\}([\s\S]*?)\{\{\/DOWNLOADS\}\}/g, (_, links) => offerDownloads ? links : '');
  return page.replace(/\{\{(CSP|STYLES|SCRIPT|VERSION|BUILD|FAVICON)\}\}/g, (_, key) => values[key]);
}

// Multi-file page: SRI on every script/stylesheet (SR-3).
const sri = (text) => `sha384-${sha(Buffer.from(text), 'sha384', 'base64')}`;
const siteUrl = 'https://djshellshoxxx.github.io/Unaltered/';
const seoHead = '<link rel="canonical" href="' + siteUrl + '">' +
  '<meta property="og:url" content="' + siteUrl + '">';
const multiHtml = fill(template, {
  offerDownloads: true,
  cspValue: multiCsp,
  favicon: '<link rel="icon" type="image/png" sizes="64x64" href="./favicon.png">',
  styles: `<link rel="stylesheet" href="./styles.css" integrity="${sri(css)}">`,
  script: `<script src="./main.js" defer integrity="${sri(mainMulti)}"></script>`,
});

// Single-file page: inline script/style, allowed by hash in the CSP; no 'unsafe-inline'.
for (const [name, text] of [['main', mainSingle], ['css', css]]) {
  if (/<\/script|<\/style|<!--/i.test(text)) throw new Error(`${name} contains a sequence that could break out of an inline block`);
}
const singleHtml = fill(template, {
  cspValue: singleCsp,
  styles: `<style>${css}</style>`,
  script: `<script>${mainSingle}</script>`,
});

// ---- gates (SR-3 / SR-4) --------------------------------------------------------------------------------------
if (/<script(?![^>]*\ssrc=)[^>]*>[\s\S]*?<\/script>/i.test(multiHtml.replace(/<!--[\s\S]*?-->/g, ''))) throw new Error('inline script in multi-file build');
if (/<style[\s>]/i.test(multiHtml) || /\sstyle\s*=/i.test(multiHtml)) throw new Error('inline style in multi-file build');
for (const html of [multiHtml, singleHtml]) {
  if (/\son[a-z]+\s*=/i.test(html.replace(/<script>[\s\S]*?<\/script>/g, ''))) throw new Error('inline event handler found');
  if (/unsafe-inline|unsafe-eval/.test(html.match(/Content-Security-Policy" content="([^"]*)"/)[1])) throw new Error("CSP contains 'unsafe-*'");
  if (/\{\{[A-Z]+\}\}/.test(html.replace(/<script>[\s\S]*?<\/script>/g, ''))) throw new Error('unfilled template token');
}
// The single-file CSP allows exactly these hashes, so the inlined bytes must be exactly the hashed bytes.
const inlined = (tag) => [...singleHtml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]);
if (JSON.stringify(inlined('script')) !== JSON.stringify([mainSingle])) throw new Error('single-file inline script differs from its CSP-hashed bundle');
if (JSON.stringify(inlined('style')) !== JSON.stringify([css])) throw new Error('single-file inline style differs from its CSP-hashed stylesheet');
// SR-4 for all shipped code, dependencies included (ESLint does not see node_modules). Any reference to eval (direct or
// indirect, e.g. `(0,eval)(...)`) and any use of the Function constructor, with or without `new`, fails the build. Every
// bundle is scanned whole: skipping "string literals" by quote matching loses track at quotes inside other literals
// (e.g. '"') and then skips real code. Text that merely mentions these words fails too; rephrase it. This is a text check
// on minified output; the CSP (no 'unsafe-eval') is the runtime control.
const codeGen = /\beval\b|\bFunction\b(?!\s*\.\s*prototype\b)/;
for (const [name, code] of bundles) {
  if (codeGen.test(code)) throw new Error(`eval found in bundle: ${name}`);
}

// ---- sizes (NFR-3) --------------------------------------------------------------------------------------------
const gz = gzipSync(Buffer.from(mainMulti + css), { level: 9 }).length;
if (gz > 150 * 1024) throw new Error(`bundle is ${gz} bytes gzip, above the 150 KiB budget`);

const crlf = (s) => Buffer.from(s.replace(/\r?\n/g, '\r\n'), 'utf8');
const prefix = `unaltered-${version}`;
const singleName = `${prefix}.html`;
// `<prefix>.zip` is the Windows package (name kept for compatibility); the others carry their OS in the name.
const archive = { windows: `${prefix}.zip`, linux: `${prefix}-linux.tar.gz`, macos: `${prefix}-macos.zip` };

const readme = `Unaltered ${version} (build ${buildHash})
=================================

Prove a file existed, unchanged, at a point in time. Your file never leaves your computer.

WINDOWS
  1. To check that your copy is genuine, check the zip you downloaded, not this folder: in PowerShell run
     Get-FileHash ${archive.windows} and compare the value with the line for ${archive.windows} in the SHA256SUMS
     published with the release (signature: SHA256SUMS.sig). Letter case does not matter.
  2. Double-click "Open-Unaltered.cmd". It opens ${singleName} in your default browser. No installation, no internet needed for fingerprinting.
  3. Browser stamping and explorer verification need internet access to calendars and two Bitcoin block explorers.
     Fingerprinting and cleaning pictures and audio work completely offline.
  "Verify-Checksums.ps1" (right-click > Run with PowerShell) only compares this folder with the SHA256SUMS inside the
  same zip: it finds damaged or incomplete copies, not deliberate changes.

LINUX / MACOS
  To check that your copy is genuine, compare the archive you downloaded with the SHA256SUMS published with the release
  (signature: SHA256SUMS.sig): run sha256sum ${archive.linux} on Linux or shasum -a 256 ${archive.macos} on macOS.
  Linux: run "sh open-unaltered.sh".
  macOS: open ${singleName} in a browser. "Open-Unaltered.command" only opens that file. To use it on macOS 15 or
  later, try to open it once, then choose System Settings > Privacy & Security > Open Anyway (shown for about an hour).
  On older macOS, right-click it > Open.
  "verify-checksums.sh" only compares this folder with the SHA256SUMS inside the same archive: it finds damaged or
  incomplete copies, not deliberate changes.

COMMAND LINE (needs Node.js 22 or newer)
  Windows: .\\unaltered.cmd <command>   Linux and macOS: ./unaltered <command>  (or: sh unaltered <command>)
    hash <file>...                 print SHA-256 fingerprints
    stamp <file>...                create .ots receipts
    upgrade <receipt.ots>...       complete pending receipts
    verify <file> [receipt.ots]    check a file against its receipt, using two Bitcoin block explorers
    clean <file> <out>             write a copy without picture or audio metadata
    --help, --version              all commands and options; version
  Stamping sends only blinded fingerprints to the listed calendars, never the file. A pending receipt is not proof.
  The package runs offline for hash, clean, inspect and verify-offline; stamp, upgrade and verify need the internet.

OFFLINE HEADER COMPARISON (all systems; on Windows write .\\unaltered.cmd instead of ./unaltered)
  ./unaltered verify-offline <file> <receipt.ots> <height> <block-hash> <header.hex>
  ./unaltered verify-offline <file> <receipt.ots> <report.json>   (a report you saved from a VERIFIED result)
  Add --json before the file name for machine-readable output.
  Supply a trusted height-to-hash mapping and an 80-byte Bitcoin header encoded as 160 hex characters in header.hex.
  Result MATCHED_TRUSTED_HEADER compares the receipt with your evidence without any network access.
  Chain membership and height remain trusted inputs; this command does not perform Bitcoin consensus verification.
  Pending receipts still require calendar upgrade data. The normal verify command retains explorer-quorum checks.

OTHER SYSTEMS
  Open ${singleName} in any current browser.

MULTI-FILE SITE
  The files index.html, main.js and styles.css are the multi-file site for a web server: browsers refuse to run it when
  index.html is opened from disk, because its integrity-checked script and style cannot be loaded from file://.

PRIVACY
  Stamping is visible to the servers you contact. For sensitive use, use Tor Browser.

Licence: MIT (see LICENSE).
`;
const launcher = `@echo off
rem Opens the offline single-file build in the default browser.
start "" "%~dp0${singleName}"
`;
const psVerify = `# Compares every file listed in this folder's SHA256SUMS with that list. Prints OK, MISMATCH or MISSING per file.
# This finds damaged or incomplete copies. It cannot show that the copy is genuine, because a changed copy can come with
# a matching SHA256SUMS: for that, compare the downloaded zip with the SHA256SUMS published with the release.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$bad = 0
$checked = 0
$seen = @{}
try { $sums = @(Get-Content -LiteralPath (Join-Path $here 'SHA256SUMS') -ErrorAction Stop) }
catch { Write-Host 'Could not read SHA256SUMS.'; $bad++; $sums = @() }
foreach ($line in $sums) {
  if ($line -match '^([0-9a-f]{64})\\s+\\*?(.+)$') {
    $expected = $Matches[1]; $name = $Matches[2]
    # Packages contain flat, uniquely named files; never let an edited list escape this folder or expand wildcards.
    if ($name -match '[\\\\/:]' -or $name -eq '.' -or $name -eq '..' -or $seen.ContainsKey($name)) {
      Write-Host 'INVALID checksum entry'; $bad++; continue
    }
    $seen[$name] = $true
    $checked++
    $path = Join-Path $here $name
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { Write-Host "MISSING  $name"; $bad++; continue }
    try { $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $path -ErrorAction Stop).Hash.ToLowerInvariant() }
    catch { Write-Host "MISSING  $name"; $bad++; continue }
    if ($actual -eq $expected) { Write-Host "OK       $name" } else { Write-Host "MISMATCH $name"; $bad++ }
  } else { Write-Host 'INVALID checksum entry'; $bad++ }
}
if ($checked -eq 0) { Write-Host 'No checksum entries were checked.'; $bad++ }
if ($bad -eq 0) {
  Write-Host "All files match this folder's SHA256SUMS."
  Write-Host 'This does not show that the copy is genuine: compare ${archive.windows} with the SHA256SUMS published with the release.'
} else { Write-Host "$bad problem(s). Do not use this copy." }
Read-Host 'Press Enter to close'
`;

// Command-line wrappers: `unaltered <command>` instead of a long node command. Both use the .mjs beside themselves.
const oldNode = 'unaltered: Node.js 22 or newer is required, and the "node" found on PATH is older or does not start.';
const noNode = 'unaltered: Node.js 22 or newer is required, and no "node" was found on PATH.';
const nodeCheck = "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)";
// NoDefaultCurrentDirectoryInExePath: cmd would otherwise run a node.exe lying in the folder the user happens to be in,
// such as a downloads folder. Delayed expansion stays off so that `!` in an argument or path survives. The CLI call is
// the last line, so its exit code is the script's (no `exit /b` after it: `&&` and `||` may not see that code unless
// the script was `call`ed), and it is not `call`ed, which would expand `%` a second time.
const cmdWrapper = `@echo off
rem Runs the Unaltered command line that sits next to this file. Needs Node.js 22 or newer.
setlocal DisableDelayedExpansion
set "NoDefaultCurrentDirectoryInExePath=1"
set "unaltered_stop="
node.exe -e "${nodeCheck}" >nul 2>nul
if errorlevel 9009 goto missing
if not "%errorlevel%"=="0" goto unusable
goto run
:missing
echo ${noNode.replaceAll('"', "'")} 1>&2
goto stop
:unusable
echo ${oldNode.replaceAll('"', "'")} 1>&2
:stop
set "unaltered_stop=1"
:run
rem Both ends share this last line: after an "exit /b 1" the prompt can still take the run for a success.
if defined unaltered_stop ("%ComSpec%" /d /c exit 1) else node.exe "%~dp0${cliName}" %*
`;
// Symlinks are followed by hand (`readlink -f` is not on every macOS), so a link in ~/.local/bin works.
const shWrapper = `#!/bin/sh
# Runs the Unaltered command line that sits next to this script. Needs Node.js 22 or newer.
self=$0
while [ -L "$self" ]; do
  link=$(readlink "$self") || break
  case $link in
    /*) self=$link ;;
    *) self=$(dirname -- "$self")/$link ;;
  esac
done
dir=$(CDPATH= cd -P -- "$(dirname -- "$self")" && pwd) || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo '${noNode}' >&2
  exit 1
fi
if ! node -e "${nodeCheck}" >/dev/null 2>&1; then
  echo '${oldNode}' >&2
  exit 1
fi
exec node "$dir/${cliName}" "$@"
`;

const lf = (s) => Buffer.from(s, 'utf8');
const shLauncher = (open) => `#!/bin/sh
# Opens the offline single-file build in the default browser.
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
${open}
`;
const linuxLauncher = shLauncher(`if command -v xdg-open >/dev/null 2>&1; then xdg-open "$dir/${singleName}"; else echo "Open $dir/${singleName} in a browser."; fi`);
const macLauncher = shLauncher(`open "$dir/${singleName}"`);
const shVerify = (sumCmd, name) => `#!/bin/sh
# Compares every file listed in this folder's SHA256SUMS with that list. Prints OK/FAILED per file.
# This finds damaged or incomplete copies. It cannot show that the copy is genuine, because a changed copy can come with
# a matching SHA256SUMS: for that, compare the downloaded archive with the SHA256SUMS published with the release.
# CDPATH is cleared: it could otherwise lead a relative path to a different folder, which would then be checked.
CDPATH= cd -- "$(dirname -- "$0")" || exit 1
# Validate the entire manifest independently: BSD/GNU checksum tools differ in
# how --strict handles empty manifests and malformed lines.
if ! awk '
  {
    hash = substr($0, 1, 64)
    separator = substr($0, 65, 2)
    filename = substr($0, 67)
    if (length($0) < 67 || hash ~ /[^0-9a-f]/ || separator != "  " ||
        filename == "" || filename == "." || filename == ".." ||
        index(filename, "/") || index(filename, sprintf("%c", 92)) ||
        seen[filename]++) invalid = 1
    count++
  }
  END { if (count == 0 || invalid) exit 1 }
' SHA256SUMS; then
  echo "Invalid or empty SHA256SUMS." >&2
  exit 1
fi
if ${sumCmd}; then
  echo "All files match this folder's SHA256SUMS."
  echo "This does not show that the copy is genuine: compare ${name} with the SHA256SUMS published with the release."
else
  echo "Problem(s) found. Do not use this copy." >&2
  exit 1
fi
`;

const common = [
  { name: 'favicon.png', data: faviconPng },
  { name: 'index.html', data: Buffer.from(multiHtml) },
  { name: 'main.js', data: Buffer.from(mainMulti) },
  { name: 'styles.css', data: Buffer.from(css) },
  { name: singleName, data: Buffer.from(singleHtml) },
  { name: 'LICENSE', data: Buffer.from(read('LICENSE')) },
  { name: cliName, data: Buffer.from(cliJs), mode: 0o755 },
];
const withSums = (extra) => {
  const files = [...common, ...extra];
  const sums = files
    .map((f) => `${hex256(f.data)}  ${f.name}`)
    .sort((a, b) => (a.slice(66) < b.slice(66) ? -1 : 1))
    .join('\n') + '\n';
  return [...files, { name: 'SHA256SUMS', data: Buffer.from(sums) }];
};
const prefixed = (files) => files.map((f) => ({ name: `${prefix}/${f.name}`, data: f.data, mode: f.mode }));

const windowsFiles = withSums([
  { name: 'README.txt', data: crlf(readme) },
  { name: 'Open-Unaltered.cmd', data: crlf(launcher) },
  { name: 'Verify-Checksums.ps1', data: crlf(psVerify) },
  { name: 'unaltered.cmd', data: crlf(cmdWrapper) },
]);
const linuxFiles = withSums([
  { name: 'README.txt', data: lf(readme) },
  { name: 'open-unaltered.sh', data: lf(linuxLauncher), mode: 0o755 },
  { name: 'unaltered', data: lf(shWrapper), mode: 0o755 },
  { name: 'verify-checksums.sh', data: lf(shVerify('sha256sum --strict -c SHA256SUMS', archive.linux)), mode: 0o755 },
]);
const macFiles = withSums([
  { name: 'README.txt', data: lf(readme) },
  { name: 'Open-Unaltered.command', data: lf(macLauncher), mode: 0o755 },
  { name: 'unaltered', data: lf(shWrapper), mode: 0o755 },
  { name: 'verify-checksums.sh', data: lf(shVerify('shasum -a 256 --strict -c SHA256SUMS', archive.macos)), mode: 0o755 },
]);

rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, 'web'), { recursive: true });
for (const f of common) {
  if (f.name === singleName || f.name === 'LICENSE' || f.name === cliName) continue;
  const content = f.name === 'index.html' ? multiHtml.replace('</head>', `  ${seoHead}\n</head>`) : f.data;
  writeFileSync(join(dist, 'web', f.name), content);
}
writeFileSync(join(dist, 'web', 'robots.txt'), 'User-agent: *\nAllow: /Unaltered/\nSitemap: ' + siteUrl + 'sitemap.xml\n');
writeFileSync(join(dist, 'web', 'sitemap.xml'), '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' + siteUrl + '</loc></url></urlset>\n');
writeFileSync(join(dist, singleName), singleHtml);
writeFileSync(join(dist, 'web', singleName), singleHtml);
writeFileSync(join(dist, 'web', 'SHA256SUMS'), `${hex256(Buffer.from(singleHtml))}  ${singleName}\n`);
writeFileSync(join(dist, cliName), cliJs);
const artefacts = [
  [archive.windows, makeZip(prefixed(windowsFiles))],
  [archive.linux, makeTarGz(prefixed(linuxFiles))],
  [archive.macos, makeZip(prefixed(macFiles))],
];
for (const [name, data] of artefacts) writeFileSync(join(dist, name), data);
const outer = [[singleName, Buffer.from(singleHtml)], [cliName, Buffer.from(cliJs)], ...artefacts].map(([n, d]) => `${hex256(d)}  ${n}`).sort().join('\n') + '\n';
writeFileSync(join(dist, 'SHA256SUMS'), outer);
// The app's footer and About page ask users to compare the build code with the published checksums; the release workflow
// uses this file as the draft release notes, so the code is published next to them (SPEC 13). Not an artefact itself.
const notes = `# Unaltered ${version}

Build code shown in the app footer: \`${buildHash}\`

Check every file you download against \`SHA256SUMS\` (signature: \`SHA256SUMS.sig\`) before use. A page can copy the build code, so the checksums, not the code, show that a copy is genuine.

\`\`\`
${outer}\`\`\`
`;
writeFileSync(join(dist, 'RELEASE-NOTES.md'), notes);

process.stdout.write(`built ${prefix} (build ${buildHash}); gzip ${(gz / 1024).toFixed(1)} KiB; single-file ${(singleHtml.length / 1024).toFixed(0)} KiB\n`);
