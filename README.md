# Unaltered

<a href="https://djshellshoxxx.github.io/circuitdriftlabs/"><img src="src/assets/cdl-mark.svg" alt="Circuit Drift Labs" width="48" height="48"></a>

[Explore Circuit Drift Labs](https://djshellshoxxx.github.io/circuitdriftlabs/) · [Project index](https://djshellshoxxx.github.io/circuitdriftlabs/#projects)

Unaltered is a **software artwork** and an experimental client-side file fingerprinting and timestamp tool. This descriptor
does not change its functions, MIT licence, risks, acceptance criteria, or applicable maintainer, hosting and legal obligations.

**Prove a file existed, unchanged, at a point in time, without trusting us.**

> **Status: v0.3.1 development build, unaudited; release artifacts remain unsigned.** See [docs/AUDIT.md](docs/AUDIT.md) and the current [validation record](docs/COMPLETION_STATUS.md).
> Live submissions and explorer APIs have been checked; pending-upgrade browser CORS, independent audit and offline release signing remain open.
> Do not rely on it for anything important until a tagged, signed release exists. For important cases verify with your own Bitcoin node.

## What it does

1. **Stamp:** you pick a file. Your browser computes its SHA-256 fingerprint locally. The file never leaves your device. Only a blinded fingerprint is sent to public OpenTimestamps calendar servers, which anchor it in the Bitcoin blockchain.
2. **Keep the receipt:** you download a standard `.ots` proof file. It is the only copy. We keep no accounts and no files.
3. **Verify:** anyone with the original file and the receipt can check that the file matches and see the Bitcoin block that anchors it.

## Screenshots

Captured from the built single-file app (`dist/unaltered-0.3.1.html`) in headless Chromium.

| Stamp | File selected (local fingerprint) | Verify |
|---|---|---|
| ![Unaltered Stamp screen with file drop zone](docs/screenshots/home.png) | ![Unaltered showing a locally computed SHA-256 fingerprint for a selected file](docs/screenshots/file-selected.png) | ![Unaltered Verify screen with file and receipt drop zones](docs/screenshots/verify.png) |

## What it proves, and what it does not

| Proves | Does **not** prove |
|---|---|
| This exact file (to the byte) existed **before** the anchoring Bitcoin block's time | That the file's contents are true or authentic |
| The file has not been changed since stamping | Who created the file |
| | The exact time (block times are only accurate to roughly a couple of hours) |
| | That you are anonymous when you stamp (your IP address is visible to the servers you contact) |

## Run it

Requires Node.js 22 or newer. No application server or account is required.

```
npm ci --ignore-scripts
npm run check        # opsec check, typecheck, lint, unit/property/fuzz tests
npm run test:e2e     # builds, then Chromium end-to-end + accessibility tests
npm run build        # dist/: single-file offline HTML, multi-file site, CLI, Windows/Linux/macOS packages, SHA256SUMS
```

**Packages** (no install, see [docs/RELEASE.md](docs/RELEASE.md)):

| System | Unpack | Open the app |
|---|---|---|
| Windows | `unaltered-<version>.zip` | double-click `Open-Unaltered.cmd` |
| Linux | `unaltered-<version>-linux.tar.gz` | `sh open-unaltered.sh` |
| macOS | `unaltered-<version>-macos.zip` | open `unaltered-<version>.html` in a browser (launcher: see below) |

On macOS, `Open-Unaltered.command` only opens that file. To use it on macOS 15 or later, try to open it once, then choose
System Settings > Privacy & Security > Open Anyway (shown for about an hour). On older macOS, right-click it > Open.

## Command line

Needs Node.js 22 or newer. In a package, run `.\unaltered.cmd <command>` on Windows or `./unaltered <command>` on Linux and macOS.

```
unaltered hash <file>...                   # SHA-256 fingerprints
unaltered stamp <file>...                  # create .ots receipts
unaltered upgrade <receipt.ots>...         # complete pending receipts
unaltered verify <file> [receipt.ots]      # check a file against its receipt (two block explorers)
unaltered clean <file> <out>               # copy without picture or audio metadata
unaltered --help                           # all commands and options (also --version)
```

Stamping sends only blinded fingerprints to the listed calendars, never the file. A pending receipt is not proof.
The packages run offline for hashing, cleaning, `inspect` and `verify-offline`; `stamp`, `upgrade` and `verify` need the internet.
`verify-offline` compares a receipt with a Bitcoin header you supply and trust
([offline trusted-header comparison](docs/OFFLINE_VERIFICATION.md)); it is not explorer-quorum or full-node verification.

## Documents

| Document | Purpose |
|---|---|
| [docs/SPEC.md](docs/SPEC.md) | Product and technical specification (start here) |
| [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) | Who we defend against, and what we cannot defend |
| [docs/OPSEC.md](docs/OPSEC.md) | Rules for writing, building, and releasing the code safely |
| [docs/DEPENDENCIES.md](docs/DEPENDENCIES.md) | Vetted components and what to avoid |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Architecture decision records |
| [docs/RESEARCH.md](docs/RESEARCH.md) | Research on prior art, audits, and historical failures, with sources |
| [docs/BUILD_PLAN.md](docs/BUILD_PLAN.md) | Milestones, estimates, risks |
| [docs/TODO.md](docs/TODO.md) | Actionable task checklist |
| [docs/AUDIT.md](docs/AUDIT.md) | Feature and code audit against the spec |
| [docs/NETWORK.md](docs/NETWORK.md) | Calendar and explorer API facts, live-check status |
| [docs/UX.md](docs/UX.md) | Screens and mandatory copy |
| [docs/RELEASE.md](docs/RELEASE.md) | Build artefacts, packages, release procedure |
| [SECURITY.md](SECURITY.md) | How to report vulnerabilities |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Contribution rules (dependencies and security are strict) |

## Principles

- **Client-only.** No backend, no database, no accounts, no analytics.
- **Standard formats.** Receipts are ordinary OpenTimestamps `.ots` files, verifiable with independent tools.
- **Never the only verifier.** The app tells users how to verify without us.
- **Fail closed.** If something is unsupported or ambiguous, we refuse and say so. We never silently pass.
- **Few, audited dependencies.** Every runtime dependency needs a written justification.

## Bundled agent toolkit

This repository also carries a separate toolkit of agent skills and Python scripts for building and releasing JUCE audio
plug-in projects. It is not part of the Unaltered app, its build or its release artefacts.

| Path | What it is |
|---|---|
| `shared/scripts/` | Python and shell helpers for project creation, versioning, release builds, release notes, update setup, port auditing, VM registry, and project inspection |
| `skills/` | About 70 agent skill folders and a `registry.json` |
| `skills/_third_party_licenses/` | Licence and notice files for bundled third-party skill material |
| `.github/agents/feature-auditor.agent.md` | Instructions for an audit agent that checks a project's source against its specification |

The project-creation script expects a separate `JUCE-Plugin-Starter` checkout, which is not in this repository. Offline
functional tests cover its source/destination validation and credential rejection using synthetic templates. See the
[toolkit user guide](docs/wiki/Toolkit-User-Guide.md). The app documentation starts at
[docs/wiki/Home.md](docs/wiki/Home.md).

## Licence

MIT. See [LICENSE](LICENSE).
