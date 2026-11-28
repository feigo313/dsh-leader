# Documentation and release audit

Scope: current dsh-leader worktree. Project rules and package manifest were read first. This report is the only file written. No product files, publish, push, or PR actions were changed.

## Conclusion

The published baseline is version 0.2.12, and its README/protocol Chinese files are present in the npm tarball. The current worktree has unreleased UI and self-execution changes. Several README/protocol claims still describe a writable settings page or gate v2.1, so the current tree is not release-ready as documented.

## Errors

- **E1 — Settings-page description is stale.** The README says there are no controls and that the card shows archiving; the current card has one manual Refresh button, which performs another read-only GET /state, and renders only contract, self-execution, dispatch, and runtime groups. It has no archiving group. Correct both languages to say “read-only status card with manual refresh” and remove archiving from the displayed fields. Evidence: [README.md:61](../README.md#L61), [README.zh.md:61](../README.zh.md#L61), [client.js:26-28](../client.js#L26), [client.js:98-101](../client.js#L98), [client.js:247-250](../client.js#L247), [client.js:320-336](../client.js#L320); [CHANGELOG.md:42](../CHANGELOG.md#L42) already says the archive group was removed.
- **E2 — README points configuration changes at a read-only UI.** Both languages say the settings page writes runtime config, can change enabled, and offer per-session switching. Current UI makes only GET /state; config changes remain available through the config file/HTTP API, while session switching is /leader on|off. Update [README.md:115-117](../README.md#L115) and [README.zh.md:110-112](../README.zh.md#L110); also remove “or the settings page” from [README.md:152](../README.md#L152) and [README.zh.md:147](../README.zh.md#L147).
- **E3 — The disable example sets the run gate to its default.** [README.md:57](../README.md#L57) and [README.zh.md:57](../README.zh.md#L57) show selfExecReadRun: “enforce” as a close/disable option. The factory default is already enforce; that value does not disable the gate. Use off.
- **E4 — v2.1 docs omit the v2.2 dispatch-payload exception.** Current code treats a code-tool payload containing a literal dispatch call as dispatch: it is not counted as a run and does not grant exemption; mutation still takes priority if the payload writes. README/protocol instead say every non-mutating run_code counts, and the latest changelog labels the implementation v2.1. Update both language pairs before the next release. Evidence: [SELF-EXEC-DESIGN.md:35-41](SELF-EXEC-DESIGN.md#L35), [self-exec.js:850-903](../lib/self-exec.js#L850), [index.js:1479](../index.js#L1479), [README.md:54](../README.md#L54), [README.zh.md:54](../README.zh.md#L54), [protocol.default.md:74](../protocol.default.md#L74), [protocol.zh.md:74](../protocol.zh.md#L74), [CHANGELOG.md:11-13](../CHANGELOG.md#L11), [CHANGELOG.zh.md:11-13](../CHANGELOG.zh.md#L11). Numeric defaults are not stale: threshold 3, window 10 minutes; the third counted run is denied. v2.2 leaves those values unchanged. Evidence: [config.js:17-20](../lib/config.js#L17), [self-exec.js:1658-1667](../lib/self-exec.js#L1658), [SELF-EXEC-DESIGN.md:6-11](SELF-EXEC-DESIGN.md#L6).
- **E5 — The /leader status example has a stale line count.** Both README examples say lines: 78; [protocol.default.md](../protocol.default.md) has 80 content lines and a trailing newline, while runtime countLines returns 81 (it splits on newline). Evidence: [README.md:125](../README.md#L125), [README.zh.md:120](../README.zh.md#L120), [http-api.js:62-64](../lib/http-api.js#L62), [protocol.default.md](../protocol.default.md) (80 lines; final byte is newline).
- **E6 — Chinese protocol promises a future settings control.** [protocol.zh.md:78](../protocol.zh.md#L78) says the settings-page control will arrive next version. The current page is intentionally read-only; remove the promise or replace it with the file/API route. There is no matching English promise.

## Warnings

- **Unreleased source delta.** The worktree has modifications to [client.js](../client.js), [index.js](../index.js), [self-exec.js](../lib/self-exec.js), [SELF-EXEC-DESIGN.md](SELF-EXEC-DESIGN.md) and related tests; [package.json](../package.json) remains 0.2.12. The npm latest package is also 0.2.12, gitHead 0a1bbe97f9500e77045619bdaa2565e7a4c09bf3, matching local HEAD but not these uncommitted changes. GitHub main is fd305219ad5aa1c14a41def40e73a17479ee95a8, package version 0.2.12. Do not treat the current dirty tree as the published artifact.
- **GET /models remains, but the UI does not use it and README omits it from the API table.** The endpoint is still registered at /dsh-leader/api/models; current client reads /state only. Either document the compatibility endpoint or state that it is intentionally undocumented. Evidence: [http-api.js:396-418](../lib/http-api.js#L396), [README.md:65-73](../README.md#L65), [client.js:254-260](../client.js#L254).
- **The npm package omits both changelogs.** npm pack dsh-leader@latest --dry-run --json lists [README.md](../README.md) (npm auto-includes it), [README.zh.md](../README.zh.md), [protocol.default.md](../protocol.default.md) and [protocol.zh.md](../protocol.zh.md); neither [CHANGELOG.md](../CHANGELOG.md) nor [CHANGELOG.zh.md](../CHANGELOG.zh.md) is in the 25-file tarball. The two Chinese public counterparts expected in the package are present; the changelog pair is absent together. [package.json:19-28](../package.json#L19) declares the allowlist.
- **The 24% token-saving claim is unverified.** [README.md:23](../README.md#L23) and [README.zh.md:23](../README.zh.md#L23) name no tokenizer/version or measurement command. Treat as unknown until reproduced against a named tokenizer.

## Evidence

- Read [AGENTS.md](../AGENTS.md) and [package.json](../package.json); package version is 0.2.12, Node requirement is >=22, and files includes [README.zh.md](../README.zh.md) and [protocol.zh.md](../protocol.zh.md).
- Live checks: npm latest 0.2.12; GitHub main SHA fd305219ad5aa1c14a41def40e73a17479ee95a8; main package version is also 0.2.12. The npm tarball contains 25 files.
- [market-entry.yml](market-entry.yml) matches the one file submitted by PR #19151: bilingual descriptions, workflow category, repository URL and icon URL. The icon exists on GitHub main (4,846 bytes).
- PR #19151 is open. Its required Submission gate is failing only because the repository is 0.1 days old and the rule requires 1 day; the other check passed. The gate says it will rerun automatically in about 23 hours. [PR #19151](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/19151) · [failed gate detail](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/runs/140082628663).
- Structure checks: README headings 14/14 in the same order; changelog version headings 14/14 identical; protocol sections 0-12 align. Relative links in the public README/CHANGELOG pairs resolve. A broader regex scan’s two apparent hits are code examples in [VERIFY-0.2.3.md:26](VERIFY-0.2.3.md#L26), not Markdown links. The 24% tokenizer claim and current test result are unknown; this audit did not run tests. The reported 233/233 count was not independently verified.

## Blocked transitions

- PR #19151 merge is blocked by the marketplace repository-age gate only; wait for its automatic rerun. No resubmission, push, or PR mutation was performed.
- Publishing the current worktree as 0.2.12 would misrepresent the package: the source delta is uncommitted and not in npm latest. No publish was attempted.

## Next actions

1. Update [README.md](../README.md) and [README.zh.md](../README.zh.md) together for the refresh-only UI, config/switch instructions, run-gate disable example, /models route, and lines value 81.
2. Update [protocol.default.md](../protocol.default.md) and [protocol.zh.md](../protocol.zh.md) together for v2.2 run_code dispatch classification; remove the Chinese next-version UI promise.
3. Add a bilingual changelog entry and a new package version before any release; decide whether both changelog files belong in npm files.
4. Either reproduce the 24% figure with a named tokenizer or remove it; independently run the current test suite before release.
5. Let PR #19151’s age-gate rerun; current failure requires no resubmission.
