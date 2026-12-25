# Developer Guide — Unaltered

[Wiki Home](Home.md) · [User Guide](User-Guide.md) · [Contribution policy](https://github.com/djshellshoxxx/Unaltered/blob/main/CONTRIBUTING.md)

## Architecture and boundaries

- **Static client only:** no application backend, accounts, analytics or application database. Vanilla TypeScript renders four hash-routed views: Stamp, Verify (including Upgrade), About and Settings.
- `src/core/hash/` computes file fingerprints; `src/core/ots/` parses, constructs, upgrades and verifies standard OpenTimestamps receipts; `src/core/net/` is the controlled network layer; `src/core/strip/` implements bounded allowlist metadata cleaning; `src/core/reports/` handles local evidence, verification reports and batch operations; `src/core/archive/` implements experimental QR receipt transport.
- `src/ui/` contains browser flows, `src/cli/` the Node command-line interface. `scripts/build.mjs` emits the deployable and offline artifacts. `tests/` contains unit, differential, fuzz, browser and qualification tests.
- The unrelated JUCE helper toolkit is in `shared/scripts/` and `skills/`: consult the [Toolkit Developer Guide](Toolkit-Developer-Guide.md).

[Architecture decisions](https://github.com/djshellshoxxx/Unaltered/blob/main/docs/DECISIONS.md) and [SPEC](https://github.com/djshellshoxxx/Unaltered/blob/main/docs/SPEC.md) govern code behavior; [threat model](https://github.com/djshellshoxxx/Unaltered/blob/main/docs/THREAT_MODEL.md) governs verification, privacy, and adversarial input assumptions.

## Local setup and development

Requires Node.js **22+**, npm and Git; Chromium/Playwright browser tests require the Playwright browser binary. Optional reference-differential tests use a separately pinned Python OpenTimestamps environment documented in the handoffs.

```sh
git clone https://github.com/djshellshoxxx/Unaltered.git
cd Unaltered
npm ci --ignore-scripts
npm run typecheck
npm run lint
npm run check
npm run build
npm run test:e2e
```

`npm run check` runs the OPSEC gate, type checking, lint, Vitest and Node tests. `npm run test:e2e` builds and runs the configured Playwright suite; other browser/OS, large-file and reference-client qualification gates may require separate environments. Do not claim an unrun gate passed. See [fuzz testing](https://github.com/djshellshoxxx/Unaltered/blob/main/docs/FUZZING.md), [network checks](https://github.com/djshellshoxxx/Unaltered/blob/main/docs/NETWORK.md), and [CI qualification](https://github.com/djshellshoxxx/Unaltered/blob/main/docs/CI_QUALIFICATION_20261106.md).

## CLI and APIs

Build first, then run `node dist/unaltered-cli-0.3.1.mjs <command>`. The commands are `hash`, `stamp`, `upgrade`, `clean`, `verify`, `batch`, `inspect`, `evidence` and `verify-offline`; `--help` lists their arguments. See [CLI](https://github.com/djshellshoxxx/Unaltered/blob/main/docs/CLI.md) and [offline comparison](https://github.com/djshellshoxxx/Unaltered/blob/main/docs/OFFLINE_VERIFICATION.md). The source tree is not a signed release.

### Receipt pairing and batch verification

`src/core/reports/batch-pair.ts` pairs 1 to 50 files with receipts by name, never by list position, and refuses duplicate, missing, unused, shared and ambiguous names. It accepts `FILENAME.ots` and, when the caller passes the browser's naming functions, the names that Stamp and Upgrade save. Without a plain receipt it also accepts `FILENAME.upgraded.ots`; when both exist, nothing is chosen. `batch-verify.ts` verifies the pairs one at a time with an independent result for each. `AbortSignal` stops the run, and a partial array is not a complete batch verdict.

The reusable source-level interfaces live in `src/core/`. Do not introduce unreviewed network calls, unsafe script execution, or hidden upload endpoints. Respect receipt interoperability, exact digest/receipt binding, and verification levels. API/schema changes need tests and corresponding specification/ADR updates.

## Archival QR print planning and acceptance limits

The experimental QR print route uses `src/core/archive/qr-plan.ts` to choose error correction, symbol count and paper layout; `qr-print.ts` renders a certificate cover, QR frames and a separate **offline recovery appendix**. A valid plan therefore always needs **at least two pages**, even for a one-symbol receipt. The printable workflow caps frames at **64 QR symbols**, which is different from the larger raw archive transport limit. `tests/unit/archival-qr-plan.test.ts` exercises the planner; `tests/unit/archival-qr-frames.test.ts` covers byte-exact recovery; the separate archival QR print/scan CI checks independent raster recovery. A passing software test is not evidence of real-world printer/camera reliability.

QR frames are a representation of the original digital `.ots` receipt, not a standalone Bitcoin-verification result. Preserve the original receipt and source file whenever possible.

## Contribution, security, debugging

Read [CONTRIBUTING.md](https://github.com/djshellshoxxx/Unaltered/blob/main/CONTRIBUTING.md), [SECURITY.md](https://github.com/djshellshoxxx/Unaltered/blob/main/SECURITY.md), [OPSEC.md](https://github.com/djshellshoxxx/Unaltered/blob/main/docs/OPSEC.md), and [dependency policy](https://github.com/djshellshoxxx/Unaltered/blob/main/docs/DEPENDENCIES.md). Avoid `eval`, `innerHTML`, inline event handlers, telemetry, third-party scripts/CDNs, and new runtime dependencies without an accepted ADR. Use synthetic fixtures rather than actual sensitive evidence.

For unexpected verification outcomes: first establish file/receipt identity, parser status, local versus explorer-backed operation, whether sources agree, and the precise error state. Capture only sanitized reproductions. For browser faults: verify CSP, file URL versus served `dist/web/`, and installed browser engines. For network faults: distinguish external CORS/unreachability from Bitcoin verification failure.

## CI, releases, and engineering backlog

Pull requests should be isolated, tested, and reviewed. Required CI is not equivalent to independent audit, real-world print/camera testing, signing, or publication. Release artifacts, multi-OS reproducibility, checksums, signatures and deployment approval are controlled by [RELEASE.md](https://github.com/djshellshoxxx/Unaltered/blob/main/docs/RELEASE.md) and [PAGES.md](https://github.com/djshellshoxxx/Unaltered/blob/main/docs/PAGES.md). **Do not deploy or release based on a passing unit test alone.**

For active requirements, accepted decisions, outstanding defects and owner-held acceptance gates consult [TODO](https://github.com/djshellshoxxx/Unaltered/blob/main/docs/TODO.md), [COMPLETION_STATUS](https://github.com/djshellshoxxx/Unaltered/blob/main/docs/COMPLETION_STATUS.md), [HANDOFF](https://github.com/djshellshoxxx/Unaltered/blob/main/HANDOFF.md), and [open PRs](https://github.com/djshellshoxxx/Unaltered/pulls). Older handoffs are historical snapshots; inspect actual branch heads and checks before treating any claim as current.

## Website presentation and release gates

Keep presentation, SEO and contextual-help changes isolated from receipt parsing, stamping, verification, QR frame protocol, and network allowlist code. The existing WebKit CSP constraint makes native language-select replacement inappropriate without browser qualification; retain accessible native radios until a tested alternative is available.

For GitHub Pages, qualify the exact PR head with CI and QR print/scan tests, merge to main, and use the separately authorized publication workflow. A successful merge or Pages artifact upload does not prove a deployment succeeded. Check the published build code, application navigation, stamp/verify operations, QR recovery, and language switching after publication. See [Pages release automation](https://github.com/djshellshoxxx/Unaltered/blob/main/docs/PAGES_RELEASE_AUTOMATION.md).
