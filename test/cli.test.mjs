import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawnSync } from "node:child_process";

const CLI = path.resolve("bin/cli.mjs");

// Isolated profile: temp HOME, data dir, harness roots and an unused port. Nothing here can
// reach a real daemon, service or log.
async function profile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarmly-cli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const probe = net.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const env = {
    ...process.env, HOME: dir, USERPROFILE: dir, SWARMLY_HOME: path.join(dir, "swarmly"), SWARMLY_PORT: String(port),
    CLAUDE_CONFIG_DIR: path.join(dir, "claude"), CODEX_HOME: path.join(dir, "codex"), T3_USERDATA: dir, NO_COLOR: "1",
  };
  delete env.TERM;
  return { dir, env, run: (...args) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8", input: "", timeout: 30_000 }) };
}

const claudeCall = (id, timestamp, model, extra = {}) =>
  JSON.stringify({
    type: "assistant", timestamp, entrypoint: "cli", prompt: "private-canary", cwd: "/secret/project-canary", ...extra,
    message: { id, model, usage: { input_tokens: 100, cache_creation_input_tokens: 10, cache_read_input_tokens: 30, output_tokens: 20 } },
  });

test("usage works from a terminal-only profile with no service, editor, Discord or network", async (t) => {
  const p = await profile(t);
  fs.mkdirSync(path.join(p.dir, "claude", "projects", "secret-project-canary"), { recursive: true });
  const now = new Date().toISOString();
  fs.writeFileSync(
    path.join(p.dir, "claude", "projects", "secret-project-canary", "a.jsonl"),
    [claudeCall("a", now, "claude-test"), claudeCall("old", "2020-01-01T00:00:00Z", "claude-test")].join("\n"),
  );
  const res = p.run("usage");
  assert.equal(res.status, 0, res.stderr);
  const out = res.stdout;
  assert.match(out, /Today ·/);
  assert.match(out, /Today[^\n]*\n {2}Total +160\n {2}Claude Code +160\n/);
  assert.match(out, /Claude Code +320\n/);
  assert.match(out, /All time[^\n]*\n {2}Total +320\n/);
  assert.doesNotMatch(out, /partial/);
  assert.match(out, /claude-test +320\n/);
  // Codex has no log folder: reported as missing, not as zero.
  assert.match(out, /Codex +no logs found/);
  assert.doesNotMatch(out, /\x1b|\x07/);
  assert.match(out, /Choose projects/);
  assert.doesNotMatch(out, /project-canary/);
  assert.doesNotMatch(out + res.stderr, /private-canary|secret|swarmly-cli-/);
  // The report neither contacts nor creates a service.
  assert.ok(!fs.existsSync(path.join(p.dir, "swarmly", "daemon.log")));
  assert.ok(!fs.existsSync(path.join(p.dir, "Library")));
});

test("usage without any logs shows actionable states and no fabricated totals", async (t) => {
  const p = await profile(t);
  const res = p.run("usage");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Claude Code +no logs found/);
  assert.match(res.stdout, /Codex +no logs found/);
  assert.match(res.stdout, /Total +0\n/);
  assert.match(res.stdout, /nothing was measured/);
});

test("existing commands stay registered and the menu refuses a non-interactive terminal", async (t) => {
  const p = await profile(t);
  const help = p.run("--help").stdout;
  for (const cmd of ["setup", "start", "stop", "uninstall", "status", "usage", "open"]) assert.match(help, new RegExp(`swarmly-discord ${cmd}\\b`));
  assert.equal(p.run("--version").stdout.trim(), JSON.parse(fs.readFileSync("package.json", "utf8")).version);
  const menu = p.run("menu");
  assert.notEqual(menu.status, 0);
  assert.match(menu.stderr, /interactive terminal/);
  const status = p.run("status");
  assert.match(status.stdout, /not running/);
});
