import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { execFileSync, spawn } from "node:child_process";

const off = { enabled: ["claude", "codex"], sharing: "off", shared: [] };
const legacy = { ...off, sharing: "legacy", shared: off.enabled };
const expanded = { ...off, sharing: "all", shared: ["codex"] };

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "swarmly-daemon-"));
  const config = path.join(home, "config.json");
  const token = path.join(home, "leaderboard-token");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return { home, config, token, env: {
    ...process.env, HOME: home, USERPROFILE: home, SWARMLY_HOME: home, SWARMLY_CONFIG: config,
    CLAUDE_CONFIG_DIR: home, CODEX_HOME: home, T3_USERDATA: home, SWARMLY_PORT: "0",
  } };
}

test("offline usage settings are synchronous, honor old links and fail closed", t => {
  const { config, token, env } = fixture(t);
  const read = () => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e",
    'import { readUsageSettings } from "./src/settings.mjs"; console.log(JSON.stringify(readUsageSettings()));',
  ], { env, encoding: "utf8" }));
  assert.deepEqual(read(), off);
  fs.writeFileSync(config, JSON.stringify({ usage: { ...expanded, enabled: ["codex"] } }));
  assert.deepEqual(read(), { ...off, enabled: ["codex"] });
  fs.writeFileSync(config, JSON.stringify({ name: "Custom" }));
  fs.writeFileSync(token, "fixture-token");
  assert.deepEqual(read(), legacy);
  assert.deepEqual(JSON.parse(fs.readFileSync(config)), { name: "Custom" });
  fs.writeFileSync(config, JSON.stringify({ usage: { ...expanded, sharing: "future" } }));
  assert.deepEqual(read(), off);
});

test("legacy migration, atomic settings, retry, and revocation during mock sync", { timeout: 10000 }, async t => {
  const { home, config, token, env } = fixture(t);
  fs.writeFileSync(config, JSON.stringify({ name: "Custom", unrelated: true }));
  fs.writeFileSync(token, "fixture-token");
  fs.mkdirSync(path.join(home, "sessions"));
  const timestamp = new Date().toISOString();
  const write = (originator, models) => {
    const rows = models.map(model => ({
      type: "token_usage_record", timestamp, prompt: "private-canary",
      payload: { response_id: model, model, usage: { input_tokens: 1 } },
    }));
    fs.writeFileSync(path.join(home, "sessions", originator + ".jsonl"), [
      { type: "session_meta", payload: { originator, cwd: "/parent-canary/project-canary" } }, ...rows,
    ].map(row => JSON.stringify(row)).join("\n"));
  };
  write("T3 Code", Array.from({ length: 3000 }, (_, i) => "legacy-" + i));
  write("terminal", ["terminal-only"]);

  const batches = [];
  const existing = new Map();
  let failSecond = false;
  let holdFirst;
  const server = http.createServer(async (req, res) => {
    if (req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { rows } = JSON.parse(body);
      batches.push(rows);
      if (rows.length === 1 && failSecond) {
        res.statusCode = 503;
        return res.end("{}");
      }
      for (const row of rows) existing.set(row.model, row.input);
      if (holdFirst) await holdFirst(res);
    }
    res.end('{"ok":true}');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const child = spawn(process.execPath, ["src/daemon.mjs", "--dry-run"], {
    env: { ...env, SWARMLY_LEADERBOARD_URL: "http://127.0.0.1:" + server.address().port },
  });
  t.after(async () => {
    if (child.exitCode !== null) return;
    const closed = once(child, "close");
    child.kill();
    await closed;
  });
  let output = "";
  let port;
  for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
    output += chunk;
    port = output.match(/Settings: http:\/\/localhost:(\d+)/)?.[1];
    if (port) break;
  }
  assert.ok(port);
  const request = (route, options) => fetch("http://127.0.0.1:" + port + "/api/" + route, options);
  const update = (usage, name = "Custom") => request("settings", {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ usage, name }),
  });
  const sync = async () => (await request("leaderboard/sync", { method: "POST" })).json();

  assert.deepEqual(JSON.parse(fs.readFileSync(config)).usage, legacy);
  await sync();
  assert.ok(batches.length >= 1 && batches.every(rows => rows.length === 3000));
  const count = batches.length;
  const report = await (await request("usage")).json();
  assert.equal(report.rows.length, 3001);
  assert.deepEqual(report.projects, []);
  assert.equal(report.candidates[0].project, "project-canary");
  const projectIds = [report.candidates[0].projectId];
  assert.ok((await request("settings", {method: "PUT", headers: {"content-type":"application/json"}, body: JSON.stringify({projectIds})})).ok);
  const selected = await (await request("usage")).json();
  assert.equal(selected.projects[0].project, "project-canary");
  assert.deepEqual(selected.rows, report.rows);
  assert.doesNotMatch(JSON.stringify(report), /parent-canary/);
  assert.equal(batches.length, count);
  assert.doesNotMatch(JSON.stringify(report), /private-canary/);
  assert.equal((await update({ ...expanded, shared: ["codex", "codex"] }, "Invalid")).status, 400);
  assert.equal((await (await request("status")).json()).settings.name, "Custom");
  assert.equal(JSON.parse(fs.readFileSync(config)).unrelated, true);
  assert.equal((await update(expanded)).status, 200);
  assert.equal((await update(legacy)).status, 400);

  failSecond = true;
  const failed = await sync();
  assert.match(failed.leaderboard.error, /partially completed/);
  assert.deepEqual(batches.slice(count).map(rows => rows.length), [3000, 1]);
  failSecond = false;
  await sync();
  assert.deepEqual(batches.slice(count + 2), batches.slice(count, count + 2));
  assert.equal(existing.size, 3001);
  assert.equal(existing.get("terminal-only"), 1);

  let resume;
  const received = new Promise(resolve => {
    holdFirst = () => new Promise(release => {
      resume = release;
      resolve();
    });
  });
  const pending = sync();
  await received;
  assert.equal((await update(off)).status, 200);
  resume();
  await pending;
  await sync();
  assert.deepEqual(batches.slice(count).map(rows => rows.length), [3000, 1, 3000, 1, 3000]);
  assert.doesNotMatch(JSON.stringify(batches), /private-canary|parent-canary|project-canary|"project"/);
});
