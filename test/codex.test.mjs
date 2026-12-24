import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { adapter } from "../src/harnesses/codex.mjs";
import { scanReport } from "../src/usage/scan.mjs";

const timestamp = "2026-12-20T23:30:00-02:00";
const usage = { input_tokens: 100, cached_input_tokens: 30, output_tokens: 20, reasoning_output_tokens: 8 };
const meta = (originator) => ({ type: "session_meta", payload: { originator } });
const modern = (id, counts = usage) => ({
  type: "token_usage_record", timestamp, payload: { response_id: id, usage: counts },
});
const snapshot = (total) => ({
  type: "event_msg", timestamp, payload: {
    type: "token_count",
    info: { total_token_usage: { total_tokens: total }, last_token_usage: usage },
  },
});

async function fixture(t, events) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "swarmly-codex-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "session.jsonl");
  await writeFile(file, events.map((event) => typeof event === "string" ? event : JSON.stringify(event)).join("\n"));
  return file;
}

test("Codex resolves the configured session root at scan time", () => {
  assert.equal(adapter.root({}, "/test/home"), path.resolve("/test/home/.codex/sessions"));
  assert.equal(adapter.root({ CODEX_HOME: "/test/custom" }, "/test/home"), path.resolve("/test/custom/sessions"));
});

test("Codex parses every origin and marks historical eligibility", async (t) => {
  for (const [header, legacy] of [
    [meta("T3 Code"), true], [meta("codex_vscode"), true], [meta("codex_cli_rs"), false],
    [meta(), false], [null, false],
  ]) {
    const file = await fixture(t, [...(header ? [header] : []), modern("r1")]);
    assert.deepEqual(await adapter.parse(file), [{
      id: "codex:r1", day: "2026-12-21", provider: "codex", model: "unknown",
      input: 70, cacheWrite: 0, cacheRead: 30, output: 20, legacy,
    }]);
  }
});

test("Codex matches formats one-to-one within turns and retains copied identities", async (t) => {
  const turn = { type: "turn_context", payload: { model: "example" } };
  const file = await fixture(t, [
    meta("T3 Code"), turn, snapshot(120), snapshot(120), snapshot(240),
    modern("one"), modern("two"), turn, snapshot(360),
  ]);
  const calls = await adapter.parse(file);
  assert.deepEqual(calls.map(({ id }) => id), [
    "codex:one", "codex:two", `codex:legacy:${timestamp}:360:example`,
  ]);
  assert.ok(calls.every(({ model, legacy }) => model === "example" && legacy));
  const copy = path.join(path.dirname(file), "copy.jsonl");
  await copyFile(file, copy);
  assert.deepEqual(await adapter.parse(copy), calls);
});

test("Codex reports malformed usage, ignores unrelated events, and propagates read failures", async (t) => {
  const file = await fixture(t, [
    modern("bad-cache", { input_tokens: 1, cached_input_tokens: 2 }),
    modern("unsafe", { input_tokens: Number.MAX_SAFE_INTEGER + 1 }),
    modern("empty", {}),
    { ...modern("bad-date"), timestamp: "2026-02-30T12:00:00Z" },
    { type: "event_msg", payload: { type: "token_count", info: null } },
    null, modern("ok"), '{"type":"token_usage_record",',
  ]);
  let skipped = 0;
  assert.deepEqual((await adapter.parse(file, () => skipped++)).map(({ id }) => id), ["codex:ok"]);
  assert.equal(skipped, 5);
  await assert.rejects(adapter.parse(file + ".missing"), { code: "ENOENT" });
});

test("Codex keeps counting archived threads, once even mid-move", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "swarmly-codex-home-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { CODEX_HOME: path.join(home, "codex") };
  const write = async (dir, name, id) => {
    await mkdir(path.join(env.CODEX_HOME, dir), { recursive: true });
    await writeFile(path.join(env.CODEX_HOME, dir, name), JSON.stringify(modern(id)) + "\n");
  };
  await write("sessions", "live.jsonl", "live");
  await write("archived_sessions", "old.jsonl", "old");
  await write("archived_sessions", "live.jsonl", "live"); // same log during an archive move
  const { rows, sources } = await scanReport({ env, home, enabled: ["codex"] });
  assert.equal(sources.find((s) => s.id === "codex").state, "ready");
  assert.equal(rows.reduce((n, r) => n + r.calls, 0), 2);

  await rm(path.join(env.CODEX_HOME, "sessions"), { recursive: true });
  const archivedOnly = await scanReport({ env, home, enabled: ["codex"] });
  assert.equal(archivedOnly.sources.find((s) => s.id === "codex").state, "ready");
  assert.equal(archivedOnly.rows.reduce((n, r) => n + r.calls, 0), 2);

  await rm(env.CODEX_HOME, { recursive: true });
  const none = await scanReport({ env, home, enabled: ["codex"] });
  assert.equal(none.sources.find((s) => s.id === "codex").state, "missing");
});
