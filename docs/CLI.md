# Unaltered command-line interface

The CLI is built from the same core as the browser app. **Node.js 22 or newer** is required. This guide describes source functionality, not a signed release.

## Build and discover commands

```sh
npm ci --ignore-scripts
npm run check
npm run build
node dist/unaltered-cli-0.3.1.mjs
```

Use the actual filename emitted by your version's build. The no-argument invocation prints usage.

## Commands

```sh
node dist/unaltered-cli-0.3.1.mjs hash "example.pdf" "photo.jpg"
node dist/unaltered-cli-0.3.1.mjs clean "photo.jpg" "photo-cleaned.jpg"
node dist/unaltered-cli-0.3.1.mjs stamp "example.pdf" "photo-cleaned.jpg"
node dist/unaltered-cli-0.3.1.mjs upgrade "example.pdf.ots" "photo-cleaned.jpg.ots"
node dist/unaltered-cli-0.3.1.mjs verify "example.pdf" "example.pdf.ots"
node dist/unaltered-cli-0.3.1.mjs verify --json "example.pdf" "example.pdf.ots"
node dist/unaltered-cli-0.3.1.mjs inspect --json "example.pdf.ots"
node dist/unaltered-cli-0.3.1.mjs batch --json "a.txt" "b.txt"
node dist/unaltered-cli-0.3.1.mjs evidence "example.pdf" "example.pdf.ots" "evidence.zip"
node dist/unaltered-cli-0.3.1.mjs verify-offline "example.pdf" "example.pdf.ots" 850000 BLOCK_HASH header.hex
node dist/unaltered-cli-0.3.1.mjs verify-offline "example.pdf" "example.pdf.ots" "saved-report.json"
```

- **hash:** compute the local SHA-256 digest of one or more files, in `sha256sum` format. Does not create a timestamp.
- **stamp:** submit 1-50 files in one batch to the built-in calendars (at least 2 must accept) and write `<file>.ots` next to each. Nothing is overwritten. The receipt is **pending, not yet proof**, and covers the file as is. Keep file and receipt, and run `upgrade` later.
- **upgrade:** ask the calendars for Bitcoin data and write `<name>.upgraded.ots` beside each receipt that changed. The input is not modified. A failed calendar is listed, but does not change the exit code if the receipt has Bitcoin data or another calendar answered. If interrupted, receipts already upgraded stay and are named on stderr. Upgrading is **not** verification: run `verify` next.
- **clean:** write a copy of a JPEG, PNG, WAV or MP3 without hidden metadata (256 MiB limit) and print its SHA-256. It removes metadata only, not anything visible or audible in the content; camera sensor patterns, audio watermarks and encoder details inside the audio data remain. Stamp the cleaned copy if that is what you will share.
- **verify:** check file/receipt binding and available Bitcoin evidence. If the receipt is omitted, `<file>.ots` is used, or `<file>.upgraded.ots` when only that exists. With both, a pending result is followed by a note on stderr naming the upgraded one. `--json` provides machine-readable results.
- **inspect:** parse and summarize receipt data offline. A successful inspection is **not** verification.
- **batch:** verify 1–50 files independently; each needs a receipt named as for `verify`. If `<file>.ots` is pending and `<file>.upgraded.ots` exists, that one is checked too and named in the result. JSON is available.
- **evidence:** create a ZIP containing the selected evidence and manifest, subject to the combined 16 MiB limit. Never overwrites an existing output. Exporting does not prove validity.
- **verify-offline:** compare the file and receipt with caller-supplied trusted block-header evidence; does not establish Bitcoin chain consensus. Replace `BLOCK_HASH` and `header.hex` with actual independently trusted evidence, or give a verification report you saved from a `VERIFIED` result.

For `stamp`, `upgrade`, `clean`, `verify`, `batch`, `inspect` and `verify-offline`, put `--json` before paths. Use `--` to terminate option parsing when a path starts with `--`. `--help` and `--version` exit 0.

`stamp` and `upgrade` use the network (the same allowlist as the web app; no configuration or keys). Calendar operators see your IP address and timing. The other commands, apart from `verify` and `batch`, are offline.

## Exit codes

| Command | Code | Meaning |
|---|---|---|
| hash | 0 | Every file hashed |
| stamp | 0 | Receipts written (pending) |
| stamp | 6 | Too few calendars accepted; nothing written |
| stamp | 8 | A receipt could not be written; the others were kept (status `PARTIAL`, or `NOT_WRITTEN` if none was) |
| upgrade | 0 | Every receipt has Bitcoin data (not verified) |
| upgrade | 2 | None failed, some still pending |
| upgrade | 8 | A receipt failed: no calendar answered for it, only unknown calendars, or a read or write error |
| clean | 0 | Cleaned copy written |
| clean | 3 | Unsupported type, or over 256 MiB; nothing written |
| clean | 4 | Rejected file; nothing written |
| verify | 0 | VERIFIED |
| verify | 2 | PENDING |
| verify | 3 | NO_MATCH_FILE |
| verify | 4 | INVALID_PROOF |
| verify | 5 | SOURCES_DISAGREE |
| verify | 6 | UNREACHABLE |
| batch | 0 | All verified |
| batch | 2 | None failed, some pending |
| batch | 8 | One or more not verified |
| inspect | 0 | Receipt readable, not verified |
| inspect | 4 | Invalid receipt |
| evidence | 0 | Bundle written |
| evidence | 3 | Receipt belongs to another file |
| evidence | 4 | Invalid receipt |
| verify-offline | 0 | Supplied trusted header matches |
| verify-offline | 2–7 | Pending, mismatch or invalid evidence |
| any | 1 | Usage or other error |
| any | 130 / 143 | Interrupted (Ctrl-C / SIGTERM); no partial output file |

## Automation practices

Treat exit status as authoritative rather than searching text output for "verified". Preserve stdout JSON as evidence, record the tool build code and exact source SHA, and distinguish PENDING/UNREACHABLE from INVALID_PROOF. Do not log sensitive file paths, receipt contents or JSON payloads to public CI logs.

The CLI cannot recreate a lost original file or receipt, and it cannot turn a pending proof into confirmed Bitcoin anchoring without additional evidence. Consult [offline verification](OFFLINE_VERIFICATION.md), [release requirements](RELEASE.md), and [threat model](THREAT_MODEL.md).
