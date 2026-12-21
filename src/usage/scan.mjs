// Scanner: discovers JSONL logs under each enabled adapter's root, parses changed files through
// the adapter, caches normalized calls, then filters, deduplicates and aggregates them.
// Adapters own line parsing: async parse(file, onSkip) returns normalized calls and calls
// onSkip() once per malformed usage record. A throw from parse marks a read failure.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { projectResolver } from "../harnesses/project.mjs";
import { adapters as registry } from "../harnesses/registry.mjs";
import { remember } from "./ledger.mjs";

export const CACHE_VERSION = 7;
const SCOPES = new Set(["all", "legacy"]);
const COUNTERS = ["input", "cacheWrite", "cacheRead", "output"];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const validDay = (d) => typeof d === "string" && DAY.test(d) && Number.isFinite(Date.parse(d)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const text = (s) => typeof s === "string" && s.length > 0;

// Normalize one adapter call, or return null when it is impossible.
function normalize(c) {
  if (!c || typeof c !== "object" || !text(c.id) || !text(c.provider) || !text(c.model) || !validDay(c.day)) return null;
  if (!c.model.trim() || c.model.length > 100 || /[\p{Cc}\p{Cs}]/u.test(c.model)) return null;
  if (!COUNTERS.every((k) => Number.isSafeInteger(c[k]) && c[k] >= 0)) return null;
  const { id, day, provider, model, input, cacheWrite, cacheRead, output } = c;
  const project = text(c.project) && !/[\/\\\p{Cc}\p{Cf}]/u.test(c.project) ? c.project : null;
  const projectId = project && /^[0-9a-f]{24}$/.test(c.projectId) ? c.projectId : null;
  const alias = /^[0-9a-f]{24}$/.test(c.alias) ? c.alias : null;
  const at = Number.isSafeInteger(c.at) ? c.at : 0;
  return { id, day, provider, model, input, cacheWrite, cacheRead, output, legacy: c.legacy === true, project, projectId, alias, unavailable: c.unavailable === true, suggested: c.suggested === true, at };
}

export const totalTokens = (r) => r.input + r.cacheWrite + r.cacheRead + r.output;

// Cache entries hold normalized calls only: [id, day, provider, model, input, cacheWrite, cacheRead, output, legacy, project, at, projectId, suggested, alias, unavailable].
const pack = (c) => [c.id, c.day, c.provider, c.model, c.input, c.cacheWrite, c.cacheRead, c.output, c.legacy ? 1 : 0, c.project, c.at, c.projectId, c.suggested, c.alias, c.unavailable];
function unpack(entry, provider) {
  if (!entry || typeof entry.sig !== "string" || !Array.isArray(entry.calls) || !Number.isSafeInteger(entry.skipped) || entry.skipped < 0) return null;
  const calls = [];
  for (const a of entry.calls) {
    if (!Array.isArray(a) || a.length !== 15 || a[2] !== provider || ![0, 1].includes(a[8])) return null;
    const c = normalize({ id: a[0], day: a[1], provider: a[2], model: a[3], input: a[4], cacheWrite: a[5], cacheRead: a[6], output: a[7], legacy: a[8] === 1, project: a[9], at: a[10], projectId: a[11], suggested: a[12], alias: a[13], unavailable: a[14] });
    if (!c) return null;
    calls.push(c);
  }
  return calls;
}

function readCache(file) {
  if (!file) return {};
  try {
    const c = JSON.parse(fs.readFileSync(file, "utf8"));
    if (c?.v === CACHE_VERSION && c.files && typeof c.files === "object" && !Array.isArray(c.files)) return c.files;
  } catch {}
  return {};
}

function writeCache(file, files) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify({ v: CACHE_VERSION, files }), { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.unlinkSync(tmp);
    } catch {}
  }
}

// Recursive JSONL discovery. Symlinks and non-JSONL files are skipped. Returns sorted paths.
async function discover(root) {
  const files = [];
  let failed = false;
  async function walk(dir) {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (e) {
      if (e.code !== "ENOENT") failed = true;
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile() && e.name.endsWith(".jsonl")) files.push(p);
    }
  }
  await walk(root);
  return { files, failed };
}

async function scanSource(adapter, ctx) {
  const source = { id: adapter.id, label: adapter.label, state: "ready", skipped: 0 };
  const calls = [];
  let roots;
  try {
    // The main root, then optional sibling folders such as Codex's archived sessions.
    roots = [adapter.root(ctx.env, ctx.home), ...(adapter.extraRoots?.(ctx.env, ctx.home) ?? [])].map((r) => path.resolve(r));
  } catch {
    return { source: { ...source, state: "error" }, calls };
  }
  const files = [];
  let error = false;
  let found = 0;
  for (const root of roots) {
    let st;
    try {
      st = await fs.promises.lstat(root);
    } catch (e) {
      if (e.code !== "ENOENT" && e.code !== "ENOTDIR") error = true;
      continue;
    }
    if (!st.isDirectory()) {
      error = true;
      continue;
    }
    found++;
    const more = await discover(root);
    files.push(...more.files);
    error ||= more.failed;
  }
  if (!found) return { source: { ...source, state: error ? "error" : "missing" }, calls };
  const parser = String(adapter.version ?? 0);
  for (const file of files) {
    const key = `${adapter.id}\0${file}`;
    let fst;
    try {
      fst = await fs.promises.stat(file);
    } catch (e) {
      if (e.code !== "ENOENT") error = true; // ENOENT: deleted mid-scan
      continue;
    }
    const sig = `${parser}:${fst.size}:${fst.mtimeMs}:${fst.ino}`;
    const hit = ctx.cache[key];
    let fileCalls = hit?.sig === sig ? unpack(hit, adapter.id) : null;
    let skipped = fileCalls ? hit.skipped : 0;
    if (!fileCalls) {
      ctx.dirty = true;
      skipped = 0;
      let parsed;
      try {
        parsed = await adapter.parse(file, () => void skipped++, ctx.resolveProject);
        if (!Array.isArray(parsed)) throw new TypeError("parse must return an array");
      } catch {
        error = true; // Not cached, so the next scan retries it.
        continue;
      }
      fileCalls = [];
      for (const raw of parsed) {
        const c = normalize(raw);
        if (c?.provider === adapter.id) fileCalls.push(c);
        else skipped++;
      }
    }
    ctx.next[key] = { sig, calls: fileCalls.map(pack), skipped };
    source.skipped += skipped;
    for (const call of fileCalls) calls.push(call);
  }
  if (error) source.state = "error";
  return { source, calls };
}

// Merge accepted calls: one per (provider, id), preferring greater output, then greater total,
// then earlier file order. Rows are sorted by day, provider, model.
export function aggregate(calls, projects) {
  const best = new Map();
  for (const c of calls) {
    const key = `${c.provider}\0${c.id}`;
    const prev = best.get(key);
    if (!prev || c.output > prev.output || (c.output === prev.output && totalTokens(c) > totalTokens(prev))) best.set(key, c);
  }
  const groups = new Map();
  const local = new Map();
  for (const c of best.values()) {
    const key = `${c.day}\0${c.provider}\0${c.model}`;
    const r = groups.get(key) ?? { day: c.day, provider: c.provider, model: c.model, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, calls: 0 };
    for (const k of COUNTERS) r[k] += c[k];
    r.calls++;
    groups.set(key, r);
    if (projects && c.project) {
      const { day, provider, project, projectId, suggested, alias, unavailable, at } = c;
      const k = JSON.stringify([day, provider, projectId, alias]);
      const p = local.get(k) ?? { day, provider, project, projectId, suggested, alias, unavailable, at: 0, tokens: 0 };
      p.tokens += totalTokens(c);
      p.at = Math.max(p.at, at);
      local.set(k, p);
    }
  }
  if (projects) for (const p of local.values()) projects.push(p);
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return [...groups.values()].sort((a, b) => cmp(a.day, b.day) || cmp(a.provider, b.provider) || cmp(a.model, b.model));
}

// `adapters`, `env` and `home` are test hooks; production callers omit them.
// `ledgerFile` keeps calls whose logs were deleted (see ledger.mjs); without it only current logs count.
export async function scanReport({ cacheFile, ledgerFile, enabled, scope = "all", adapters = registry, env = process.env, home = os.homedir() } = {}) {
  if (!SCOPES.has(scope)) throw new RangeError(`Unknown usage scope: ${scope}`);
  const known = new Set(adapters.map((a) => a.id));
  const on = new Set(enabled ?? known);
  if (enabled !== undefined && !Array.isArray(enabled)) throw new TypeError("enabled must be an array of source IDs");
  for (const id of on) if (!known.has(id)) throw new RangeError(`Unknown usage source: ${id}`);

  const cache = readCache(cacheFile);
  const ctx = { env, home, cache, resolveProject: projectResolver(home), next: {}, dirty: false };
  const sources = [];
  let calls = [];
  for (const adapter of adapters) {
    if (!on.has(adapter.id)) {
      sources.push({ id: adapter.id, label: adapter.label, state: "disabled", skipped: 0 });
      // Keep a disabled source's cache untouched without reading its tree.
      for (const [key, value] of Object.entries(cache)) if (key.startsWith(`${adapter.id}\0`)) ctx.next[key] = value;
      continue;
    }
    const result = await scanSource(adapter, ctx);
    let known = result.calls;
    if (ledgerFile) {
      try {
        known = remember(ledgerFile, adapter.id, result.calls, normalize);
      } catch {
        // History unavailable (locked or damaged): report what the logs hold now.
      }
    }
    const inScope = scope === "legacy" ? known.filter((c) => c.legacy) : known;
    if (result.source.state === "ready" && inScope.length === 0) result.source.state = "empty";
    sources.push(result.source);
    calls = calls.concat(inScope);
  }
  if (cacheFile && (ctx.dirty || Object.keys(ctx.next).length !== Object.keys(cache).length)) writeCache(cacheFile, ctx.next);
  const projects = [];
  return { rows: aggregate(calls, projects), sources, projects };
}

export async function scanUsage(options) {
  return (await scanReport(options)).rows;
}
