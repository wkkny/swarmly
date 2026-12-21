# Swarmly 0.2 · Harness-first usage

Implementation brief for parallel contributors. Proposed release scope and defaults, pending product review. The coordinator owns this document and records contract changes here before consumers adopt them.

## Outcome

A user who runs Claude Code or Codex from a terminal can see accurate local totals with no editor, Discord, account, network, or background service. Opening an editor can enrich presence. It must never determine whether a call counts locally. Count recorded usage only. Distinguish missing logs from a measured zero.

The first release covers both existing parsers, local reporting, source controls, optional sharing and compatible editor presence. Keep the package name, commands, data directory, supported runtimes and dependency-free root package. No automatic publishing, production migrations or changes to a developer's installed service during implementation.

## Parallel work map

**Four active agents maximum, including coordinator H.** A–H are workstreams. Each worker owns one workstream at a time. Reviews, retries and background tasks count toward the cap. Only H delegates. Finish or cancel a task before reusing its slot.

| Slot | Wave 1 | Wave 2 |
|---|---|---|
| 1 | H freezes contracts and writes integration fixtures | H verifies G, then runs integration and release checks |
| 2 | A builds the scanner | D integrates settings and sync |
| 3 | B builds Claude support | E builds the CLI |
| 4 | C builds Codex support | F builds web settings |

H handles G directly in slot 1 while D–F work. For model selection, Opus, Sonnet and GPT-6.2 Sol (`gpt-6.2-sol`) are available options. If an explicitly requested model is unavailable, report that before changing the assignment.

Assign one owner per row. Use separate branches from a shared baseline that includes the interactive menu and its tests. The coordinator must include uncommitted menu work in that baseline before creating isolated checkouts. In a shared checkout only edit listed paths. Use temporary homes, synthetic logs, mock endpoints and distinct ports. Never run setup, stop or uninstall against a real profile.

| ID | Exclusive files | Deliverable | Integration dependency |
|---|---|---|---|
| A | src/usage.mjs, src/usage/**, src/harnesses/registry.mjs, test/usage*.test.mjs | Registry, scan, cache, aggregation, compatibility exports and usage report | B and C for final wiring |
| B | src/harnesses/claude.mjs, test/claude*.test.mjs | Claude discovery, parsing and fixtures | None |
| C | src/harnesses/codex.mjs, test/codex*.test.mjs | Codex discovery, parsing and fixtures | None |
| D | src/daemon.mjs, src/settings.mjs, src/presence.mjs, test/daemon*.test.mjs | Settings migration, local API, consent enforcement, sync and presence | A for live scan |
| E | bin/cli.mjs, src/menu.mjs, test/menu.test.mjs, test/cli*.test.mjs | Terminal dashboard, onboarding and controls | A and D |
| F | web/**, test/web*.test.mjs | Local settings page, source states and sharing disclosure | D |
| G | site/** | Verify API compatibility, retry behavior and public copy | D for end-to-end verification |
| H | README.md, docs/**, package.json, test/editors.test.mjs, test/regression.test.mjs, test/integration*.test.mjs | Coordinator, cross-component fixtures, migration checks and release notes | All for release |

1. H freezes this contract and captures current regression expectations. B and C extract from baseline src/usage.mjs without editing it. A keeps the old path working until both imports resolve.
2. Run A, B and C against synthetic inputs while H writes black-box cases. Integrate B and C, then A. Require passing adapter, cache and legacy parity tests before wave 2.
3. Start D, E and F while H takes G. E and F use mocked HTTP until D lands. Integrate D, then E and F. H finishes G before running the full matrix. Do not silently alter another owner's contract or disable a failing test.
4. Each handoff reports changed files, exported interfaces, commands and results, unresolved risks and any required merge order. H reconciles conflicts and records deferred items. No version bump until release approval.

## Shared contracts

### Local adapters and accounting

Each adapter exports a named `adapter` with `id` ("claude" or "codex"), `label`, `root(env, home)` returning an absolute directory, and async `parse(file, onSkip = () => {})` returning an array of normalized calls. Invoke onSkip() once per malformed usage record. Registry exports `adapters` in Claude, Codex order. A owns recursive JSONL discovery, file signatures and read errors. B and C own line parsing. Resolve roots at scan time.

- Claude uses CLAUDE_CONFIG_DIR or ~/.claude, then projects/. Codex uses CODEX_HOME or ~/.codex, then sessions/. Read only the configured trees. Skip symlinks, credentials and unrelated files. No binary or process detection required.
- Accept valid records from terminal, extension, desktop, automation and unknown or absent launch metadata. Mark historical eligibility separately. Claude legacy means entrypoint t3-code or claude-vscode. Codex legacy means originator T3 Code or codex_vscode. Preserve baseline session boundaries.
- A call has the following shape. The ID is stable across copied history, local only, and independent of filename. Provider is the existing wire identifier for the harness. Model vendor is not a new grouping key.

~~~json
{"id":"call-1","day":"2026-12-21","provider":"codex","model":"example","input":70,"cacheWrite":0,"cacheRead":30,"output":20,"legacy":false}
~~~

- Day is UTC YYYY-MM-DD from the recorded timestamp. Counters are nonnegative safe integers. Reject impossible values, invalid dates and records without usage. Preserve existing model fallback. Missing optional cache counts mean zero. Use disjoint buckets. For Codex, 100 input including 30 cached and 20 output including reasoning totals 120. For Claude, 100 uncached input plus 30 cache reads, 10 cache writes and 20 output totals 160. Never add reasoning twice or sum cumulative snapshots as individual calls.
- B preserves streamed message collapse and prefers the most complete final usage. C preserves modern/legacy one-to-one matching within a turn, repeated equal-sized distinct calls and fork deduplication. Keep existing fallback identity rules for older formats. Never deduplicate by token counts alone.
- Filter by requested scope before cross-file deduplication. Deduplicate by (provider, id). Prefer greater output, then greater total, then stable file order. Distinct harnesses remain separate. Sort rows by day, provider, model. One row per group, with id and legacy removed and calls added. Count each accepted call once.

### Scanner and cache

A exports from src/usage.mjs

- `scanReport({cacheFile, enabled, scope} = {}) → Promise<{rows, sources}>`. Defaults are no disk cache, both IDs, scope "all". Scope "legacy" includes only historical matches. Empty enabled array scans nothing. Reject unknown IDs or scopes.
- `scanUsage(options)` returns only report.rows. Preserve `totalTokens(row)`. D always supplies scope explicitly. E uses the report directly for offline usage. Keep direct execution of src/usage.mjs working.
- Each source is `{id, label, state, skipped}`. States are disabled, missing, empty, ready, error. Disabled means no filesystem access. Missing means absent root. Empty means a readable tree without accepted calls. Count malformed usage records in skipped, ignore unrelated event types. A read failure marks error even when partial totals exist. Treat malformed usage records as partial too and withhold that source from upload until a clean scan. Surface partial results locally and skip upload for affected sources.
- Invalidate v3 cache. Store normalized calls with legacy flag, provider, file signature and parser version locally. Never cache raw lines, prompts, tool results or credentials. Filter after cache lookup to prevent scope leakage. Drop deleted files from the cache, but keep their calls in the local usage history (`~/.swarmly/usage.sqlite`, see `src/usage/ledger.mjs`) so totals never drop when a harness prunes its logs. Retry failed reads, tolerate corrupt cache and incomplete trailing lines, and reparse appended files. Use private permissions and atomic replacement with unique temporary files. A cache write failure must not discard computed results.

### Local settings and API

D exposes shared `readUsageSettings()` in src/settings.mjs for E's offline reads. Use the existing settings location and preserve unrelated fields. Add the following under settings.usage. This example is the migration default for an already linked account.

~~~json
{"enabled":["claude","codex"],"sharing":"legacy","shared":["claude","codex"]}
~~~

- New or unlinked accounts default to both enabled locally, sharing "off", shared []. Existing linked accounts retain legacy uploads only. On first upgrade, persist the migration default before starting any sync. If migration cannot be persisted, keep uploads off and report the error. Never infer expanded consent from a token, upgrade, join or manual sync. Unknown persisted sharing values fail closed. A future adapter requires explicit enablement and sharing.
- GET /api/status stays backward compatible and includes settings.usage. Add GET /api/usage returning the local all-scope report for enabled sources. Coalesce overlapping scans. Do not block status or Discord updates on a full scan. Return no IDs of individual calls, paths or raw errors.
- Extend existing same-origin PUT /api/settings with an optional complete usage object. Missing usage preserves it. Validate unique known IDs, shared subset of enabled, sharing off with no shared IDs, legacy or all with at least one shared ID. Reject invalid changes with 400 and no partial write. Return 200 on success. Clients refetch status. Require explicit user confirmation in both interfaces before switching to all or expanding shared sources. Show source names and historical window. Disabling a source removes it from shared. Removing the last shared source switches sharing off.
- D rechecks the linked account and settings revision after scanning and before every batch. Cancel pending work on logout or consent change. Serialize syncs, never upload when off, and clear consent after successful unlink. Preserve failed deletion retry. No network activity from local usage reporting. Keep existing editor presence and privacy controls unchanged for this release.

### Leaderboard compatibility

G verifies site/src/app/api/usage/route.ts and site/scripts/schema.sql before changing anything. Follow site/AGENTS.md. Keep current POST /api/usage body and provider allowlist. D constructs rows by explicit field selection.

~~~json
{"rows":[{"day":"2026-12-21","provider":"codex","model":"example","input":70,"cacheWrite":0,"cacheRead":30,"output":20,"calls":1}]}
~~~

- Upload complete eligible daily aggregates, never incremental deltas. Preserve inclusive UTC today −800 through today +1, 3,000 rows per request and server validation limits. Retry using the same complete keys. Mark success only after all batches succeed. Report partial failures without leaking request contents.
- v0.2 clients send a random per-computer `device` ID with their daily totals; the server stores them in `device_days`, where a row can grow but never shrink, and rankings use the larger of the sum over a user's computers and the pre-v0.2 `usage_days` row for each (day, provider, model). Without `device`, the server replaces matching (user, day, provider, model) rows. Omission does not delete rows. Disabling sharing stops future uploads and leaves prior data intact. Explain this near controls and point to existing account deletion. Never zero omitted keys or blindly add a backfill to existing totals.
- Expanded sharing can replace historical scores. Present this before opt-in. Returning to legacy can replace matching keys with lower totals while leaving others unchanged. Offer off or all to new users and retain legacy only for migrated users until they switch. Reject re-entry into legacy after leaving it. While in legacy, allow only removal of shared IDs or an explicit transition to off or all.
- Existing last-writer behavior cannot combine machines reliably. Document single-machine scope. Defer multi-device reconciliation, score verification and new provider IDs to separate server designs. No public per-harness breakdown without a separate visibility decision.

## User flows

E and F use the same labels and settings semantics. Show source state, usage today, week starting Monday UTC, calendar month and all time, split by harness and model. Derive all totals from report rows. Label partial or missing data. Never present sample totals as real. Explain cache inclusion and UTC boundaries.

- Bare interactive command opens the menu. Usage works before setup and returns to the menu. Direct usage prints a report and exits. Keep existing commands, non-TTY setup behavior, keyboard cancellation, terminal restoration and NO_COLOR. Settings writes require the running daemon. When offline, explain how to start it without silently installing anything.
- Setup succeeds without an editor or Discord. Show optional presence and leaderboard setup separately. Preserve stop and uninstall confirmation. Never enable expanded sync during onboarding by default.
- Web settings keep existing presence and account controls. Show sharing scope separately from local tracking, confirm historical sharing, disable duplicate submissions and recover from failed saves. Preserve keyboard navigation and accessible labels. Avoid exposing project names in reports.

## Acceptance matrix

| Owner | Scenario | Required result |
|---|---|---|
| B, C | Same synthetic source with known, terminal and missing origins | All counts valid calls, legacy matches baseline exactly |
| A | Example calls above plus a copied Codex file | Two calls, 280 tokens, unchanged on warm scan |
| A | v3, corrupt, appended, truncated and deleted files, disabled root | Cold and warm totals agree, no disabled reads or stale rows |
| D | Existing link upgrades, manual sync, explicit all, revoke mid-batch | Legacy only before opt-in, no later batches after revocation |
| D, G | Retry after partial success, omitted source, invalid row | No inflation, prior omitted rows retained, invalid request rejected |
| E, F | No service, no logs, unreadable source, failed save, empty selection | Actionable states, no fabricated totals or silent opt-in |
| H | Terminal-only fixture, no network, editor or Discord | CLI works, UTC boundaries and model sums reconcile |
| H | Seed prompts, paths and secrets as canaries | Absent from HTTP payloads, report output and diagnostic logs |
| H | Existing installations and regression suite | Editor detection, fork handling, CLI registration and deletion retry still pass |

H replaces the editor-only usage assertion with separate all and legacy expectations. Keep the original positive assertions. Run root `node --test` and `git diff --check`. In site run `pnpm test` and `pnpm lint`, plus `pnpm build` for changed application code. Record unavailable environments and failed checks. Verify a disposable terminal session and local settings flow against a mock server. Use no real account or production database.

## Rollout and follow-up

Land compatible server checks first, then local implementation and migration together. Test upgrade with copies of synthetic old settings and cache. Rollback restores prior settings from the test snapshot and rebuilds cache. A client downgrade cannot undo published scores. Document this before release.

Next milestones require separate briefs. Verify OpenCode and Gemini storage, identifiers, cache accounting and licensing of fixtures before adding adapters. Evaluate Pi afterward. Design harness presence using fresh activity signals with idle expiry and explicit privacy controls. Historical log timestamps alone must not cause a live Discord status. Plan public breakdowns and multi-device reconciliation before widening server scope.
