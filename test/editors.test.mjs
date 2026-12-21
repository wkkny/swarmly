import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { parseEtime, projectName, runningFromPs, vscodeWorkspaces, zedWorkspaces } from "../src/editors.mjs";

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarmly editors "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("finds running editors from the process list, ignoring helper processes", () => {
  assert.equal(parseEtime("01-02:03:04"), 93784);
  assert.equal(parseEtime("05:06"), 306);
  const now = 1_000_000_000;
  const mac = [
    "   01:00:00 /Applications/Visual Studio Code.app/Contents/MacOS/Electron",
    "   00:10:00 /Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Renderer).app/Contents/MacOS/Code Helper (Renderer) --type=renderer",
    "      00:30 /Applications/Cursor.app/Contents/MacOS/Cursor",
    "   00:20:00 /Applications/VSCodium.app/Contents/MacOS/Electron",
    "   00:15:00 /Applications/Windsurf.app/Contents/MacOS/Electron",
    "   00:14:00 /Applications/Trae CN.app/Contents/MacOS/Electron",
    "   00:13:00 /Applications/Kiro.app/Contents/MacOS/Electron",
    "   00:09:00 /Applications/Grok Build.app/Contents/MacOS/Cursor",
    "   00:08:00 /Applications/Devin.app/Contents/MacOS/Devin",
    "   00:12:00 /Applications/Positron.app/Contents/MacOS/Positron",
    "   00:11:00 /Applications/Windsurf.app/Contents/Frameworks/Windsurf Helper.app/Contents/MacOS/Windsurf Helper",
    "   02:00:00 /Applications/Zed.app/Contents/MacOS/zed",
    "   03:00:00 /Applications/Zed.app/Contents/MacOS/cli",
  ].join("\n");
  assert.deepEqual(runningFromPs(mac, "darwin", now), { vscode: now - 3600e3, vscodium: now - 1200e3, cursor: now - 30e3, windsurf: now - 900e3, trae: now - 840e3, kiro: now - 780e3, positron: now - 720e3, "grok-build": now - 540e3, devin: now - 480e3, zed: now - 7200e3 });
  const linux = "  10:00 /usr/share/code/code --unity-launch\n  05:00 /usr/share/code/code --type=zygote\n  02:00 /usr/share/codium/codium\n  03:00 /opt/Windsurf/windsurf\n  01:00 /usr/bin/vim";
  assert.deepEqual(runningFromPs(linux, "linux", now), { vscode: now - 600e3, vscodium: now - 120e3, windsurf: now - 180e3 });
});

test("names projects from VS Code-style URIs", () => {
  assert.equal(projectName("file:///Users/me/my%20app/"), "my app");
  assert.equal(projectName("file:///Users/me/team.code-workspace"), "team");
  assert.equal(projectName("vscode-remote://ssh-remote%2Bbox/home/me/api"), "api");
  assert.equal(projectName("file:///c%3A/Users/me/web"), "web");
  assert.equal(projectName(undefined), undefined);
});

test("the VS Code workspace written last is the current one", (t) => {
  const data = tmp(t);
  const ws = (id, uri, secondsAgo) => {
    const dir = path.join(data, "User", "workspaceStorage", id);
    fs.mkdirSync(dir, { recursive: true });
    if (uri) fs.writeFileSync(path.join(dir, "workspace.json"), JSON.stringify({ folder: uri }));
    fs.writeFileSync(path.join(dir, "state.vscdb"), "");
    const at = new Date(Date.now() - secondsAgo * 1000);
    for (const f of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, f), at, at);
  };
  ws("a", "file:///Users/me/old", 600);
  ws("b", "file:///Users/me/current", 5);
  ws("c", null, 1); // empty window: no workspace.json
  const list = vscodeWorkspaces(data);
  assert.equal(list.length, 3);
  assert.equal(path.basename(list[0].dir), "c");
  assert.equal(path.basename(list[1].dir), "b");
  assert.deepEqual(vscodeWorkspaces(path.join(data, "missing")), []);
});

test("reads Zed's workspace list in both storage formats", (t) => {
  const data = tmp(t);
  const make = (channel, sql, rows) => {
    fs.mkdirSync(path.join(data, "db", channel), { recursive: true });
    const db = new DatabaseSync(path.join(data, "db", channel, "db.sqlite"));
    db.exec(sql);
    const insert = db.prepare(`INSERT INTO workspaces VALUES (?, ?)`);
    for (const r of rows) insert.run(...r);
    db.close();
  };
  make("0-stable", "CREATE TABLE workspaces (paths TEXT, timestamp TEXT)", [
    ["/Users/me/zed-old", "2026-01-01 10:00:00"],
    ["/Users/me/zed-new\n/Users/me/other", "2026-01-02 10:00:00"],
  ]);
  // Older Zed stored paths as a length-prefixed binary list.
  const blob = Buffer.concat([Buffer.from([1, 0, 0, 0, 0, 0, 0, 0, 15, 0, 0, 0, 0, 0, 0, 0]), Buffer.from("/Users/me/prev/")]);
  make("0-preview", "CREATE TABLE workspaces (local_paths BLOB, timestamp TEXT)", [[blob, "2026-01-03 09:00:00"]]);
  const list = zedWorkspaces(data);
  assert.deepEqual(list.map((w) => w.name), ["prev", "zed-new", "zed-old"]);
  assert.equal(list[0].at, Date.parse("2026-01-03T09:00:00Z"));
});

test("local totals include terminal calls while legacy sync preserves editor scope", (t) => {
  const dir = tmp(t);
  const ts = new Date().toISOString();
  fs.mkdirSync(path.join(dir, "projects", "p"), { recursive: true });
  const claude = (id, entrypoint) => JSON.stringify({ type: "assistant", entrypoint, timestamp: ts, message: { id, model: "m", usage: { input_tokens: 100, output_tokens: 1 } } });
  fs.writeFileSync(path.join(dir, "projects", "p", "s.jsonl"), [claude("a", "t3-code"), claude("b", "claude-vscode"), claude("c", "cli")].join("\n"));
  fs.mkdirSync(path.join(dir, "sessions"));
  const codex = (originator, id) => [
    { type: "session_meta", payload: { originator } },
    { type: "token_usage_record", timestamp: ts, payload: { response_id: id, model: "gpt", usage: { input_tokens: 1000 } } },
  ].map((e) => JSON.stringify(e)).join("\n");
  fs.writeFileSync(path.join(dir, "sessions", "vs.jsonl"), codex("codex_vscode", "x"));
  fs.writeFileSync(path.join(dir, "sessions", "tui.jsonl"), codex("codex-tui", "y"));
  const out = execFileSync(process.execPath, ["--input-type=module", "-e",
    `const { scanUsage } = await import(${JSON.stringify(pathToFileURL(path.resolve("src/usage.mjs")).href)}); console.log(JSON.stringify([await scanUsage(), await scanUsage({scope:"legacy"})]));`],
    { env: { ...process.env, CLAUDE_CONFIG_DIR: dir, CODEX_HOME: dir }, encoding: "utf8" });
  const [all, rows] = JSON.parse(out);
  assert.deepEqual(all.map(({ provider, calls, input }) => [provider, calls, input]), [
    ["claude", 3, 300], ["codex", 2, 2000],
  ]);
  const by = Object.fromEntries(rows.map((r) => [r.provider, r]));
  assert.equal(by.claude.calls, 2);
  assert.equal(by.claude.input, 200);
  assert.equal(by.codex.calls, 1);
  assert.equal(by.codex.input, 1000);
});
