// Token usage from Claude Code and Codex, read from the harnesses' own logs on disk.
//   Claude: $CLAUDE_CONFIG_DIR or ~/.claude, then projects/**/*.jsonl
//   Codex:  $CODEX_HOME or ~/.codex, then sessions/**/*.jsonl
// Each model call is counted once per (provider, id), so forked or resumed sessions that copy
// earlier history aren't double counted. Calls are bucketed by UTC day. Parsed files are cached
// by signature, so later scans only read changed files. See src/usage/scan.mjs.

import path from "node:path";
import { pathToFileURL } from "node:url";
import { scanReport, totalTokens } from "./usage/scan.mjs";

export { scanReport, scanUsage, totalTokens } from "./usage/scan.mjs";

const STATE_TEXT = {
  disabled: "turned off",
  missing: "no logs found",
  empty: "no usage recorded",
  ready: "ok",
  error: "could not read every log, totals may be partial",
};

// Plain-text report for `swarmly-discord usage` and `node src/usage.mjs`.
export function formatReport({ rows, sources }, { days = 14 } = {}) {
  const fmt = (n) => n.toLocaleString("en-US");
  const out = [];
  for (const s of sources) {
    const skipped = s.skipped ? `, ${fmt(s.skipped)} malformed usage record${s.skipped === 1 ? "" : "s"} skipped` : "";
    out.push(`${s.label}: ${STATE_TEXT[s.state] ?? s.state}${skipped}`);
  }
  const byDay = {};
  const byModel = Object.create(null);
  for (const r of rows) {
    const d = (byDay[r.day] ??= { total: 0, output: 0, calls: 0 });
    d.total += totalTokens(r);
    d.output += r.output;
    d.calls += r.calls;
    byModel[r.model] = (byModel[r.model] ?? 0) + totalTokens(r);
  }
  out.push("", `Last ${days} days (UTC)       tokens      output   calls`);
  for (const [d, v] of Object.entries(byDay).slice(-days)) {
    out.push(`${d}  ${fmt(v.total).padStart(18)}  ${fmt(v.output).padStart(10)}  ${String(v.calls).padStart(6)}`);
  }
  out.push("", "By model");
  for (const [m, t] of Object.entries(byModel).sort((a, b) => b[1] - a[1])) out.push(`  ${m.padEnd(28)} ${fmt(t).padStart(16)}`);
  out.push("", `All time: ${fmt(rows.reduce((s, r) => s + totalTokens(r), 0))} tokens (recorded usage, including cached input)`);
  return out.join("\n");
}

// CLI: `swarmly-discord usage` (or node src/usage.mjs) prints your totals.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { DATA_DIR } = await import("./paths.mjs");
  const { readUsageSettings } = await import("./settings.mjs");
  const report = await scanReport({ enabled: readUsageSettings().enabled, cacheFile: path.join(DATA_DIR, "cache", "usage.json"), ledgerFile: path.join(DATA_DIR, "usage.sqlite"), scope: "all" });
  console.log(formatReport(report));
}
