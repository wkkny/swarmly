import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { actions, choose } from "../src/menu.mjs";

test("menu defaults follow service availability", () => {
  assert.equal(actions(false, false)[0][0], "setup");
  const running = actions(true, true).map(([id]) => id);
  assert.equal(running[0], "open");
  assert.ok(running.includes("stop"));
  assert.ok(!running.includes("start"));
});

test("keyboard navigation, cancellation and terminal cleanup", async () => {
  const input = new PassThrough();
  input.isRaw = false;
  input.setRawMode = raw => { input.isRaw = raw; };
  const output = new PassThrough();
  output.columns = 80;
  const items = actions(false, false);
  for (const [keys, expected] of [["\x1b[B\r", "status"], ["3\r", "usage"], ["\x1b[A\r", "quit"], ["\x03", "quit"]]) {
    const result = choose(items, input, output);
    input.write(keys);
    assert.equal(await result, expected);
    assert.equal(input.isRaw, false);
    assert.equal(input.listenerCount("keypress"), 0);
  }
});

import http from "node:http";
import { clean, formatDashboard, periods, planChange, showUsage, sourceItems, sourcesScreen, OFFLINE } from "../src/menu.mjs";

const labels = { claude: "Claude Code", codex: "Codex" };
const row = (day, provider, model, n) => ({ day, provider, model, input: n, cacheWrite: 0, cacheRead: 0, output: 0, calls: 1 });
const ready = (id, label, state = "ready", skipped = 0) => ({ id, label, state, skipped });

test("terminal escapes in untrusted names are neutralized", () => {
  const bad = "evil\x1b[2J\x1b]0;pwned\x07\u202e$(touch x)`id`\n";
  const text = clean(bad, 200);
  assert.doesNotMatch(text, /[\x00-\x1f\x7f-\x9f\u202e]/);
  assert.equal(clean("x".repeat(100)).length, 48);
  const out = formatDashboard(
    { rows: [row("2026-12-21", "claude", bad, 5), row("2026-12-21", "evil\x1b[31m", "m", 1)], sources: [ready("claude", "Cl\x1b[0maude")] },
    { now: new Date("2026-12-21T01:00:00Z") },
  );
  assert.doesNotMatch(out, /\x1b|\x07|\u202e/);
});

test("weeks start on Monday UTC and periods reconcile with rows", () => {
  assert.deepEqual(periods(new Date("2026-12-27T23:59:59Z")).map((p) => p.from), ["2026-12-27", "2026-12-21", "2026-12-01", "0000-00-00"]);
  assert.equal(periods(new Date("2026-12-21T00:00:00Z"))[1].from, "2026-12-21");
  const rows = [row("2020-01-01", "claude", "m", 1), row("2026-12-06", "claude", "m", 10), row("2026-12-20", "codex", "x", 100), row("2026-12-23", "claude", "m", 1000), row("2026-12-23", "codex", "x", 10000)];
  const sources = [ready("claude", "Claude Code"), ready("codex", "Codex")];
  const out = formatDashboard({ rows, sources }, { now: new Date("2026-12-23T12:00:00Z") });
  const section = (name) => out.split("\n\n").find((s) => s.startsWith(name));
  const totals = (name) => section(name).split("\n").filter((l) => /^ {2}(Total|Claude Code|Codex) /.test(l)).map((l) => l.trim().split(/\s{2,}/));
  assert.deepEqual(totals("Today"), [["Total", "11,000"], ["Claude Code", "1,000"], ["Codex", "10,000"]]);
  assert.deepEqual(totals("This week"), [["Total", "11,000"], ["Claude Code", "1,000"], ["Codex", "10,000"]]);
  assert.deepEqual(totals("This month"), [["Total", "11,110"], ["Claude Code", "1,010"], ["Codex", "10,100"]]);
  assert.deepEqual(totals("All time"), [["Total", "11,111"], ["Claude Code", "1,011"], ["Codex", "10,100"]]);
});

test("missing, disabled, empty and partial sources are distinct states", () => {
  const out = formatDashboard(
    { rows: [], sources: [ready("claude", "Claude Code", "missing"), ready("codex", "Codex", "empty")] },
    { now: new Date("2026-12-21T00:00:00Z") },
  );
  assert.match(out, /Claude Code +no logs found/);
  assert.match(out, /Codex +0\n/);
  assert.match(out, /not a zero/);
  const off = formatDashboard({ rows: [], sources: [ready("claude", "Claude Code", "disabled"), ready("codex", "Codex", "error", 0)] });
  assert.match(off, /Claude Code +turned off/);
  assert.match(off, /Codex +0 \(partial\)/);
  assert.match(formatDashboard({ rows: [], sources: [ready("codex", "Codex", "ready", 2)] }), /2 malformed usage records skipped/);
  assert.match(formatDashboard({ rows: [], sources: [] }, { usage: { sharing: "all" } }), /sharing: all sessions/);
});

test("showUsage scans enabled sources offline and tolerates unreadable settings", async () => {
  const calls = [];
  const scan = async (o) => (calls.push(o), { rows: [], sources: [ready("claude", "Claude Code", "ready"), ready("codex", "Codex", "disabled")] });
  const out = await showUsage({ readUsage: () => ({ enabled: ["claude", "bogus"], sharing: "legacy", shared: ["claude"] }), scan });
  assert.deepEqual(calls[0], { enabled: ["claude"], scope: "all" });
  assert.match(out, /legacy/);
  const fallback = await showUsage({ readUsage: () => { throw new Error("corrupt"); }, scan });
  assert.deepEqual(calls[1].enabled, ["claude", "codex"]);
  assert.match(fallback, /^Could not read settings/);
  assert.match(fallback, /sharing: off/);
});

test("planChange keeps sharing consistent and asks consent only when sharing grows", () => {
  const off = { enabled: ["claude", "codex"], sharing: "off", shared: [] };
  const all = planChange(off, { type: "all" }, labels);
  assert.deepEqual(all.usage, { enabled: ["claude", "codex"], sharing: "all", shared: ["claude", "codex"] });
  assert.match(all.confirm, /Claude Code and Codex/);
  assert.match(all.confirm, /800 days/);
  assert.match(all.confirm, /replace your current leaderboard scores/);
  // Disabling the last shared source switches sharing off; the other source stays.
  const one = { enabled: ["claude", "codex"], sharing: "all", shared: ["claude"] };
  assert.deepEqual(planChange(one, { type: "track", id: "claude" }, labels), { usage: { enabled: ["codex"], sharing: "off", shared: [] } });
  assert.deepEqual(planChange(one, { type: "share", id: "claude" }, labels).usage, { enabled: ["claude", "codex"], sharing: "off", shared: [] });
  const added = planChange(one, { type: "share", id: "codex" }, labels);
  assert.deepEqual(added.usage.shared, ["claude", "codex"]);
  assert.ok(added.confirm);
  // Tracking on never shares, and re-enabling keeps registry order.
  assert.deepEqual(planChange({ enabled: ["codex"], sharing: "off", shared: [] }, { type: "track", id: "claude" }, labels), { usage: { enabled: ["claude", "codex"], sharing: "off", shared: [] } });
  // Legacy can only shrink or leave: no way back in, no adding shares.
  const legacy = { enabled: ["claude", "codex"], sharing: "legacy", shared: ["claude", "codex"] };
  assert.ok(planChange(legacy, { type: "share", id: "claude" }, labels).usage.shared.length === 1);
  assert.equal(planChange({ ...legacy, shared: ["claude"] }, { type: "share", id: "codex" }, labels).error, "Choose to share all usage before adding sources.");
  assert.equal(planChange(legacy, { type: "stop" }, labels).usage.sharing, "off");
  const single = planChange(off, { type: "share", id: "claude" }, labels);
  assert.deepEqual(single.usage.shared, ["claude"]);
  assert.match(single.confirm, /Claude Code/);
  assert.equal(planChange({ enabled: [], sharing: "off", shared: [] }, { type: "all" }, labels).error, "Turn on tracking for a source first.");
  assert.equal(planChange({ enabled: ["claude"], sharing: "off", shared: [] }, { type: "share", id: "codex" }, labels).error, "Turn on tracking for this source first.");
  assert.ok(sourceItems(off, labels).some(([id]) => id === "share:claude"));
  const ids = (u) => sourceItems(u, labels).map(([id]) => id);
  assert.ok(ids(off).includes("all") && !ids(off).includes("stop"));
  assert.ok(!ids({ ...legacy, shared: ["claude"] }).includes("share:codex"));
  assert.ok(ids({ ...legacy, shared: ["claude"] }).includes("stop"));
});

async function mockDaemon(t, { usage, status = 200, error } = {}) {
  const puts = [];
  const server = http.createServer((req, res) => {
    if (req.method === "GET") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ settings: { name: "keep me", usage } }));
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      puts.push({ url: req.url, type: req.headers["content-type"], body: JSON.parse(body) });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(error ? { error } : {}));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, puts };
}

const script = (answers) => async (items) => {
  const next = answers.shift();
  assert.ok(items.some(([id]) => id === next), `${next} offered in ${items.map(([id]) => id)}`);
  return next;
};

test("source controls: offline explains how to start the service without changing anything", async () => {
  const said = [];
  await sourcesScreen({ base: "http://127.0.0.1:1", say: (s) => said.push(s), choose: async () => assert.fail("no menu while offline"), fetchImpl: async () => { throw new Error("down"); } });
  assert.match(said.join("\n"), /swarmly-discord start/);
  assert.match(said.join("\n"), /Nothing was installed/);
  assert.match(OFFLINE, /setup/);
});

test("source controls: confirmed save sends only usage settings; cancel and failure change nothing", async (t) => {
  const usage = { enabled: ["claude", "codex"], sharing: "off", shared: [] };
  const daemon = await mockDaemon(t, { usage });
  const said = [];
  await sourcesScreen({ base: daemon.base, say: (s) => said.push(s), choose: script(["all", "no", "all", "yes", "back"]) });
  assert.equal(daemon.puts.length, 1);
  assert.equal(daemon.puts[0].url, "/api/settings");
  assert.equal(daemon.puts[0].type, "application/json");
  assert.deepEqual(daemon.puts[0].body, { usage: { enabled: ["claude", "codex"], sharing: "all", shared: ["claude", "codex"] } });
  assert.match(said.join("\n"), /Saved\./);

  const rejecting = await mockDaemon(t, { usage, status: 400, error: "bad\x1b[2J usage" });
  const out = [];
  await sourcesScreen({ base: rejecting.base, say: (s) => out.push(s), choose: script(["track:codex", "back"]) });
  assert.equal(rejecting.puts.length, 1);
  assert.match(out.join("\n"), /Not saved: bad\?\[2J usage/);
});

test("source controls: turning tracking on or sharing off needs no confirmation, legacy never re-entered", async (t) => {
  const usage = { enabled: ["claude", "codex"], sharing: "legacy", shared: ["claude", "codex"] };
  const daemon = await mockDaemon(t, { usage });
  await sourcesScreen({ base: daemon.base, say() {}, choose: script(["share:codex", "back"]) });
  assert.deepEqual(daemon.puts[0].body.usage, { enabled: ["claude", "codex"], sharing: "legacy", shared: ["claude"] });
  await sourcesScreen({ base: daemon.base, say() {}, choose: script(["stop", "back"]) });
  assert.deepEqual(daemon.puts[1].body.usage, { enabled: ["claude", "codex"], sharing: "off", shared: [] });
});
