# Consolidation record: 2026-12-24

Second engineering round after main `ecde4b9`. It supersedes the open items of
[CONSOLIDATION-20261119.md](CONSOLIDATION-20261119.md) where they disagree. The product version stays 0.3.1; nothing here is
a release, a deployment, a signature or an external audit. Reviews were done by separate AI agents, which is not an
independent human audit.

## Pull requests

| Pull request | Disposition |
|---|---|
| [#113](https://github.com/djshellshoxxx/Unaltered/pull/113) | This round: Dependabot updates, one CRC-32, one stored-ZIP writer, one upgrade session, and everything below |
| [#106](https://github.com/djshellshoxxx/Unaltered/pull/106) to [#112](https://github.com/djshellshoxxx/Unaltered/pull/112) | Consolidated in [#113](https://github.com/djshellshoxxx/Unaltered/pull/113) and closed |
| [#58](https://github.com/djshellshoxxx/Unaltered/pull/58), [#64](https://github.com/djshellshoxxx/Unaltered/pull/64) | Closed: superseded by the current landing page and help texts |
| [#63](https://github.com/djshellshoxxx/Unaltered/pull/63) | Closed on the owner's decision (2026-12-25). Its search and sharing metadata is on main in a later wording; its teal and orange theme and its brand line were not taken over |
| [#99](https://github.com/djshellshoxxx/Unaltered/pull/99) | Closed: its two lines are already on main |
| [#41](https://github.com/djshellshoxxx/Unaltered/pull/41), [#42](https://github.com/djshellshoxxx/Unaltered/pull/42) | **Owner decision.** They extend paid automation; #42 would also let its agents edit hashing and receipt code, which the scope guard on main forbids |
| [#97](https://github.com/djshellshoxxx/Unaltered/pull/97) | **Owner decision.** Major update of an action used only by the paid workflow, so no CI run exercises it |

## Unmerged branches

67 unmerged branches were compared with main by content. No branch was deleted.

- **Recovered:** `codex/unaltered-cloud-46532116403` (focus follows a moved receipt row) and the open points of the reports in
  `security/red-team-audit-20261115` (owner-only `.env`, archive entry checks, starter guide). Its maximum-size QR memory
  measurement stays open.
- **Already on main:** `chatgpt/calendar-evidence-20261102`, `chatgpt/localization-20261112`, `chatgpt/pages-readiness-npm-cache-20261105`, `chatgpt/repeat-file-selection-fix-20261108`, `chatgpt/zero-codex-continuation-spec-20261109`, `chatgpt/zero-codex/audit-png-20261110`, `chatgpt/zero-codex/batch-cancel-result-20261110`, `chatgpt/zero-codex/batch-empty-names-20261110`, `chatgpt/zero-codex/dashboard-time-order-20261110`, `chatgpt/zero-codex/evidence-zip-snapshot-20261110`, `chatgpt/zero-codex/qr-plan-page-limit-20261110`, `claude/great-darwin-elcc18`, `claude/language-switch-tests`, `claude/quirky-meitner-0jr3pz`, `codex/automation-scope-guards-20261104`, `codex/cloud-policy-20261106`, `codex/native-ci-20261106`, `codex/unaltered-engineering-20261202`, `fix/hash-stall-timeout-validation-20261103`, `fix/metadata-truncated-ftyp-20261103`, `fix/proof-serialization-guard-20261103`, `nodata/blissful-wright-jemuka`, `seo/organic-discovery-20261120`.
- **Superseded by later code on main:** `automation/api-funded-unaltered-cloud-20261103`, `chatgpt/acceptance-cancellation-20261102`, `chatgpt/archival-qr-optimizer-20261108`, `chatgpt/archival-qr-protocol-phase1-20261108`, `chatgpt/context-help-language-menu-20261108`, `chatgpt/evidence-report-phase1-20261108`, `chatgpt/modern-ui-refresh-20261108`, `chatgpt/pages-beta-ux-20261108`, `chatgpt/pages-release-automation-20261112`, `chatgpt/paper-search-sort-parameter-20261104`, `chatgpt/qr-recovery-favicon-integration-20261108`, `chatgpt/seo-hardening-20261112`, `chatgpt/unaltered-cdl-seo-20261108`, `claude/busy-albattani-o9cgal`, `claude/cool-einstein-ekcvh3`, `claude/friendly-faraday-papf5c`, `claude/funny-lamport-2jfc0e`, `claude/hash-stall-progress`, `claude/peaceful-curie-u239yn`, `claude/pending-receipt-cors`, `claude/project-completion-builds-vhvag8`, `claude/specs-and-plan`, `claude/zealous-wozniak-ey71lr`, `codex/audit-preparation-20261030`, `codex/audit-sweep-20261105`, `codex/bugs-sweep-20261105`, `codex/certificate-context-20261109`, `codex/pages-preparation-20261105`, `codex/qr-certificate-review-20261109`, `codex/security-sweep-20261105`, `codex/unaltered-delivery-20261030`, `codex/validated-completion`, `fix/accessibility-announcement-race-20261103`.
- **Diagnostic only:** `claude/tender-maxwell-pqw6jc`, `diag/read-stall-ab-20261027`, `diag/read-stall-ab-20261102`.
- **Obsolete:** `chatgpt/zero-codex/docs-wiki-20261110`, `claude/sweet-hypatia-vp4syp`, `codex/claude-handoff-20261028`, `codex/unaltered-consolidation-audit-20261104`.
- **Owner decision:** `automation/unaltered-cloud-autointegrate-20261103`, `automation/unaltered-four-parallel-agents-20261103` (#41 and #42).

## What this round added

- **Verification:** the block header is saved in the verification report, and a receipt can later be checked against that
  report without a network. One set of explorer lookups serves a whole batch. A transient failure is retried once.
- **Command line:** new `stamp`, `upgrade` and `clean`; `batch` and `verify-offline` extended; documented exit codes; wrapper
  scripts in the packages.
- **Web app:** batch upgrade, batch report export and retry, offline header check, receipt ZIP download, complete Spanish
  texts for core messages, focus and phone-width fixes.
- **Cleaning:** runs in a worker; every colour or rotation change it causes is reported; ordinary encoder output that was
  refused is accepted.
- **QR recovery:** rejected sets are explained, and a refused addition no longer discards what was already recovered.
- **Hashing:** roughly twice as fast in Chromium (from about 47 to about 104 MiB/s in the worker on the development
  machine), still with the library's own compression function.

A search for remaining gaps followed, each checked by a second agent before it was fixed:

- **Unsaved receipts:** Remove, the cleaning checkbox, reload and closing the page ask first, and only while a receipt has
  not been downloaded. Browsers on iPhone and iPad do not support the question on leaving the page.
- **Files that could not be stamped:** a file over the 256 MiB cleaning limit, or FLAC, AAC and Layer II audio behind an ID3
  tag, was called damaged. It is now unsupported and can be stamped as it is after the acknowledgement.
- **Checking with your own node:** the shown and printed command used an option that the reference client refuses.
- **Command line:** `batch` also checks an upgraded receipt beside a pending one; a verified result states its trust level.
- **Verify and Upgrade:** calendars this app never contacts, or that are switched off, are named, with advice that can work; an
  export problem no longer replaces the result; a damaged share link is explained; keyboard focus follows the run.
- **Bundle:** 149 to 116 KiB gzip. The build leaves out jsQR's Kanji text table, which the app never reads.

The receipt and QR formats did not change. Reports saved by 0.3.1 hold no block header, so for those the offline check needs
the header from another source.

## Remaining work

Not done, and not claimed:

- Physical print and scan of QR certificates, and the memory measurement for maximum-size recovery images.
- Safari, Tor Browser and a human screen-reader pass (an automated scan can crash Firefox 159 itself, see
  `tests/e2e/helpers.ts`; the app does not use the properties involved); review of the Spanish texts by a native speaker.
- The packages started by hand on Windows and macOS (hosted CI runs the Windows wrapper, not Gatekeeper or SmartScreen).
- Real calendars and explorers from the command line; the long fuzz campaigns; signing; an independent audit.

## Owner decisions

1. The daily paid automation run fails before it does any work. The cause is not confirmed from here; check its quota, or
   switch the schedule off.
2. [#41](https://github.com/djshellshoxxx/Unaltered/pull/41), [#42](https://github.com/djshellshoxxx/Unaltered/pull/42) and
   [#97](https://github.com/djshellshoxxx/Unaltered/pull/97), as listed above.
3. Receipts with a RIPEMD-160 step (some old calendars) are refused. Accepting them needs a decision record under SR-12.
4. Whether cleaning may keep colour information (an ICC profile or `cICP` chunk) on request. Today it is always removed and
   the change is reported.
