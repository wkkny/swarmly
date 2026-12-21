import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { adapter } from "../src/harnesses/claude.mjs";

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarmly-claude-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const line = (id, extra = {}, usage = {}, message = {}) =>
  JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-21T10:00:00.000Z",
    entrypoint: "cli",
    message: {
      id,
      model: "claude-test",
      usage: { input_tokens: 100, cache_creation_input_tokens: 10, cache_read_input_tokens: 30, output_tokens: 20, ...usage },
      ...message,
    },
    ...extra,
  });

async function run(t, lines, { end = "\n" } = {}) {
  const file = path.join(tmp(t), "s.jsonl");
  fs.writeFileSync(file, lines.join("\n") + end);
  let skipped = 0;
  const calls = await adapter.parse(file, () => skipped++);
  return { calls, skipped };
}

test("adapter identity and root resolution", () => {
  assert.equal(adapter.id, "claude");
  assert.equal(adapter.label, "Claude Code");
  assert.equal(adapter.root({}, "/home/u"), path.resolve("/home/u/.claude/projects"));
  assert.equal(adapter.root({ CLAUDE_CONFIG_DIR: "/cfg" }, "/home/u"), path.resolve("/cfg/projects"));
  assert.ok(path.isAbsolute(adapter.root({ CLAUDE_CONFIG_DIR: "rel" }, "/home/u")));
});

test("counts terminal, extension and unknown origins; marks legacy separately", async (t) => {
  const { calls, skipped } = await run(t, [
    line("a", { entrypoint: "cli" }),
    line("b", { entrypoint: "t3-code" }),
    line("c", { entrypoint: "claude-vscode" }),
    line("d", { entrypoint: undefined }),
    line("e", { entrypoint: "sdk-cli" }),
  ]);
  assert.equal(skipped, 0);
  assert.deepEqual(calls.map((c) => [c.id, c.legacy]), [["a", false], ["b", true], ["c", true], ["d", false], ["e", false]]);
  assert.deepEqual(calls[0], {
    id: "a", day: "2026-12-21", provider: "claude", model: "claude-test",
    input: 100, cacheWrite: 10, cacheRead: 30, output: 20, legacy: false,
  });
});

test("collapses streamed blocks, keeping the most complete usage", async (t) => {
  const { calls } = await run(t, [
    line("m", {}, { output_tokens: 5 }),
    line("m", {}, { output_tokens: 40 }),
    line("m", {}, { output_tokens: 12 }),
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].output, 40);
});

test("falls back to requestId, defaults model and cache counts", async (t) => {
  const { calls } = await run(t, [
    line("ignored", { requestId: "req-1" }, { cache_creation_input_tokens: undefined, cache_read_input_tokens: undefined }, { id: undefined, model: undefined }),
  ]);
  assert.deepEqual(calls.map((c) => [c.id, c.model, c.cacheWrite, c.cacheRead]), [["req-1", "unknown", 0, 0]]);
});

test("ignores unrelated events, synthetic messages and lines without usage silently", async (t) => {
  const { calls, skipped } = await run(t, [
    JSON.stringify({ type: "user", timestamp: "2026-12-21T10:00:00Z", message: { content: "has \"usage\" in text" } }),
    JSON.stringify({ type: "summary", summary: "x" }),
    line("syn", {}, {}, { model: "<synthetic>" }),
    JSON.stringify({ type: "assistant", timestamp: "2026-12-21T10:00:00Z", message: { id: "nu", model: "m" } }),
    "not json and no marker",
    "",
    line("ok"),
  ]);
  assert.equal(skipped, 0);
  assert.deepEqual(calls.map((c) => c.id), ["ok"]);
});

test("rejects impossible counters, bad dates and missing ids, counting each as skipped", async (t) => {
  const { calls, skipped } = await run(t, [
    line("neg", {}, { output_tokens: -1 }),
    line("frac", {}, { input_tokens: 1.5 }),
    line("big", {}, { input_tokens: Number.MAX_SAFE_INTEGER + 2 }),
    line("str", {}, { output_tokens: "20" }),
    line("noinput", {}, { input_tokens: undefined }),
    line("baddate", { timestamp: "2026-02-31T10:00:00Z" }),
    line("nodate", { timestamp: undefined }),
    line("noid", {}, {}, { id: undefined }),
    line("usagearr", {}, {}, { usage: [] }),
    "{\"type\":\"assistant\",\"message\":{\"usage\":{\"input_tokens\":1}} oops",
    line("good"),
  ]);
  assert.equal(skipped, 10);
  assert.deepEqual(calls.map((c) => c.id), ["good"]);
});

test("an unfinished last line is not counted as skipped", async (t) => {
  const cut = line("cut").slice(0, 60) + '"usage":{"input_tok';
  const { calls, skipped } = await run(t, [line("a"), cut], { end: "" });
  assert.equal(skipped, 0);
  assert.deepEqual(calls.map((c) => c.id), ["a"]);
  // The same broken line followed by a newline is a malformed record.
  assert.equal((await run(t, [line("a"), cut])).skipped, 1);
});

test("day is the UTC day of the recorded timestamp", async (t) => {
  const { calls } = await run(t, [
    line("a", { timestamp: "2026-12-21T23:30:00-05:00" }),
    line("b", { timestamp: "2026-12-21T00:30:00+02:00" }),
    line("c", { timestamp: "2026-12-21T23:59:59.999Z" }),
    line("d", { timestamp: "2026-12-21T08:00:00" }),
    line("e", { timestamp: "2026-12-21" }),
  ]);
  assert.deepEqual(calls.map((c) => c.day), ["2026-12-22", "2026-12-20", "2026-12-21", "2026-12-21", "2026-12-21"]);
});

test("zero counters are valid and disjoint buckets are preserved", async (t) => {
  const { calls } = await run(t, [line("z", {}, { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }), line("t")]);
  assert.equal(calls.length, 2);
  const t1 = calls[1];
  assert.equal(t1.input + t1.cacheWrite + t1.cacheRead + t1.output, 160);
});

test("read errors reject so the scanner can mark the source", async (t) => {
  await assert.rejects(adapter.parse(path.join(tmp(t), "missing.jsonl"), () => {}), { code: "ENOENT" });
});

test("parse works without an onSkip callback", async (t) => {
  const file = path.join(tmp(t), "s.jsonl");
  fs.writeFileSync(file, line("bad", {}, { output_tokens: -1 }) + "\n" + line("ok") + "\n");
  assert.deepEqual((await adapter.parse(file)).map((c) => c.id), ["ok"]);
});
