# Dependencies and Components

Goal: **as few as possible**, and only audited or independently verifiable ones.
"Audited" is not "certified": no JavaScript library we found has a formal certification (e.g., FIPS validation of the shipped JS). What exists is independent audit reports of varying age and scope. Verify scope before relying on it.

Historical research tables below were reviewed on 2026-10-09, with adoption records dated separately. The latest dependency snapshot is 2026-11-19. Dated snapshots supersede older planning statuses and advisory decisions without rewriting the historical research or claiming that all its external sources were rechecked.

## Supported lint-chain advisory repair — 2026-11-19

Dependency commit `b217110` updates exact development pins `eslint` from 10.14.0 to **10.15.0** and
`typescript-eslint` from 8.72.1 to **8.73.0**. Unlike the November 4 snapshot below, supported upstream ranges now
include the patched minimatch family. The generated lockfile resolves **minimatch 11.0.9**, satisfying all three
consumers: ESLint and config-array require `^11.0.5`; typescript-estree requires `^11.0.1`. No override was added.
Primary registry manifests and all changed package records are saved in
[dependency-upgrade-20261119.json](evidence/dependency-upgrade-20261119.json).

The change addresses [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249).
The immediately preceding [round-three report](evidence/npm-audit-20261119-round3.json) had nine moderate affected
package entries from that one advisory, all development-only. After the update, both the
[full audit](evidence/npm-audit-20261119-round4.json) and the
[runtime audit](evidence/npm-runtime-audit-20261119-round4.json) report **zero vulnerabilities**. This closes the
recorded advisory in this dependency tree according to the registry data checked; it does not establish that all
possible dependency defects are absent.

Lockfile review:

- Fourteen existing development package records change, and one development-only package is added:
  `@isaacs/nonrecursive-glob-match@1.1.0`, declared by minimatch. Its published manifest has no runtime dependencies,
  uses the existing BlueOak-1.0.0 license family, and includes built JavaScript exports. Its manifest, exports,
  integrity and source imports were reviewed; no independent source security audit is claimed.
- The existing compatible `ignore@7.0.14`, `brace-expansion@5.0.12` and `semver@7.8.5` records are retained, avoiding
  incidental patch updates proposed during lockfile resolution. Their versions satisfy the new parents' ranges.
- Production package records and all other direct pins are unchanged. TypeScript remains 6.0.3, Playwright remains
  1.64.1, and `@eslint/js` remains 10.0.1. typescript-eslint's declared peers accept ESLint 10 and TypeScript 6.0.3.
  Its new optional `@typescript/native` peer is not installed.
- Lockfile SHA-256: `543c31f82c9e84a67fac81a7fa9de18ae4371194330e7c0cd2af9d522d6745ef`.

On Linux with Node 24.22.3/npm 11.19.1, a fresh `npm ci --ignore-scripts --no-audit --no-fund` installed 141 packages,
and full ESLint passed. `npm audit signatures --fetch-timeout=30000 --fetch-retries=0` exited successfully, verifying
**141 installed package registry signatures and 59 attestations**. Provenance authentication is separate from a
source audit. Install scripts remain disabled.

Full TypeScript checking exposed five `TS2352` diagnostics in the newly added browser lifecycle test's required
`Window` probe assertions; the compiler version is unchanged. The fourth bug worker repaired them in `63ffc06`
and reported a passing full compiler check on that worker's tree. The integration coordinator owns final combined
source checks, full application tests, builds and native qualification. See the
[fourth code-audit handoff](handoff/CODE-AUDIT-20261119-ROUND4.md) for commands and scope.

## Integration snapshot — 2026-11-04 (minimatch advisory decision)

Lockfile unchanged: SHA-256 `836f4e61ef6339339bbbf6f07692a31dadd141cbe3755ef5610f7980dff262df` (same as 2026-10-30).
Node 22.23.4 / npm 10.9.9: `npm audit --omit=dev` reports 0. Full `npm audit` still reports the same 11 moderate dev-only
entries, all from `minimatch@10.2.6` ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), CWE-405,
fixed in `>=11.0.1`).

Upstream check, from npm registry metadata on 2026-11-04:

- `eslint@10.14.0` (latest) declares `minimatch ^10.2.6`.
- `@eslint/config-array@0.23.5` (latest) declares `^10.2.4`.
- `@typescript-eslint/typescript-estree@8.72.1` (latest) declares `^10.2.2`.

No upstream release of the lint chain accepts a fixed version yet. `minimatch@11.0.4` also adds a new transitive
package (`@isaacs/nonrecursive-glob-match`, BlueOak-1.0.0).

**Decision: accepted risk; no override applied.** An `overrides` entry forcing `minimatch@11` would violate the declared
semver ranges of three packages and add an unreviewed transitive dependency. The fix it would buy is small:

- The advisory needs attacker-controlled glob patterns.
- In this repository, glob patterns reach minimatch only from repository-controlled ESLint configuration and command lines.
- No product, CLI or build code path uses minimatch. Shipped artifacts contain none of the lint chain.

Revisit when ESLint or typescript-eslint publish a release whose declared range includes `>=11.0.1`. Then do a normal
exact-pin bump, a lockfile diff review, `npm ci --ignore-scripts` and `npm run check`.

`npm audit signatures` is still blocked in this executor ("Failed to download" fetching TUF metadata). No local
provenance claim is made; the native CI `build-test` job remains the signature evidence.

## Audit-preparation snapshot — 2026-10-30

Candidate based on main `da9b0a3626e702381f2ad1d1b1d4cd3128fde2dd`; the consolidation changes no dependency or lockfile pin.
Current lockfile SHA-256: `836f4e61ef6339339bbbf6f07692a31dadd141cbe3755ef5610f7980dff262df`.
Runtime remains `@noble/hashes@2.4.0`; current exact dev pins: `@axe-core/playwright@4.14.0`, `@eslint/js@10.0.1`, `@playwright/test@1.64.1`, `@types/node@26.6.5`, `esbuild@0.28.2`, `eslint@10.13.0`, `fast-check@4.10.2`, `typescript@6.0.3`, `typescript-eslint@8.72.0`, `vitest@5.0.5`.

Fresh Node22.22.0/npm10.9.4 `npm ci --ignore-scripts` passed (139 packages). `npm audit --omit=dev` reports zero vulnerabilities.
Full `npm audit` reports 11 moderate entries propagated from dev-only `minimatch@10.2.6`, advisory
[GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) (globparts amplification denial of service;
reported affected range below11.0.1). ESLint/typescript-eslint chains are affected; shipped runtime code is not.
This remains open: a maintainer/dependency reviewer should evaluate a compatible fixed transitive tree, review its diff,
then repeat the locked install, checks and provenance. No blanket `npm audit fix` or suggested destructive downgrade was applied.
The current lint globs are repository-controlled, which narrows exposure but does not close the advisory.

`npm audit signatures` is blocked here by HTTP403 obtaining TUF metadata from `tuf-repo-cdn.sigstore.dev`; no successful
local provenance check is claimed for this candidate. Native source run41171752457 verifies139 registry signatures and58 attestations. Five current official Action tag-to-full-SHA mappings were freshly
verified; this is pin identity evidence, not an audit of action behavior. See `CONSOLIDATION_20261030.md` for exact
candidate checks and native CI status. Older dated evidence below remains historical.

## Historical internal snapshot — 2026-10-24

Source: `1453865ca21a5c8a98b92805a36799de44d97919` (PR #6). `package.json` and `package-lock.json` are unchanged from the resume baseline `e4d80b67d145e940b0458bad93cc069412b39306`. Lockfile format: 3; SHA-256: `cd4546fa88716387db8fe8920777c9dc992f0c9efb343d311a3f0057028f287f`.

- Runtime: `@noble/hashes` **2.4.0**, exact manifest/lockfile agreement, no package runtime dependencies; production code imports the `sha2.js` subpath. No claim is made that this version is covered by the historical v1.0.0 independent audit or that the outstanding audited-version comparison has been completed.
- OpenTimestamps: the in-house codec is the implemented choice (ADR-003); the npm client/forks remain outside the dependency set. Python `opentimestamps==0.4.5` remains a dev/CI reference only.
- Dev-only direct pins: `@axe-core/playwright@4.13.0`, `@eslint/js@10.0.1`, `@playwright/test@1.64.0`, `@types/node@26.6.5`, `esbuild@0.28.2`, `eslint@10.12.0`, `fast-check@4.10.2`, `typescript@6.0.3`, `typescript-eslint@8.71.2`, `vitest@5.0.4`. Installs retain `npm ci --ignore-scripts`; no package or lockfile update was made by this review.
- Current CI evidence supplied by the integrating worker: [run 40105518156](https://github.com/djshellshoxxx/Unaltered/actions/runs/40105518156) passed package-signature verification (141 signatures, 59 attestations), Linux/Windows/macOS builds/tests and checksum identity, and 19 app tests in each of Chromium, Firefox and WebKit. Signature/provenance checks authenticate the package evidence checked; they do not prove benign behavior or an independent security audit. The native 2 GiB browser-memory job was still pending when this record was written.

This refresh inspects local manifests, lockfile, imports and controls; it performs no new upstream research, vulnerability advisory scan, independent audit or complete source comparison of dependencies. Historical unverified research items remain unverified unless a later dated record explicitly resolves them. See [review scope and remaining controls](REVIEW_REFRESH_20261024.md).


## 1. Runtime dependencies

| Component | Role | Status | Evidence (verified from README / reports) | Caveats |
|---|---|---|---|---|
| **`@noble/hashes`** (sha2 only) | Streaming SHA-256 for large files | **Approved (candidate pin at M1)** | README: 0 dependencies; independently audited by Cure53 at v1.0.0, Jan 2022; audit scope "everything besides blake3, sha3-addons, sha1 and argon2", so SHA-256 is covered; signed commits; releases via token-less CI and Trusted Publishing; `sha256.create().update(a).update(b).digest()` supports partial updates | Audit is of v1.0.0; later versions are covered only by the project's own review and "AI-assisted self-audits" since Apr 2026 (README wording), which are **not** independent audits. Pin an exact version, diff against audited v1.0.0 behaviour, import only `sha2` subpath to keep bundle minimal. `hash/file-sha256.ts` relies on internals of its `_SHA256` class: run `tests/unit/hash-file-sha256.test.ts` on every update |
| **WebCrypto `crypto.subtle.digest`** | Cross-check SHA-256 (files ≤ 64 MiB); `crypto.getRandomValues` for nonce | **Approved** (browser built-in) | Native to every supported browser | `digest` is one-shot (not streaming), hence noble for big files |

## 2. OpenTimestamps components (decision pending, ADR-003)

| Component | Use | Status | Findings |
|---|---|---|---|
| **Official `opentimestamps` JS package** (`opentimestamps/javascript-opentimestamps`) | Possible codec/stamp/verify | **Do not adopt without M0 evaluation** | README says it is based on the Python implementation; CI tested against **Node 6.0, 6.1, 7**; build via `npm install --dev` and gulp (dated tooling); verification may use block explorers, and the README says that is "not as secure as asking a local node". I found **no published security audit**. Search results show it last pushed 2023-03 with open issues. Treat as a **reference**, not a trusted dependency |
| **`python-opentimestamps` + `opentimestamps-client`** | Reference implementation; dev-only differential testing and L2 verification instructions | **Approved for dev/CI only** | Established reference; README separates "consensus-critical `opentimestamps.core.*`" from other modules. No spec file or test vectors found in the repo listing, so the protocol must be learned from the code. No audit found |
| **In-house minimal codec** | Parse/serialise `.ots`; stamp/upgrade/verify against calendars | **Likely choice** if (a) is not viable | ~500-800 lines estimated; must be differential- and fuzz-tested against the reference client. Fewer dependencies and smaller attack surface, but we then own parser bugs |
| Third-party npm forks (`@alexalves87/opentimestamps`, `@otskit/*`, etc.) | n/a | **Not approved** | Self-reported claims ("zero-dependency", "fail-closed"), no independent audit found; small maintainer base |

Unverified item: the IETF draft `draft-fassbender-scitt-time-anchor` states a Bitcoin attestation tag value (`0x0588960d73d71901`). **Do not copy constants from secondary sources.** Obtain them from the reference implementation in M0-1 and cite the file/line in the code.

## 3. Image metadata stripping

| Option | Verdict |
|---|---|
| **Own allowlist rewriters** (`strip/jpeg.ts`, `strip/png.ts`) | **Chosen.** Small, auditable, fuzzable. Allowlist semantics are easier to reason about than any library's blocklist |
| EXIF libraries (`exifr`, `piexifjs`, etc.) | Mostly **readers/editors** that remove known tags; blocklist approach can miss fields (the CJR guidance warns standard tools "may not hit all the relevant exif fields"). Not approved |
| Canvas re-encode | Strips metadata by re-rendering pixels but is **lossy** for JPEG and changes the bytes; possible later fallback for high-stakes users (Q4) |
| Server-side tools (ExifTool etc.) | Rejected: needs a backend, violates NFR-1 |

## 4. Dev and build tooling (not shipped)

Pin exact versions at M0-1 via `npm install --save-exact --save-dev <pkg>`; review each in the lockfile diff. Choices:

| Tool | Why | Notes |
|---|---|---|
| TypeScript | Type safety, strict config provided | |
| esbuild | Fast, deterministic bundling for reproducible builds | Single Go binary; installed via npm optional platform packages: confirm integrity hashes in lockfile |
| Vitest | Unit tests | |
| fast-check | Property tests and mutation fuzzing | |
| Playwright | E2E in real Chromium/Firefox; CSP violation capture; axe-core scan | Uses the preinstalled browsers in managed environments; never auto-downloads in CI without pinning |
| ESLint (+ `eslint-plugin-security`, `no-unsanitized`) | Enforce SR-4 | |
| gitleaks | Secret scan (CI, binary action) | Pin by SHA |

## 5. Hosting and delivery components

| Component | Role | Notes |
|---|---|---|
| GitHub Pages / any static host | Primary delivery | Replaceable; documented in OPSEC |
| IPFS pinning | Censorship-resistant mirror | Pin per release; list CID |
| OpenTimestamps calendars | Stamp + upgrade | Third-party infrastructure; ≥2 required |
| Block explorers (`mempool.space`, `blockstream.info`) | L1 verification | API shape from Esplora docs; **live CORS unverified** (M0-3, see `docs/NETWORK.md`) |

## 6. Explicitly rejected

- Any CDN-hosted script, font, or analytics.
- Web frameworks (React/Vue/etc.): large transitive trees, build complexity, and larger attack surface for a three-screen app. Vanilla TypeScript + small view helpers.
- `bitcoinjs-lib`/`bitcore` and other large Bitcoin libraries: we only need to compare a 32-byte Merkle root with a block header value; do not take on a wallet library.
- Anything that needs install scripts.

## 7. Dependency review record (fill in at each change)

| Date | Package | Version | Reviewer | Diff reviewed against | Notes |
|---|---|---|---|---|---|
| 2026-10-14 | @noble/hashes | 2.4.0 | build session | package README / npm metadata (`npm audit signatures` runs in CI) | Only `sha2.js` is imported. Zero runtime dependencies. Not yet compared against a previously reviewed version: first adoption |
| 2026-10-14 | typescript, esbuild, vitest, fast-check, eslint, @eslint/js, typescript-eslint, @types/node, @playwright/test, @axe-core/playwright | exact versions in package.json | build session | lockfile diff on first install | Dev only, not shipped. `npm ci --ignore-scripts` verified: esbuild works via its platform package without a postinstall |
| 2026-10-14 | opentimestamps (PyPI, python) | 0.4.5 | build session | sdist read for protocol constants | Dev/CI only: fixture generation and differential tests |
| 2026-10-22 | Gitleaks | 8.30.1 | development validation | official GitHub release asset digest checked before extraction | Dev/CI only. Linux artifact SHA-256 `551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb`; local full-history scan passed. No PR comments or third-party reporting configured |
| 2026-10-24 | Current direct dependencies and lockfile | exact versions in current snapshot above | internal resume review | local manifest/lockfile agreement; no diff from resume baseline | REL-1 record refresh only. No dependencies changed; current CI signature/provenance results recorded above. No new upstream audit/advisory research or independently audited-version diff claimed |
| 2026-11-04 | minimatch (transitive, dev-only via eslint/typescript-eslint) | 10.2.6 | integration session | npm registry metadata of eslint 10.14.0, @eslint/config-array 0.23.5, typescript-estree 8.72.1, minimatch 11.0.4 | GHSA-g3hv-75wg-m249 accepted as dev-only risk (repository-controlled patterns); no override, lockfile unchanged. See 2026-11-04 snapshot |
| 2026-11-04 | minimatch re-verification (worker-deps, no change) | 10.2.6 (locked); latest 10.x 10.2.6; 11.0.4 latest 11.x | deps worker | `npm view` of eslint 10.14.0 (`minimatch ^10.2.6`), @eslint/config-array 0.23.5 (`^10.2.4`), @typescript-eslint/typescript-estree 8.72.1 (`^10.2.2`), typescript-eslint 8.72.1 (latest); `npm audit --json` before: 11 moderate, 0 high/critical, all dev-only (GHSA-g3hv-75wg-m249, `minimatch <11.0.1`); `npm audit --omit=dev`: 0 | Still open. No exact-pin upgrade of a devDependency resolves the entries: every latest lint-chain release keeps `^10.x` ranges. Lockfile SHA-256 unchanged (`836f4e61…262df`). No override, no new dependency. `npm run check` passed (opsec, typecheck, lint, 288 passed / 2 skipped vitest) |
| 2026-11-04 | opentimestamps, python-bitcoinlib, pycryptodomex (PyPI, python) | 0.4.5, 0.12.2, 3.23.0: version and wheel SHA-256 pins in `tests/differential/requirements.txt` | integration session | PyPI JSON metadata: declared dependencies, upload dates, published SHA-256 of each listed wheel. `pip --require-hashes` re-hashed the Linux x86_64 wheels on install (Python 3.12 and 3.13); the other platforms' hashes are as PyPI publishes them | Dev/CI only: differential job and `scripts/r1-acceptance.sh`, installed with `--require-hashes --only-binary :all:`. Before this, `pip install opentimestamps==0.4.5` resolved the newest pycryptodomex (`>=3.3.1`) and python-bitcoinlib (`>=0.9.0,<0.13.0`) on every run, with no hash. The 2026-10-14 row records no hash. python-bitcoinlib 0.12.2 is the newest version the range allows. pycryptodomex 3.23.0 (2025-05-17) was chosen over 3.24.x (October 2026) as the longest-aged release. No code review of the wheels is claimed. Pip is not covered by Dependabot, so a bump is a manual edit plus a new row here |
| 2026-11-11 | `@types/node` 26.6.5 to 26.6.6; `typescript-eslint` 8.72.0 to 8.72.1 (dev-only direct pins) | 26.6.6; 8.72.1 | deps worker: Dependabot PRs #56 and #57, integrated by `git cherry-pick -x` (93b9d41, 86c8d73) onto main 6c02ce7; lockfile also moves transitive `ignore` 7.0.13 to 7.0.14 | npm registry tarballs; integrity values from the Dependabot lockfile commits. Lockfile SHA-256 `215bdb1d…54d9` (6c02ce7) to `a4be2e41…458c4a`. `npm ci --ignore-scripts` passed; `npm run check` passed (opsec PASS; vitest 73 files passed, 1 skipped; 581 tests passed, 5 skipped; `node --test` 130 run, 128 pass, 0 fail, 2 skipped). `npm audit --omit=dev`: 0 before, 0 after. Full `npm audit`: 10 moderate before and after, all dev-only, all `minimatch` 10.2.6 (GHSA-g3hv-75wg-m249, fixed in >=11.0.1), still open; no override applied. `npm audit signatures`: unverified, TUF metadata download returned HTTP 403 (`tuf-repo-cdn.sigstore.dev`) |

## Validation-tool consolidation — 2026-11-19

| Date | Package | Version | Reviewer | Diff reviewed against | Notes |
|---|---|---|---|---|---|
| 2026-11-19 | zxing-cpp, pillow | 3.1.1, 13.0.0: existing version and SHA-256 pins in `tests/archival/requirements.txt` | consolidation review | The previously committed decoder requirements are now installed by QR qualification. A Python 3.12 Linux installation verified the pinned wheel hashes and the decoder probe reported zxing-cpp 3.1.1. | Test-only, never shipped. CI uses `--require-hashes --only-binary :all: --no-deps`, probes the decoder and PDF rasterizer before running, and retains the independent-decoder reports. This is installation and integration verification, not an audit of the third-party wheels. |
| 2026-11-19 | eslint, vitest | 10.14.0, 5.1.0 | consolidation review | Dependabot PRs #93 and #94; package and lockfile changes retained by merge. Both individual heads had successful native and browser CI before integration. | Development dependencies only. Combined-head verification is recorded in the November 19 handoff; source-branch CI alone does not qualify the combined tree. |

## Dependabot consolidation — 2026-12-24

| Date | Package | Version | Reviewer | Diff reviewed against | Notes |
|---|---|---|---|---|---|
| 2026-12-24 | @axe-core/playwright, @types/node, fast-check, typescript-eslint, vitest (dev-only direct pins) | 4.14.1, 26.6.11, 4.11.0, 8.74.0, 5.1.2 | consolidation session, then a separate AI-assisted review | Lockfile entries of Dependabot PRs #106 to #110, combined without a fresh resolve. `vitest` also moves its `vite`, `rolldown` 1.3.4 and `@oxc-project/types` 0.160.0 chain | Dev only, not shipped. `npm audit signatures`: 141 packages verified, 59 with attestations. `libc` fields were checked against npm metadata. No code review of the packages is claimed |
| 2026-12-24 | cross-spawn, minimatch (transitive, dev-only) | 7.1.2, 11.0.13 | same | npm registry metadata; both were more than 7 days old | Clears one critical and one low `npm audit` finding. Full audit after the change: 0. Runtime audit: 0 before and after |
| 2026-12-24 | actions/setup-node; openai/codex-action | v7.2.0 `8fccf151…c5ce`; `7c536bb5…7114` | same | The commit and version stated in Dependabot PRs #111 and #112 | CI only. The upstream tags could not be resolved from this session, so the pins rest on Dependabot's statement. The codex action is used only by the paid automation workflow |

## Fuzz-runner Git prerequisite — 2026-11-05

The development fuzz runner invokes Git by an absolute system path: `/usr/bin/git` or
`/bin/git` on Linux/macOS; `C:/Program Files/Git/cmd/git.exe` or the corresponding
`Program Files (x86)` location on Windows. These administrator-managed locations must
contain the trusted Git installation. A nonstandard installation fails with an explicit
prerequisite error; the runner never falls back to inherited `PATH` or the current
working directory. This changes development tooling only; no Git binary is bundled.

The exact PR47 Sonar finding was retrieved from the public issues API: `javascript:S4036`,
`scripts/parser-fuzz.mjs:29`, unsafe executable search. Before the fix, executed regression
tests demonstrated that a writable directory at the front of `PATH` could supply a fake
Git binary, and an empty `PATH` stopped source-evidence collection. Both cases and the
four existing campaign tests pass after the fix. This closes the reproduced behavior;
a passing new Sonar analysis is a separate external gate.

Sources: [Node child-process command lookup](https://nodejs.org/api/child_process.html),
[Sonar's S4036 introduction](https://community.sonarsource.com/t/many-improvements-for-js-ts-css-and-two-new-rules-for-security-and-tests/64617).
No third-party source code was copied and no dependency changed.

## Distributed license notices — 2026-11-05

The build now places the complete first-party `LICENSE` and the installed `@noble/hashes`
MIT notice in explicit comments in the page script, the hash worker and the CLI bundle (since 2026-12-24
other inlined workers rely on the notices of the page script that carries them). The source package's
comments had previously been removed by bundling without retaining its full notice in
the distributed assets. Loose JavaScript, standalone HTML, the embedded worker, the CLI,
all portable archives and the Pages site now carry both notices without a sidecar file.
The CLI shebang stays first. CSP, SRI, build codes and artifact checksums cover the added
notice bytes; line endings use the same deterministic normalization as other build inputs.

The installed `@noble/hashes@2.4.0` license matches the
[official upstream license](https://github.com/paulmillr/noble-hashes/blob/663c2aeeffc308ac0cded59bd32f7c212adacfc2/LICENSE):
SHA-256 `4f221aee6e072336700c408c68ab3b96a3fc09f6aebe6f48f1bd99e5ef13faec`.
The `2.4.0` annotated tag resolves to commit `663c2aeeffc308ac0cded59bd32f7c212adacfc2`.
No dependency or lockfile changed, and building requires no network request. Artifact
tests compare complete notice text, decode the actual embedded worker source and check
the generated integrity values. This packaging correction is not a new cryptographic
audit or an audited-version comparison.

## Archival QR completion — 2026-11-08

- Decision record: [ADR-013](DECISIONS.md#adr-013-local-binary-qr-transport-for-standard-receipts) records the encoder/decoder choice, maintenance and audit limits, and the versioned transport. The integration review establishes no independent security audit of either QR library; pinning and round-trip tests are qualification evidence, not an audit claim.
- Runtime QR decoder: `jsqr` **1.4.0**, Apache-2.0, exact version and npm SHA-512 integrity pinned in `package-lock.json`. Official source: https://github.com/cozmo/jsQR . The downloaded package's integrity was checked against npm's version-specific `dist.integrity` before local testing. It has no runtime package dependencies. The application uses `binaryData`, not its Unicode `data` string, and runs image decoding in a locally bundled, cancellable worker; no CDN fetch occurs. The browser build leaves out the package's Shift JIS table, which only produces that unused string (`scripts/lib/qr-decoder.mjs`, about 35 KiB gzip); the build stops if the package differs from what that step expects, a unit test compares the decoded bytes with the unchanged package, and the shipped notice names the change (Apache-2.0 section 4b).
- QR encoder: Project Nayuki's MIT TypeScript implementation carried from the reviewed archival branch at Unaltered commit `cb703a4703dc49ec20c65f19f90bbcc6e68b27cf`, `src/vendor/qrcodegen.ts`. Original source: https://github.com/nayuki/QR-Code-generator . The inherited adaptation exports the namespace and isolates legacy vendor typing/linting. The integration does not rewrite QR error correction or placement.
- Complete decoder, encoder and existing hash-library license notices are embedded in the distributed browser, hash worker, offline and CLI copies by `scripts/build.mjs`; regression tests check the emitted bytes. The notice text is not stripped from distribution by minification.
- Favicon: the owner's existing monochrome Unaltered U/checkmark artwork, converted to a metadata-free 64×64 PNG on the CDL dark background. A base64 source asset allows deterministic binary emission without adding a remote origin. No font files are embedded or redistributed.
- Qualification-only external tool: Poppler's `pdfinfo`/`pdftoppm` from the Ubuntu runner package repository rasterize browser PDFs for tests. Poppler is not shipped to users or used by the application. Physical printing and camera capture require separate hardware testing; simulated scans do not establish universal scan reliability.
