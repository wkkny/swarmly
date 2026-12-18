// Token usage from supported editors, read from the providers' own logs on disk.
//   Claude: ~/.claude/projects/**/*.jsonl, assistant lines from T3 Code or the VS Code extension
//           (which Cursor also uses)
//   Codex:  ~/.codex/sessions/**/*.jsonl, sessions started by T3 Code or the VS Code extension
// Each model call is counted once (Claude: message id, Codex: response id), so forked or resumed
// sessions that copy earlier history aren't double counted. Results are bucketed by UTC day.
// Parsed files are cached by size and mtime, so later scans only read changed files.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const HOME = os.homedir();
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, "projects") : path.join(HOME, ".claude", "projects");
const CODEX_DIR = path.join(process.env.CODEX_HOME ?? path.join(HOME, ".codex"), "sessions");
const CACHE_VERSION = 3;
// Who wrote a log line: Claude's "entrypoint" and Codex's session "originator".
const CLAUDE_ENTRYPOINTS = new Set(["t3-code", "claude-vscode"]);
const CODEX_ORIGINATORS = new Set(["T3 Code", "codex_vscode"]);

function* walk(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile() && e.name.endsWith(".jsonl")) yield p;
  }
}

async function* lines(file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) if (line) yield line;
}

const day = (ts) => (typeof ts === "string" && ts.length >= 10 ? ts.slice(0, 10) : null);

// Entry: [id, day, provider, model, input, cacheWrite, cacheRead, output]
async function parseClaude(file) {
  const byId = new Map();
  for await (const line of lines(file)) {
    // Cheap filter before JSON.parse: only editor assistant turns carry usage we count.
    if (!line.includes('"usage"') || !(line.includes('"t3-code"') || line.includes('"claude-vscode"'))) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.type !== "assistant" || !CLAUDE_ENTRYPOINTS.has(o.entrypoint)) continue;
    const m = o.message ?? {};
    const u = m.usage;
    const id = m.id ?? o.requestId;
    if (!u || !id || m.model === "<synthetic>") continue;
    const entry = [
      `claude:${id}`,
      day(o.timestamp),
      "claude",
      m.model ?? "unknown",
      u.input_tokens ?? 0,
      u.cache_creation_input_tokens ?? 0,
      u.cache_read_input_tokens ?? 0,
      u.output_tokens ?? 0,
    ];
    // A message is logged once per content block; keep the most complete usage.
    const prev = byId.get(entry[0]);
    if (!prev || entry[7] >= prev[7]) byId.set(entry[0], entry);
  }
  return [...byId.values()].filter((e) => e[1]);
}

async function parseCodex(file) {
  const out = [];
  // A turn can contain both representations of a call. Pair them one-to-one
  // using the input and output counts shared by both log formats.
  const unmatched = new Map();
  function record(entry, modern) {
    if (!entry[1]) return;
    const key = JSON.stringify([entry[4] + entry[5] + entry[6], entry[7]]);
    const pending = unmatched.get(key) ?? [];
    if (pending.length && pending[0].modern !== modern) {
      const { index } = pending.shift();
      if (modern) out[index] = entry;
      return;
    }
    pending.push({ modern, index: out.length });
    unmatched.set(key, pending);
    out.push(entry);
  }
  let fromEditor = null;
  let model = "unknown";
  let lastTotal = -1;
  for await (const line of lines(file)) {
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (fromEditor === null) {
      if (o.type !== "session_meta") continue;
      fromEditor = CODEX_ORIGINATORS.has(o.payload?.originator);
      if (!fromEditor) return [];
      continue;
    }
    if (o.type === "turn_context") {
      unmatched.clear();
      model = o.payload?.model ?? model;
    }
    if (o.type === "token_usage_record") {
      const p = o.payload ?? {};
      if (p.usage && p.response_id) record(codexEntry(`codex:${p.response_id}`, o.timestamp, p.model ?? model, p.usage), true);
    } else if (o.type === "event_msg" && o.payload?.type === "token_count") {
      // Older logs have no token_usage_record; count each new total once.
      const info = o.payload.info;
      const total = info?.total_token_usage?.total_tokens;
      if (info?.last_token_usage && total !== lastTotal) {
        lastTotal = total;
        // Forks copy the event timestamp and cumulative count into a new file.
        const id = `codex:legacy:${o.timestamp}:${total}:${model}`;
        record(codexEntry(id, o.timestamp, model, info.last_token_usage), false);
      }
    }
  }
  return out;
}

function codexEntry(id, ts, model, u) {
  const cached = u.cached_input_tokens ?? 0;
  const write = u.cache_write_input_tokens ?? 0;
  const input = Math.max(0, (u.input_tokens ?? 0) - cached - write);
  return [id, day(ts), "codex", model, input, write, cached, u.output_tokens ?? 0];
}

export async function scanUsage({ cacheFile } = {}) {
  let cache = { v: CACHE_VERSION, files: {} };
  if (cacheFile) {
    try {
      const c = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
      if (c.v === CACHE_VERSION) cache = c;
    } catch {}
  }
  const files = {};
  const sources = [
    [CLAUDE_DIR, parseClaude],
    [CODEX_DIR, parseCodex],
  ];
  for (const [dir, parse] of sources) {
    for (const file of walk(dir)) {
      let st;
      try {
        st = fs.statSync(file);
      } catch {
        continue;
      }
      const sig = `${st.size}:${st.mtimeMs}`;
      const hit = cache.files[file];
      files[file] = hit?.sig === sig ? hit : { sig, entries: await parse(file) };
    }
  }
  if (cacheFile) {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify({ v: CACHE_VERSION, files }));
  }

  // Merge across files, counting each model call once.
  const seen = new Set();
  const days = {}; // day → "provider|model" → totals
  for (const { entries } of Object.values(files)) {
    for (const [id, d, provider, model, input, cacheWrite, cacheRead, output] of entries) {
      if (seen.has(id)) continue;
      seen.add(id);
      const key = `${provider}|${model}`;
      const t = ((days[d] ??= {})[key] ??= { provider, model, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, calls: 0 });
      t.input += input;
      t.cacheWrite += cacheWrite;
      t.cacheRead += cacheRead;
      t.output += output;
      t.calls += 1;
    }
  }
  return Object.entries(days)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([d, models]) => Object.values(models).map((t) => ({ day: d, ...t })));
}

export const totalTokens = (r) => r.input + r.cacheWrite + r.cacheRead + r.output;

// CLI: `swarmly-discord usage` (or node src/usage.mjs) prints your totals.
if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
  const { DATA_DIR } = await import("./paths.mjs");
  const rows = await scanUsage({ cacheFile: path.join(DATA_DIR, "cache", "usage.json") });
  const fmt = (n) => n.toLocaleString("en-US");
  const byDay = {};
  const byModel = {};
  for (const r of rows) {
    const d = (byDay[r.day] ??= { total: 0, output: 0, calls: 0 });
    d.total += totalTokens(r);
    d.output += r.output;
    d.calls += r.calls;
    byModel[r.model] = (byModel[r.model] ?? 0) + totalTokens(r);
  }
  console.log("Last 14 days (UTC)       tokens      output   calls");
  for (const [d, v] of Object.entries(byDay).slice(-14)) {
    console.log(`${d}  ${fmt(v.total).padStart(18)}  ${fmt(v.output).padStart(10)}  ${String(v.calls).padStart(6)}`);
  }
  console.log("\nBy model");
  for (const [m, t] of Object.entries(byModel).sort((a, b) => b[1] - a[1])) console.log(`  ${m.padEnd(28)} ${fmt(t).padStart(16)}`);
  console.log(`\nAll time: ${fmt(rows.reduce((s, r) => s + totalTokens(r), 0))} tokens through your editors (Claude + Codex, including cached input)`);
}
