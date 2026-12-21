import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// The settings page is one self-contained HTML file. Its pure logic lives in <script id="web-logic">,
// which runs here on its own with mocked fetch. No daemon, network or browser.
const html = fs.readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const logic = html.match(/<script id="web-logic">([\s\S]*?)<\/script>/)?.[1];
const main = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const SW = vm.runInNewContext(`${logic}; SW`, {});
const plain = (v) => JSON.parse(JSON.stringify(v));

const NOW = Date.parse("2026-12-21T12:00:00Z"); // a Monday
const row = (day, provider, model, input, output = 0, calls = 1) => ({ day, provider, model, input, cacheWrite: 0, cacheRead: 0, output, calls });
const status = (usage, leaderboard = {}) => ({ settings: { enabled: true, ...(usage && { usage }) }, leaderboard: { url: "https://example.test", ...leaderboard } });

// Minimal fetch mock that records calls and replies from a route table.
function mockFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body && JSON.parse(init.body), headers: init.headers });
    const reply = routes[`${init.method ?? "GET"} ${url}`];
    if (!reply) return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
    if (reply instanceof Error) throw reply;
    const [code, body] = typeof reply === "function" ? reply() : reply;
    return { ok: code < 300, status: code, json: async () => body };
  };
  return { fetch, calls };
}

test("page scripts parse", () => {
  assert.ok(logic, "web-logic block present");
  for (const src of main) new vm.Script(src);
});

test("autosave and reset never carry usage or sharing", () => {
  const saved = { enabled: true, name: "Swarmly", hiddenProjects: [] };
  const form = { ...saved, name: "Bee", usage: { enabled: ["claude"], sharing: "all", shared: ["claude"] } };
  assert.deepEqual(plain(SW.presenceBody(form, saved, false)), { name: "Bee" });
  assert.deepEqual(plain(SW.presenceBody(saved, saved, false)), {});

  // Reset sends daemon defaults, which may grow usage or leaderboard fields.
  const defaults = { enabled: true, verb: "playing", name: "Swarmly", usage: { enabled: ["claude", "codex"], sharing: "off", shared: [] }, sharing: "all", token: "x" };
  const body = SW.presenceBody(defaults, saved, true);
  assert.deepEqual(Object.keys(body).sort(), ["enabled", "name", "verb"]);

  // Usage controls are excluded from the autosave listener.
  const el = (insideUsage) => ({ matches: (s) => s === "input", closest: (s) => (s === "[data-usage]" && insideUsage ? {} : null) });
  assert.equal(SW.autosaves(el(false)), true);
  assert.equal(SW.autosaves(el(true)), false);
  assert.equal(SW.autosaves({ matches: () => false, closest: () => null }), false);
  assert.match(main.join("\n"), /addEventListener\("input", \(e\) => \{ if \(SW\.autosaves\(e\.target\)\) queueSave\(\); \}\)/);
});

test("periods use UTC days, Monday weeks and calendar months", () => {
  assert.deepEqual(plain(SW.periods(NOW)), { today: "2026-12-21", week: "2026-12-21", month: "2026-12-01" });
  assert.deepEqual(plain(SW.periods(Date.parse("2026-12-20T23:59:59Z"))), { today: "2026-12-20", week: "2026-12-14", month: "2026-12-01" });
  assert.deepEqual(plain(SW.periods(Date.parse("2027-01-01T00:00:00Z"))), { today: "2027-01-01", week: "2026-12-28", month: "2027-01-01" });
});

test("totals split by harness and model and reconcile with rows", () => {
  const report = {
    sources: [{ id: "claude", label: "Claude Code", state: "ready", skipped: 0 }, { id: "codex", label: "Codex", state: "ready", skipped: 0 }],
    rows: [
      { ...row("2026-12-21", "claude", "opus", 100, 20), cacheRead: 30, cacheWrite: 10 }, // 160
      row("2026-12-21", "codex", "gpt", 100, 20), // 120
      row("2026-12-15", "codex", "gpt", 5), // last week
      row("2026-12-01", "claude", "sonnet", 7), // this month
      row("2025-06-01", "codex", "old", 1000),
      row("2026-12-22", "codex", "gpt", 99999), // clock skew, not "today"
    ],
  };
  const s = SW.summarize(report, NOW);
  assert.equal(s.periods.today.total, 280);
  assert.equal(s.periods.week.total, 280);
  assert.equal(s.periods.month.total, 280 + 5 + 7);
  assert.equal(s.periods.all.total, report.rows.reduce((t, r) => t + r.input + r.cacheWrite + r.cacheRead + r.output, 0));
  assert.deepEqual(plain(s.periods.today.harnesses.map((h) => [h.label, h.total])), [["Claude Code", 160], ["Codex", 120]]);
  const month = s.periods.month.harnesses.find((h) => h.id === "claude");
  assert.deepEqual(plain(month.models), [["opus", 160], ["sonnet", 7]]);
  assert.equal(s.partial, false);
});

test("missing logs, measured zero, partial and disabled sources stay distinct", () => {
  const s = SW.summarize({
    sources: [{ id: "claude", label: "Claude Code", state: "missing", skipped: 0 }, { id: "codex", label: "Codex", state: "empty", skipped: 0 }],
    rows: [],
  }, NOW);
  assert.equal(s.found, true);
  assert.deepEqual(plain(s.periods.today.harnesses.map((h) => [h.id, h.state, h.total])), [["claude", "missing", 0], ["codex", "empty", 0]]);
  assert.equal(s.sources[0].text, "No logs found");

  const none = SW.summarize({ sources: [{ id: "claude", state: "missing", skipped: 0 }, { id: "codex", state: "disabled", skipped: 0 }], rows: [] }, NOW);
  assert.equal(none.found, false);
  assert.equal(none.periods.all.harnesses.length, 1, "disabled source has no totals line");

  const off = SW.summarize({ sources: [{ id: "claude", state: "disabled", skipped: 0 }, { id: "codex", state: "disabled", skipped: 0 }], rows: [] }, NOW);
  assert.equal(off.tracking, false);

  const partial = SW.summarize({
    sources: [{ id: "claude", state: "error", skipped: 0 }, { id: "codex", state: "ready", skipped: 2 }],
    rows: [row("2026-12-21", "codex", "gpt", 10)],
  }, NOW);
  assert.equal(partial.partial, true);
  assert.equal(partial.sources[1].text, "Tracking · 2 malformed records skipped");
  assert.ok(partial.periods.today.harnesses.every((h) => h.partial));
});

test("settings.usage reads fail closed", () => {
  assert.equal(SW.readUsage(status()), null);
  assert.deepEqual(plain(SW.readUsage(status({ enabled: ["codex", "claude"], sharing: "weird", shared: ["claude"] }))), { enabled: ["claude", "codex"], sharing: "off", shared: [] });
});

test("sharing changes follow consent rules", () => {
  const off = { enabled: ["claude", "codex"], sharing: "off", shared: [] };
  const legacy = { enabled: ["claude", "codex"], sharing: "legacy", shared: ["claude", "codex"] };

  // Off → all asks first, names sources and the historical window.
  const all = SW.change(off, { type: "sharing", mode: "all" }, NOW);
  assert.deepEqual(plain(all.usage), { enabled: ["claude", "codex"], sharing: "all", shared: ["claude", "codex"] });
  assert.match(all.confirm, /Claude Code and Codex/);
  assert.match(all.confirm, /since 2024-10-12 \(UTC\)/);
  assert.match(all.confirm, /historical scores can change/);

  // Legacy → all keeps the shared set and still asks.
  assert.ok(SW.change(legacy, { type: "sharing", mode: "all" }, NOW).confirm);
  // Re-entering legacy is refused; staying in it is a no-op.
  assert.ok(SW.change(off, { type: "sharing", mode: "legacy" }).error);
  assert.ok(SW.change(legacy, { type: "sharing", mode: "legacy" }).unchanged);
  // In legacy only removals are allowed.
  const legacyOne = { ...legacy, shared: ["claude"] };
  assert.match(SW.change(legacyOne, { type: "share", id: "codex", on: true }).error, /All usage/);
  const removed = SW.change(legacy, { type: "share", id: "codex", on: false });
  assert.deepEqual(plain(removed.usage), { enabled: ["claude", "codex"], sharing: "legacy", shared: ["claude"] });
  assert.equal(removed.confirm, undefined);

  // Removing the last shared source turns sharing off.
  assert.deepEqual(plain(SW.change(legacyOne, { type: "share", id: "claude", on: false }).usage), { enabled: ["claude", "codex"], sharing: "off", shared: [] });
  // Disabling a source removes it from shared.
  const allOne = { enabled: ["claude", "codex"], sharing: "all", shared: ["claude"] };
  assert.deepEqual(plain(SW.change(allOne, { type: "enable", id: "claude", on: false }).usage), { enabled: ["codex"], sharing: "off", shared: [] });
  // Expanding shared sources asks first; enabling local tracking never shares.
  assert.match(SW.change(allOne, { type: "share", id: "codex", on: true }, NOW).confirm, /Codex usage/);
  const enabled = SW.change({ enabled: ["claude"], sharing: "all", shared: ["claude"] }, { type: "enable", id: "codex", on: true });
  assert.deepEqual(plain(enabled.usage.shared), ["claude"]);
  assert.equal(enabled.confirm, undefined);
  // Nothing to share.
  assert.ok(SW.change({ enabled: [], sharing: "off", shared: [] }, { type: "sharing", mode: "all" }).error);
  const first = SW.change(off, { type: "share", id: "claude", on: true });
  assert.deepEqual(plain(first.usage.shared), ["claude"]);
  assert.equal(first.usage.sharing, "all");
  assert.match(first.confirm, /Claude Code/);
  // Every produced state validates.
  for (const u of [all.usage, removed.usage, enabled.usage]) assert.equal(SW.validate(u), "");
  assert.ok(SW.validate({ enabled: ["claude"], sharing: "all", shared: ["codex"] }));
  assert.ok(SW.validate({ enabled: ["claude"], sharing: "off", shared: ["claude"] }));
  assert.ok(SW.validate({ enabled: ["claude", "claude"], sharing: "off", shared: [] }));
  assert.ok(SW.validate({ enabled: ["gemini"], sharing: "off", shared: [] }));
});

test("leaderboard copy matches sharing state", () => {
  const offUsage = { enabled: ["claude", "codex"], sharing: "off", shared: [] };
  const intro = SW.leaderboardView(status(offUsage, { joined: false })).intro;
  assert.match(intro, /Claude Code and Codex/);
  assert.doesNotMatch(intro, /editors/);
  assert.match(intro, /uploads nothing until you turn on sharing/);

  // Sharing off: no sync button and no stale "Sync failed" or "Syncing…".
  const off = SW.leaderboardView(status(offUsage, { joined: true, error: "HTTP 500" }));
  assert.equal(off.canSync, false);
  assert.equal(off.syncError, "");
  assert.match(off.syncText, /Sharing off/);

  const on = { enabled: ["claude", "codex"], sharing: "all", shared: ["codex"] };
  assert.equal(SW.leaderboardView(status(on, { joined: true, error: "HTTP 500" })).syncText, "Sync failed");
  assert.equal(SW.leaderboardView(status(on, { joined: true })).syncText, "Not synced yet");
  assert.equal(SW.leaderboardView(status(on, { joined: true, lastUpload: NOW - 5 * 60000 }), NOW).syncText, "Synced 5m ago · Codex");
});

test("manual sync reports failures and never runs with sharing off", async () => {
  const on = { enabled: ["claude"], sharing: "all", shared: ["claude"] };
  const off = { enabled: ["claude"], sharing: "off", shared: [] };

  const idle = mockFetch({});
  const skipped = await SW.syncNow(idle.fetch, status(off, { joined: true }));
  assert.equal(skipped.skipped, true);
  assert.equal(idle.calls.length, 0);

  const failed = mockFetch({ "POST /api/leaderboard/sync": [200, status(on, { joined: true, error: "Upload failed (HTTP 503)" })] });
  assert.equal((await SW.syncNow(failed.fetch, status(on))).error, "Upload failed (HTTP 503)");

  const refused = mockFetch({ "POST /api/leaderboard/sync": [409, { error: "sharing is off" }] });
  assert.deepEqual(plain(await SW.syncNow(refused.fetch, status(on))), { status: null, error: "sharing is off" });

  const down = mockFetch({ "POST /api/leaderboard/sync": new TypeError("fetch failed") });
  assert.match((await SW.syncNow(down.fetch, status(on))).error, /isn't running/);

  const ok = mockFetch({ "POST /api/leaderboard/sync": [200, status(on, { joined: true, lastUpload: NOW })] });
  assert.equal((await SW.syncNow(ok.fetch, status(on))).error, "");
});

test("usage saves send one complete object, then refetch status", async () => {
  const next = { enabled: ["claude", "codex"], sharing: "all", shared: ["claude"] };
  const m = mockFetch({ "PUT /api/settings": [200, {}], "GET /api/status": [200, status(next)] });
  const result = await SW.saveUsage(m.fetch, next);
  assert.deepEqual(m.calls.map((c) => `${c.method} ${c.url}`), ["PUT /api/settings", "GET /api/status"]);
  assert.deepEqual(m.calls[0].body, { usage: next });
  assert.equal(m.calls[0].headers["content-type"], "application/json");
  assert.deepEqual(plain(result.settings.usage), next);

  // Server refusal surfaces its message and skips the refetch.
  const bad = mockFetch({ "PUT /api/settings": [400, { error: "shared must be a subset of enabled" }] });
  await assert.rejects(SW.saveUsage(bad.fetch, next), /subset of enabled/);
  assert.equal(bad.calls.length, 1);

  // Invalid objects never leave the page.
  const none = mockFetch({});
  await assert.rejects(SW.saveUsage(none.fetch, { enabled: [], sharing: "all", shared: [] }));
  assert.equal(none.calls.length, 0);
});

test("usage report states", async () => {
  const report = { rows: [], sources: [{ id: "claude", state: "missing", skipped: 0 }] };
  assert.deepEqual(plain(await SW.loadUsage(mockFetch({ "GET /api/usage": [200, report] }).fetch)), { report });
  assert.deepEqual(plain(await SW.loadUsage(mockFetch({}).fetch)), { unavailable: true });
  assert.deepEqual(plain(await SW.loadUsage(mockFetch({ "GET /api/usage": [500, { error: "scan failed" }] }).fetch)), { error: "scan failed" });
  assert.match((await SW.loadUsage(mockFetch({ "GET /api/usage": new TypeError("x") }).fetch)).error, /isn't running/);
  assert.ok((await SW.loadUsage(mockFetch({ "GET /api/usage": [200, { rows: 1 }] }).fetch)).error);
});

test("project dialog filters without losing selections, cancels drafts and saves only its own field", async () => {
  const els = {};
  const $ = id => els[id] ??= {showModal() { this.open = true; }, close() { this.open = false; }};
  const data = {projects:["Editor", "Archive"], settings:{hiddenProjects:["Archive"], projectIds:[]}};
  const calls = [];
  const context = {
    $, data, esc:String, saving:Promise.resolve(), render() {}, loadUsageReport() {},
    usageReport:{report:{candidates:[{project:"Chat",projectId:"c"}, {project:"Repo",projectId:"r",suggested:true}]}},
    apiFetch: async (_, opts) => {
      calls.push(JSON.parse(opts.body));
      return {ok:true, json:async () => data};
    },
  };
  const code = main.join("\n");
  vm.runInNewContext(code.slice(code.indexOf('const dialog = $("projectDialog")'), code.indexOf("async function loadUsageReport()")), context);
  $("manageHidden").onclick();
  assert.match($("pickerList").innerHTML, /value="Archive" checked/);
  $("pickerList").onchange({target:{checked:true,value:"Editor"}});
  $("pickerCancel").onclick();
  assert.equal(calls.length, 0);
  $("manageHidden").onclick();
  assert.equal($("pickerCount").textContent, "1 hidden");
  $("pickerList").onchange({target:{checked:true,value:"Editor"}});
  $("pickerSearch").value = "arch";
  $("pickerSearch").oninput();
  assert.doesNotMatch($("pickerList").innerHTML, /Editor/);
  await $("pickerSave").onclick();
  assert.deepEqual(calls[0], {hiddenProjects:["Archive","Editor"]});
  $("manageProjects").onclick();
  assert.match($("pickerList").innerHTML, /Suggested projects.*Repo.*Other folders.*Chat/s);
  $("pickerList").onchange({target:{checked:true,value:"r"}});
  await $("pickerSave").onclick();
  assert.deepEqual(calls[1], {projectIds:["r"]});
});
