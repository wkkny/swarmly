import { projectFields, projectResolver } from "./project.mjs";
// Claude Code harness: discovery root and log parsing.
//   ~/.claude/projects/**/*.jsonl (or $CLAUDE_CONFIG_DIR/projects), one JSON event per line.
// Only assistant lines with a usage object are calls. A message is logged once per content block,
// so blocks sharing a message id collapse into the most complete one. Prompts, tool results and
// paths are never read into the result.

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

// Historical eligibility: lines written by T3 Code or the VS Code extension (also used by Cursor).
const LEGACY_ENTRYPOINTS = new Set(["t3-code", "claude-vscode"]);

const counter = (v) => Number.isSafeInteger(v) && v >= 0;

// UTC YYYY-MM-DD for an ISO-8601 timestamp, or null. A timestamp without an offset is read as UTC.
function utcDay(ts) {
  if (typeof ts !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(ts);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  let iso = ts.replace(" ", "T");
  if (ts.length > 10) iso = m[4] ? iso.replace(/([+-]\d{2})(\d{2})$/, "$1:$2") : `${iso}Z`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString().slice(0, 10);
}

// Normalized call for one assistant line, null when the line isn't a usage record at all
// (unrelated, synthetic, no usage), or "bad" when it claims usage but the values are unusable.
function toCall(o, resolve) {
  const m = o.message;
  if (!m || typeof m !== "object" || m.usage === undefined || m.usage === null) return null;
  if (m.model === "<synthetic>") return null;
  const u = m.usage;
  const id = m.id ?? o.requestId;
  if (typeof u !== "object" || Array.isArray(u) || typeof id !== "string" || !id) return "bad";
  const day = utcDay(o.timestamp);
  const input = u.input_tokens;
  const output = u.output_tokens;
  const cacheWrite = u.cache_creation_input_tokens ?? 0;
  const cacheRead = u.cache_read_input_tokens ?? 0;
  if (!day || ![input, output, cacheWrite, cacheRead].every(counter)) return "bad";
  const model = m.model === undefined || m.model === null ? "unknown" : m.model;
  if (typeof model !== "string") return "bad";
  return {
    id,
    day,
    provider: "claude",
    ...projectFields(o.cwd, o.timestamp, resolve),
    model,
    input,
    cacheWrite,
    cacheRead,
    output,
    legacy: LEGACY_ENTRYPOINTS.has(o.entrypoint),
  };
}

async function endsWithNewline(file) {
  const fh = await fs.promises.open(file, "r");
  try {
    const { size } = await fh.stat();
    if (!size) return true;
    const buf = Buffer.alloc(1);
    await fh.read(buf, 0, 1, size - 1);
    return buf[0] === 0x0a;
  } finally {
    await fh.close();
  }
}

async function parse(file, onSkip = () => {}, resolve = projectResolver()) {
  const byId = new Map();
  let pendingBad = false; // an unparseable usage line, forgiven only if it is an unfinished last line
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    if (pendingBad) {
      pendingBad = false;
      onSkip();
    }
    // Cheap filter before JSON.parse: only lines carrying usage can be calls.
    if (!line.includes('"usage"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      pendingBad = true;
      continue;
    }
    if (!o || o.type !== "assistant") continue;
    const call = toCall(o, resolve);
    if (call === null) continue;
    if (call === "bad") {
      onSkip();
      continue;
    }
    // Keep the most complete usage for a message.
    // Keep an editor copy available for legacy sync even if a terminal replay is larger.
    const key = JSON.stringify([call.legacy, call.id]);
    const prev = byId.get(key);
    if (!prev || call.output >= prev.output) byId.set(key, call);
  }
  // A last line without a newline is a write in progress; the next scan reparses the grown file.
  if (pendingBad && (await endsWithNewline(file))) onSkip();
  return [...byId.values()];
}

export const adapter = {
  version: 2,
  id: "claude",
  label: "Claude Code",
  root: (env = process.env, home) =>
    path.resolve(env.CLAUDE_CONFIG_DIR ? path.join(env.CLAUDE_CONFIG_DIR, "projects") : path.join(home, ".claude", "projects")),
  parse,
};
