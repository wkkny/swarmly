import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarmly-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "sessions"));
  return {
    env: { ...process.env, HOME: dir, USERPROFILE: dir, SWARMLY_CONFIG: path.join(dir, "config.json"), CODEX_HOME: dir, CLAUDE_CONFIG_DIR: dir, SWARMLY_HOME: dir, T3_USERDATA: dir },
    token: path.join(dir, "leaderboard-token"),
    write(name, events, originator = "T3 Code") {
      const meta = { type: "session_meta", payload: { originator } };
      fs.writeFileSync(path.join(dir, "sessions", name + ".jsonl"), [meta, ...events].map(e => JSON.stringify(e)).join("\n"));
    },
  };
}

const timestamp = new Date().toISOString();
const legacy = (total, input) => ({
  type: "event_msg", timestamp, payload: { type: "token_count", info: {
    total_token_usage: { total_tokens: total }, last_token_usage: { input_tokens: input },
  } },
});
const modern = (id, input) => ({
  type: "token_usage_record", timestamp, payload: { response_id: String(id), model: String(id), usage: { input_tokens: input } },
});

test("forked history counts once and mixed logs retain distinct legacy calls", async t => {
  const f = fixture(t);
  f.write("original", [legacy(10, 10)]);
  f.write("fork", [legacy(10, 10), legacy(30, 20), modern("new", 20), modern("other", 30), legacy(60, 30)]);
  const child = spawn(process.execPath, ["src/usage.mjs"], { env: f.env });
  let output = "";
  child.stdout.on("data", chunk => output += chunk);
  assert.equal((await once(child, "close"))[0], 0);
  assert.match(output, /All time: 60 tokens/);
  assert.match(output, /\s60\s+0\s+3\n/);
});

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

test("sync respects API limits and failed deletion can be retried", { timeout: 10000 }, async t => {
  const f = fixture(t);
  fs.writeFileSync(f.token, "fixture");
  f.write("large", [
    ...Array.from({ length: 3001 }, (_, i) => modern(i, 1)),
    { ...modern("old", 1), timestamp: "2001-01-01T00:00:00Z" },
    { ...modern("future", 1), timestamp: "2099-01-01T00:00:00Z" },
  ]);
  f.write("private", [{ ...modern("terminal-only", 42), prompt: "private-canary" }], "codex-tui");
  const batches = [];
  const devices = new Set();
  let fail = true;
  const mock = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.method === "POST") {
      const sent = JSON.parse(body);
      devices.add(sent.device);
      batches.push(sent.rows);
    }
    if (req.method === "DELETE" && fail) res.statusCode = 503;
    res.end(JSON.stringify({ ok: res.statusCode === 200 }));
  });
  const remote = await listen(mock);
  t.after(() => mock.close());
  const probe = http.createServer();
  const port = await listen(probe);
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, ["src/daemon.mjs", "--dry-run"], {
    env: { ...f.env, SWARMLY_PORT: String(port), SWARMLY_LEADERBOARD_URL: "http://127.0.0.1:" + remote },
  });
  t.after(() => child.kill());
  for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
    if (chunk.toString().includes("Settings:")) break;
  }
  const url = "http://127.0.0.1:" + port + "/api/";
  for (;;) {
    const status = await (await fetch(url + "status")).json();
    if (status.leaderboard.lastUpload) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.deepEqual(batches.map(rows => rows.length), [3000, 1]);
  assert.equal(new Set(batches.flat().map(row => row.model)).size, 3001);
  assert.doesNotMatch(JSON.stringify(batches), /terminal-only|private-canary/);
  // Manual syncs issued together should share one scan and upload.
  const sync = () => fetch(url + "leaderboard/sync", { method: "POST" });
  const results = await Promise.all([sync(), sync(), sync()]);
  assert.ok(results.every(res => res.ok));
  assert.deepEqual(batches.map(rows => rows.length), [3000, 1, 3000, 1]);
  // Every upload names the same random computer ID, kept privately on disk.
  assert.equal(devices.size, 1);
  const [device] = devices;
  assert.match(device, /^[0-9a-f]{32}$/);
  assert.equal(fs.readFileSync(path.join(path.dirname(f.token), "device-id"), "utf8"), device);
  const leave = () => fetch(url + "leaderboard/leave", { method: "POST" });
  assert.equal((await leave()).ok, false);
  assert.equal(fs.readFileSync(f.token, "utf8"), "fixture");
  fail = false;
  assert.equal((await (await leave()).json()).leaderboard.joined, false);
  assert.equal(fs.existsSync(f.token), false);
  const staleSave = await fetch(url + "settings", {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ usage: { enabled: ["codex"], sharing: "all", shared: ["codex"] } }),
  });
  assert.equal(staleSave.status, 400);
});

