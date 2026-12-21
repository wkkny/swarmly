import { projectFields, projectResolver } from "./project.mjs";
import { createReadStream } from "node:fs";
import path from "node:path";
import readline from "node:readline";

const legacyOrigins = new Set(["T3 Code", "codex_vscode"]);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const usageFields = ["input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens"];

function utcDay(timestamp) {
  if (typeof timestamp !== "string") return null;
  const date = /^\d{4}-\d{2}-\d{2}(?=T|$)/.exec(timestamp)?.[0];
  if (!date) return null;
  const midnight = new Date(date);
  const recorded = new Date(timestamp);
  if (!Number.isFinite(+midnight) || midnight.toISOString().slice(0, 10) !== date || !Number.isFinite(+recorded)) return null;
  if (timestamp !== date && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp)) return null;
  return recorded.toISOString().slice(0, 10);
}

function call(id, timestamp, model, usage, legacy) {
  const day = utcDay(timestamp);
  if (!day || !usage || !usageFields.some((field) => Object.hasOwn(usage, field))) return null;
  const [input, cacheRead, cacheWrite, output] = usageFields.map((field) => (
    Object.hasOwn(usage, field) ? usage[field] : 0
  ));
  if (![input, cacheRead, cacheWrite, output].every(isCount) || cacheWrite > input - cacheRead) return null;
  return { id, day, provider: "codex", model, input: input - cacheRead - cacheWrite, cacheWrite, cacheRead, output, legacy };
}

async function parse(file, onSkip = () => {}, resolve = projectResolver()) {
  const calls = [];
  const unmatched = new Map();
  let hasMeta = false;
  let legacy = false;
  let sessionDir, cwd;
  let model = "unknown";
  let lastTotal = -1;

  function record(entry, modern) {
    const key = JSON.stringify([entry.input + entry.cacheRead + entry.cacheWrite, entry.output]);
    const pending = unmatched.get(key) ?? [];
    if (pending.length && pending[0].modern !== modern) {
      const { index } = pending.shift();
      if (modern) calls[index] = entry;
      return;
    }
    pending.push({ modern, index: calls.length });
    unmatched.set(key, pending);
    calls.push(entry);
  }

  const input = createReadStream(file);
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        if (/"(?:token_usage_record|token_count)"/.test(line)) onSkip();
        continue;
      }
      const payload = event?.payload;
      if (event?.type === "session_meta" && !hasMeta) {
        hasMeta = true;
        sessionDir = cwd = payload?.cwd;
        legacy = legacyOrigins.has(payload?.originator);
        unmatched.clear();
        model = "unknown";
        lastTotal = -1;
      } else if (event?.type === "turn_context") {
        unmatched.clear();
        cwd = payload?.cwd ?? sessionDir;
        model = typeof payload?.model === "string" ? payload.model : model;
      } else if (event?.type === "token_usage_record") {
        const responseId = payload?.response_id;
        const entry = typeof responseId === "string" && responseId
          ? call(`codex:${responseId}`, event.timestamp, typeof payload.model === "string" ? payload.model : model, payload.usage, legacy)
          : null;
        if (entry) record({ ...entry, ...projectFields(cwd, event.timestamp, resolve) }, true);
        else onSkip();
      } else if (event?.type === "event_msg" && payload?.type === "token_count") {
        // Codex also emits rate-limit updates without token usage.
        const info = payload.info;
        if (info == null) continue;
        const total = info.total_token_usage?.total_tokens;
        const entry = isCount(total)
          ? call(`codex:legacy:${event.timestamp}:${total}:${model}`, event.timestamp, model, info.last_token_usage, legacy)
          : null;
        if (!entry) onSkip();
        else if (total !== lastTotal) {
          lastTotal = total;
          record({ ...entry, ...projectFields(cwd, event.timestamp, resolve) }, false);
        }
      }
    }
  } finally {
    lines.close();
    input.destroy();
  }
  return calls;
}

export const adapter = {
  version: 2,
  id: "codex",
  label: "Codex",
  root: (env, home) => path.resolve(env.CODEX_HOME ?? path.join(home, ".codex"), "sessions"),
  // Archiving a thread moves its log here. Keep counting it so totals never drop; a log seen in
  // both places mid-move is deduplicated by call ID.
  extraRoots: (env, home) => [path.resolve(env.CODEX_HOME ?? path.join(home, ".codex"), "archived_sessions")],
  parse,
};
