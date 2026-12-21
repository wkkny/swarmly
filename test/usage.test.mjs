import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { scanReport, scanUsage, totalTokens, aggregate } = await import(pathToFileURL(path.resolve("src/usage/scan.mjs")).href);
const usage = await import(pathToFileURL(path.resolve("src/usage.mjs")).href);

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarmly-usage-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Synthetic adapter: each line is a normalized call, or {"bad":1} for a malformed usage record.
// Other keys (prompt canaries) are ignored. Lines that fail to parse are malformed too.
function fake(id, rootDir, { version = 1, onParse = () => {} } = {}) {
  const parsed = [];
  return {
    parsed,
    adapter: {
      id,
      label: id === "claude" ? "Claude Code" : "Codex",
      version,
      root: (env) => path.join(env[`${id.toUpperCase()}_ROOT`] ?? rootDir, id),
      async parse(file, onSkip = () => {}) {
        parsed.push(file);
        onParse(file);
        const out = [];
        for (const line of fs.readFileSync(file, "utf8").split("\n")) {
          if (!line) continue;
          let o;
          try {
            o = JSON.parse(line);
          } catch {
            onSkip();
            continue;
          }
          if (o.bad) onSkip();
          else if (o.id) out.push({ id: o.id, day: o.day, provider: id, model: o.model, input: o.input, cacheWrite: o.cacheWrite ?? 0, cacheRead: o.cacheRead ?? 0, output: o.output, legacy: o.legacy ?? false });
        }
        return out;
      },
    },
  };
}

function setup(t, opts = {}) {
  const dir = tmp(t);
  const claude = fake("claude", dir, opts.claude);
  const codex = fake("codex", dir, opts.codex);
  const write = (id, rel, calls) => {
    const p = path.join(dir, id, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, calls.map((c) => (typeof c === "string" ? c : JSON.stringify(c))).join("\n") + "\n");
    return p;
  };
  const scan = (o = {}) => scanReport({ adapters: [claude.adapter, codex.adapter], env: {}, home: dir, ...o });
  return { dir, claude, codex, write, scan, cacheFile: path.join(dir, "data", "cache", "usage.json") };
}

const codexCall = { id: "call-1", day: "2026-12-21", model: "example", input: 70, cacheWrite: 0, cacheRead: 30, output: 20, prompt: "CANARY-PROMPT" };
const claudeCall = { id: "msg-1", day: "2026-12-21", model: "sonnet", input: 100, cacheWrite: 10, cacheRead: 30, output: 20, legacy: true };

test("example calls plus a copied Codex file count two calls, 280 tokens, unchanged when warm", async (t) => {
  const f = setup(t);
  f.write("claude", "p/s.jsonl", [claudeCall]);
  f.write("codex", "2026/12/21/a.jsonl", [codexCall]);
  f.write("codex", "2026/12/21/copy.jsonl", [codexCall]);
  const cold = await f.scan({ cacheFile: f.cacheFile });
  const sum = (r) => r.rows.reduce((s, x) => s + totalTokens(x), 0);
  assert.equal(sum(cold), 280);
  assert.equal(cold.rows.reduce((s, r) => s + r.calls, 0), 2);
  assert.deepEqual(cold.rows[1], { day: "2026-12-21", provider: "codex", model: "example", input: 70, cacheWrite: 0, cacheRead: 30, output: 20, calls: 1 });
  assert.deepEqual(cold.sources, [
    { id: "claude", label: "Claude Code", state: "ready", skipped: 0 },
    { id: "codex", label: "Codex", state: "ready", skipped: 0 },
  ]);
  const parses = f.codex.parsed.length;
  const warm = await f.scan({ cacheFile: f.cacheFile });
  assert.deepEqual(warm, cold);
  assert.equal(f.codex.parsed.length, parses, "warm scan reads no unchanged files");
  const raw = fs.readFileSync(f.cacheFile, "utf8");
  assert.doesNotMatch(raw, /CANARY/);
  assert.equal(JSON.parse(raw).v, 7);
  if (process.platform !== "win32") assert.equal(fs.statSync(f.cacheFile).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(f.cacheFile)), ["usage.json"], "no temporary files left");
  assert.deepEqual(await scanUsage({ adapters: [f.claude.adapter, f.codex.adapter], env: {}, home: f.dir }), cold.rows);
});

test("scope filters before deduplication, which prefers output, then total, then file order", async (t) => {
  const f = setup(t);
  const base = { day: "2026-12-20", model: "m", input: 1, output: 1 };
  f.write("codex", "a.jsonl", [{ ...base, id: "x", legacy: true }, { ...base, id: "y", input: 5 }, { ...base, id: "z", model: "first" }]);
  f.write("codex", "b.jsonl", [{ ...base, id: "x", output: 9 }, { ...base, id: "y", input: 9 }, { ...base, id: "z", model: "second" }]);
  f.write("claude", "c.jsonl", [{ ...base, id: "x", legacy: true }]);
  const all = await f.scan();
  const codex = all.rows.filter((r) => r.provider === "codex");
  assert.deepEqual(codex.map((r) => [r.model, r.calls, r.input, r.output]), [["first", 1, 1, 1], ["m", 2, 10, 10]]);
  assert.equal(all.rows.find((r) => r.provider === "claude").calls, 1, "distinct harnesses stay separate");
  const legacy = await f.scan({ scope: "legacy" });
  assert.deepEqual(legacy.rows.map((r) => [r.provider, r.calls, r.output]), [["claude", 1, 1], ["codex", 1, 1]]);
});

test("rows sort by day, provider and model", () => {
  const c = (id, day, provider, model) => ({ id, day, provider, model, input: 1, cacheWrite: 0, cacheRead: 0, output: 0 });
  const rows = aggregate([c("1", "2026-12-02", "codex", "b"), c("2", "2026-12-02", "claude", "z"), c("3", "2026-12-02", "codex", "a"), c("4", "2026-12-01", "codex", "z")]);
  assert.deepEqual(rows.map((r) => `${r.day} ${r.provider} ${r.model}`), ["2026-12-01 codex z", "2026-12-02 claude z", "2026-12-02 codex a", "2026-12-02 codex b"]);
});

test("source states: disabled reads nothing, missing, empty, ready and skipped records", async (t) => {
  const f = setup(t);
  f.write("codex", "a.jsonl", [{ ...codexCall, legacy: false }, { bad: 1 }, "{\"truncated", { type: "unrelated" }]);
  const throwing = { ...f.claude.adapter, root: () => assert.fail("disabled source touched"), parse: () => assert.fail("disabled source parsed") };
  const r = await scanReport({ adapters: [throwing, f.codex.adapter], env: {}, home: f.dir, enabled: ["codex"], cacheFile: f.cacheFile });
  assert.deepEqual(r.sources.map((s) => [s.id, s.state, s.skipped]), [["claude", "disabled", 0], ["codex", "ready", 2]]);
  const warm = await scanReport({ adapters: [throwing, f.codex.adapter], env: {}, home: f.dir, enabled: ["codex"], cacheFile: f.cacheFile });
  assert.deepEqual(warm, r, "skipped count survives the cache");
  const legacy = await f.scan({ scope: "legacy" });
  assert.deepEqual(legacy.sources.map((s) => [s.id, s.state]), [["claude", "missing"], ["codex", "empty"]]);
  assert.deepEqual(legacy.rows, []);
  const none = await scanReport({ adapters: [throwing, { ...throwing, id: "codex" }], enabled: [] });
  assert.deepEqual(none, { rows: [], projects: [], sources: [{ id: "claude", label: "Claude Code", state: "disabled", skipped: 0 }, { id: "codex", label: "Claude Code", state: "disabled", skipped: 0 }] });
});

test("impossible calls from an adapter are rejected and counted as skipped", async (t) => {
  const f = setup(t);
  const ok = { id: "ok", day: "2026-12-21", model: "m", input: 1, output: 1 };
  f.write("codex", "a.jsonl", [ok, { ...ok, id: "neg", input: -1 }, { ...ok, id: "date", day: "2026-02-30" }, { ...ok, id: "frac", output: 1.5 }, { ...ok, id: "big", input: 2 ** 53 }, { ...ok, id: "nomodel", model: "" }]);
  const r = await f.scan();
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].calls, 1);
  assert.equal(r.sources[1].skipped, 5);
});

test("read failures mark error with partial totals and are retried, never cached", async (t) => {
  let fail = true;
  const f = setup(t, { codex: { onParse: (file) => { if (fail && file.endsWith("bad.jsonl")) throw new Error("EACCES"); } } });
  f.write("codex", "good.jsonl", [codexCall]);
  f.write("codex", "bad.jsonl", [{ ...codexCall, id: "call-2" }]);
  const first = await f.scan({ cacheFile: f.cacheFile });
  assert.equal(first.sources[1].state, "error");
  assert.equal(first.rows[0].calls, 1, "partial totals still reported");
  fail = false;
  const second = await f.scan({ cacheFile: f.cacheFile });
  assert.equal(second.sources[1].state, "ready");
  assert.equal(second.rows[0].calls, 2);
});

test("unreadable subdirectory and non-directory root mark error", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async (t) => {
  const f = setup(t);
  f.write("codex", "ok/a.jsonl", [codexCall]);
  const locked = path.join(f.dir, "codex", "locked");
  fs.mkdirSync(locked);
  fs.chmodSync(locked, 0);
  fs.writeFileSync(path.join(f.dir, "claude"), "not a dir");
  const r = await f.scan().finally(() => fs.chmodSync(locked, 0o700));
  assert.deepEqual(r.sources.map((s) => s.state), ["error", "error"]);
  assert.equal(r.rows[0].calls, 1);
});

test("cache survives v3, corrupt, appended, truncated and deleted files", async (t) => {
  const f = setup(t);
  const day = "2026-12-21";
  const call = (id, output = 1) => ({ id, day, model: "m", input: 1, output });
  fs.mkdirSync(path.dirname(f.cacheFile), { recursive: true });
  fs.writeFileSync(f.cacheFile, JSON.stringify({ v: 3, files: { x: { sig: "1", entries: [["codex:a", day, "codex", "m", 999, 0, 0, 0]] } } }));
  const a = f.write("codex", "a.jsonl", [call("a")]);
  const b = f.write("codex", "b.jsonl", [call("b")]);
  const calls = async () => (await f.scan({ cacheFile: f.cacheFile })).rows.reduce((s, r) => s + r.calls, 0);
  assert.equal(await calls(), 2, "v3 cache ignored");
  fs.writeFileSync(f.cacheFile, "{corrupt");
  assert.equal(await calls(), 2, "corrupt cache tolerated");
  fs.appendFileSync(a, JSON.stringify(call("c")) + "\n");
  assert.equal(await calls(), 3, "appended file reparsed");
  fs.writeFileSync(a, JSON.stringify(call("a")) + "\n");
  assert.equal(await calls(), 2, "truncated file reparsed");
  fs.rmSync(b);
  assert.equal(await calls(), 1, "deleted file dropped");
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(f.cacheFile, "utf8")).files).map((k) => path.basename(k)), ["a.jsonl"]);
  const cold = await f.scan();
  assert.deepEqual(await f.scan({ cacheFile: f.cacheFile }), cold, "cold and warm agree");
  // Tampered cache entries with impossible values are reparsed, not trusted.
  const cache = JSON.parse(fs.readFileSync(f.cacheFile, "utf8"));
  for (const e of Object.values(cache.files)) e.calls[0][4] = -5;
  fs.writeFileSync(f.cacheFile, JSON.stringify(cache));
  assert.deepEqual(await f.scan({ cacheFile: f.cacheFile }), cold);
});

test("parser version change invalidates cached files", async (t) => {
  const dir = tmp(t);
  const v1 = fake("codex", dir, { version: 1 });
  const v2 = fake("codex", dir, { version: 2 });
  const p = path.join(dir, "codex", "a.jsonl");
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(codexCall) + "\n");
  const cacheFile = path.join(dir, "cache.json");
  await scanReport({ adapters: [v1.adapter], env: {}, home: dir, cacheFile });
  await scanReport({ adapters: [v2.adapter], env: {}, home: dir, cacheFile });
  assert.equal(v2.parsed.length, 1);
});

test("disabled sources keep cache entries and scope never leaks through the cache", async (t) => {
  const f = setup(t);
  f.write("claude", "a.jsonl", [claudeCall]);
  f.write("codex", "a.jsonl", [codexCall]);
  await f.scan({ cacheFile: f.cacheFile });
  await f.scan({ cacheFile: f.cacheFile, enabled: ["codex"] });
  const before = f.claude.parsed.length;
  const legacy = await f.scan({ cacheFile: f.cacheFile, scope: "legacy" });
  assert.equal(f.claude.parsed.length, before, "claude entries survived the disabled scan");
  assert.deepEqual(legacy.rows.map((r) => r.provider), ["claude"]);
});

test("symlinks and non-JSONL files are skipped; roots resolve at scan time", { skip: process.platform === "win32" }, async (t) => {
  const f = setup(t);
  const outside = tmp(t);
  fs.writeFileSync(path.join(outside, "x.jsonl"), JSON.stringify(codexCall) + "\n");
  f.write("codex", "real.jsonl", [{ ...codexCall, id: "real" }]);
  f.write("codex", "notes.txt", [{ ...codexCall, id: "txt" }]);
  fs.symlinkSync(path.join(outside, "x.jsonl"), path.join(f.dir, "codex", "link.jsonl"));
  fs.symlinkSync(outside, path.join(f.dir, "codex", "linkdir"));
  assert.equal((await f.scan()).rows[0].calls, 1);
  const other = tmp(t);
  fs.mkdirSync(path.join(other, "codex"));
  fs.writeFileSync(path.join(other, "codex", "o.jsonl"), [codexCall, { ...codexCall, id: "two" }].map((c) => JSON.stringify(c)).join("\n"));
  assert.equal((await f.scan({ env: { CODEX_ROOT: other } })).rows[0].calls, 2);
});

test("cache write failure keeps computed results", async (t) => {
  const f = setup(t);
  f.write("codex", "a.jsonl", [codexCall]);
  fs.writeFileSync(path.join(f.dir, "blocker"), "");
  const r = await f.scan({ cacheFile: path.join(f.dir, "blocker", "usage.json") });
  assert.equal(r.rows[0].calls, 1);
});

test("rejects unknown sources and scopes", async () => {
  await assert.rejects(scanReport({ enabled: ["gemini"] }), /Unknown usage source/);
  await assert.rejects(scanReport({ scope: "editor" }), /Unknown usage scope/);
  await assert.rejects(scanReport({ enabled: "claude" }), TypeError);
});

test("registry lists Claude then Codex and the compatibility exports resolve", async () => {
  const { adapters } = await import(pathToFileURL(path.resolve("src/harnesses/registry.mjs")).href);
  assert.deepEqual(adapters.map((a) => a.id), ["claude", "codex"]);
  for (const a of adapters) {
    assert.equal(typeof a.label, "string");
    assert.ok(path.isAbsolute(a.root({}, "/home/u")));
    assert.equal(typeof a.parse, "function");
  }
  assert.equal(typeof usage.scanReport, "function");
  assert.equal(typeof usage.scanUsage, "function");
  assert.equal(usage.totalTokens({ input: 1, cacheWrite: 2, cacheRead: 3, output: 4 }), 10);
  const text = usage.formatReport({ rows: [], sources: [{ id: "codex", label: "Codex", state: "error", skipped: 1 }] });
  assert.match(text, /Codex: could not read every log.*1 malformed usage record skipped/);
});

test("invalid cached dates and mismatched providers force a fresh parse", async t => {
  const f = setup(t);
  f.write("codex", "a.jsonl", [codexCall]);
  const options = { cacheFile: f.cacheFile };
  const expected = await f.scan(options);
  for (const [index, value] of [[1, "2026-99-99"], [2, "claude"]]) {
    const cache = JSON.parse(fs.readFileSync(f.cacheFile, "utf8"));
    Object.values(cache.files)[0].calls[0][index] = value;
    fs.writeFileSync(f.cacheFile, JSON.stringify(cache));
    assert.deepEqual(await f.scan(options), expected);
  }
  assert.equal(f.codex.parsed.length, 3);
});

test("usage history keeps calls from deleted logs without double counting", async (t) => {
  const f = setup(t);
  const ledgerFile = path.join(f.dir, "data", "usage.sqlite");
  const scan = (o = {}) => f.scan({ cacheFile: f.cacheFile, ledgerFile, ...o });
  const calls = (r) => r.rows.reduce((s, x) => s + x.calls, 0);
  const tokens = (r) => r.rows.reduce((s, x) => s + totalTokens(x), 0);
  const day = "2026-12-21";
  const call = (id, extra = {}) => ({ id, day, model: "m", input: 10, output: 5, ...extra });

  const a = f.write("claude", "a.jsonl", [call("a"), call("legacy", { legacy: true })]);
  const b = f.write("claude", "b.jsonl", [call("b")]);
  f.write("codex", "c.jsonl", [call("c")]);
  const first = await scan();
  assert.deepEqual(first, await f.scan({ cacheFile: f.cacheFile }), "same as without history while logs exist");
  if (process.platform !== "win32") assert.equal(fs.statSync(ledgerFile).mode & 0o777, 0o600);

  fs.rmSync(b);
  assert.equal(calls(await scan()), 4, "deleted log still counts");
  assert.equal(calls(await scan()), 4, "and keeps counting on later scans");
  fs.rmSync(path.join(f.dir, "claude"), { recursive: true });
  const gone = await scan();
  assert.equal(calls(gone), 4, "even when the whole folder is gone");
  assert.equal(gone.sources[0].state, "missing");
  assert.equal(calls(await scan({ scope: "legacy" })), 1, "scope still applies");
  assert.equal(calls(await scan({ enabled: ["codex"] })), 1, "disabled sources stay out");

  // A log copied elsewhere, then rewritten with less output, never lowers the total.
  f.write("claude", "a.jsonl", [call("a", { output: 50 })]);
  f.write("claude", "copy.jsonl", [call("a", { output: 1 })]);
  assert.equal(tokens(await scan()), 15 + 15 + 15 + 60);
  fs.writeFileSync(a, JSON.stringify(call("a", { output: 2 })) + "\n");
  assert.equal(tokens(await scan()), 15 + 15 + 15 + 60, "a shrunken log keeps the larger count");

  // A damaged history file is set aside and a new one starts recording.
  fs.writeFileSync(ledgerFile, "not a database");
  for (const s of ["-wal", "-shm"]) fs.rmSync(ledgerFile + s, { force: true });
  assert.equal(calls(await scan()), 2);
  assert.ok(fs.readdirSync(path.dirname(ledgerFile)).some((n) => n.startsWith("usage.sqlite.damaged-")));
  fs.rmSync(path.join(f.dir, "codex", "c.jsonl"));
  assert.equal(calls(await scan()), 2, "the new history remembers again");
});
