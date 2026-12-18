// Detects VS Code and its forks (VSCodium, Cursor, Windsurf, Trae, Kiro, Void, Positron) and Zed: whether each is running and its most recently used project.
// Everything is read-only, from the process list and each editor's own local state files.
// No accessibility or automation permissions are needed.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

const home = os.homedir();

// Flatpak apps keep their files under ~/.var/app/<app id>/{config,data}/ instead.
function flatpak(kind, name) {
  const root = path.join(home, ".var", "app");
  try {
    return fs.readdirSync(root).map((id) => path.join(root, id, kind, name));
  } catch {
    return [];
  }
}

// Per-user config folders that VS Code-based editors use.
function configDirs(name) {
  if (process.platform === "darwin") return [path.join(home, "Library", "Application Support", name)];
  if (process.platform === "win32") return [path.join(process.env.APPDATA ?? path.join(home, "AppData", "Roaming"), name)];
  return [path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, ".config"), name), ...flatpak("config", name)];
}

function zedDirs() {
  if (process.platform === "darwin") return [path.join(home, "Library", "Application Support", "Zed")];
  if (process.platform === "win32") return [path.join(process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "Zed")];
  return [path.join(process.env.XDG_DATA_HOME ?? path.join(home, ".local", "share"), "zed"), ...flatpak("data", "zed")];
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// VS Code and its forks share one layout: an app bundle on macOS, an executable on Linux and
// Windows, and a config folder named after the app. Each fork only differs in those names.
//   apps: macOS app names · bins: Linux executable names · dirs: config folders
function vscodeFork(id, name, apps, bins, dirs = apps) {
  const any = (list) => [...new Set(list)].map(escape).join("|");
  return {
    id,
    name,
    data: () => dirs.flatMap(configDirs),
    // macOS matches the full path (helpers live under Frameworks/, so only the main process
    // matches); Linux and Windows match the executable name. Windows executables are named
    // after the product (Code.exe, "Code - Insiders.exe", Cursor.exe, "Trae CN.exe").
    process: {
      darwin: new RegExp(`/(?:${any(apps)})\\.app/Contents/MacOS/`),
      linux: new RegExp(`^(?:${any(bins)})$`, "i"),
      win32: new RegExp(`^(?:${any([...bins, ...apps])})\\.exe$`, "i"),
    },
  };
}

export const EDITORS = [
  vscodeFork("vscode", "VS Code", ["Visual Studio Code", "Visual Studio Code - Insiders"], ["code", "code-insiders", "Code - Insiders"], ["Code", "Code - Insiders"]),
  vscodeFork("vscodium", "VSCodium", ["VSCodium", "VSCodium - Insiders"], ["codium", "codium-insiders", "vscodium", "vscodium-insiders"]),
  vscodeFork("cursor", "Cursor", ["Cursor"], ["cursor"]),
  // Cursor's Grok Build app keeps Cursor's config folder.
  vscodeFork("grok-build", "Grok Build", ["Grok Build"], ["grok-build"], ["Cursor"]),
  vscodeFork("windsurf", "Windsurf", ["Windsurf", "Windsurf - Next"], ["windsurf", "windsurf-next"]),
  // Windsurf's successor.
  vscodeFork("devin", "Devin", ["Devin"], ["devin-desktop", "devin"]),
  vscodeFork("trae", "Trae", ["Trae", "Trae CN"], ["trae", "trae-cn"]),
  vscodeFork("kiro", "Kiro", ["Kiro"], ["kiro"]),
  vscodeFork("void", "Void", ["Void"], ["void"]),
  vscodeFork("positron", "Positron", ["Positron"], ["positron"]),
  {
    id: "zed",
    name: "Zed",
    zed: true,
    data: zedDirs,
    process: { darwin: /\/Zed(?: Preview)?\.app\/Contents\/MacOS\/zed$/, linux: /^(zed|zed-editor|zeditor)$/, win32: /^zed\.exe$/i },
  },
];

// ---------- running editors ----------

// ps etime: [[dd-]hh:]mm:ss
export function parseEtime(s) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(s.trim());
  if (!m) return 0;
  const [, d = 0, h = 0, min, sec] = m;
  return ((+d * 24 + +h) * 60 + +min) * 60 + +sec;
}

// Returns { [editorId]: startedAt } for editors with a running main process.
export function runningFromPs(output, platform = process.platform, now = Date.now()) {
  const started = {};
  for (const line of output.split("\n")) {
    const m = /^\s*(\S+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const seconds = parseEtime(m[1]);
    const cmd = m[2].trim();
    const name = path.basename(cmd.split(/\s+/)[0]);
    for (const e of EDITORS) {
      const re = e.process[platform];
      if (!re || !(platform === "darwin" ? re.test(cmd) : re.test(name))) continue;
      // The oldest matching process is the app itself.
      const at = now - seconds * 1000;
      started[e.id] = Math.min(started[e.id] ?? Infinity, at);
    }
  }
  return started;
}

// Linux: read /proc directly, so detection works without the ps command.
// Start times are in clock ticks since boot; Linux fixes user-visible ticks at 100 per second.
export function runningFromProc(proc = "/proc") {
  const boot = Number(/^btime (\d+)$/m.exec(fs.readFileSync(path.join(proc, "stat"), "utf8"))?.[1]) * 1000;
  const lines = [];
  for (const pid of fs.readdirSync(proc)) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const argv0 = fs.readFileSync(path.join(proc, pid, "cmdline"), "latin1").split("\0")[0];
      if (!argv0) continue;
      // Fields after the command name, which is wrapped in parentheses and may contain spaces.
      const stat = fs.readFileSync(path.join(proc, pid, "stat"), "utf8");
      const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
      const startedAt = boot + ticks * 10;
      lines.push({ argv0, startedAt });
    } catch {
      // The process exited while being read.
    }
  }
  const started = {};
  for (const { argv0, startedAt } of lines) {
    const name = path.basename(argv0);
    for (const e of EDITORS) {
      if (e.process.linux.test(name)) started[e.id] = Math.min(started[e.id] ?? Infinity, startedAt);
    }
  }
  return started;
}

const firstSeen = {};
function runningEditors() {
  if (process.platform === "win32") {
    // tasklist has no start time, so count from when Swarmly first saw the editor.
    const out = execFileSync("tasklist", ["/fo", "csv", "/nh"], { encoding: "utf8", timeout: 4000, windowsHide: true });
    const names = new Set(out.split("\n").map((l) => l.split('","')[0].replace(/^"/, "")));
    const running = {};
    for (const e of EDITORS) {
      if ([...names].some((n) => e.process.win32.test(n))) running[e.id] = firstSeen[e.id] ??= Date.now();
      else delete firstSeen[e.id];
    }
    return running;
  }
  if (process.platform === "linux") {
    try {
      return runningFromProc();
    } catch {}
  }
  const out = execFileSync("ps", ["-A", "-o", "etime=", "-o", "args="], { encoding: "utf8", timeout: 4000, maxBuffer: 16 * 1024 * 1024 });
  return runningFromPs(out);
}

// ---------- projects ----------

// "file:///Users/me/my%20app" → "my app"; "….code-workspace" → workspace name.
export function projectName(uri) {
  if (typeof uri !== "string" || !uri) return undefined;
  let p = uri.replace(/[?#].*$/, "").replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "");
  try {
    p = decodeURIComponent(p);
  } catch {}
  const base = p.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  return base?.replace(/\.code-workspace$/, "") || undefined;
}

// VS Code and Cursor keep one folder per workspace under User/workspaceStorage. The one whose
// state database was written last is the window in use.
export function vscodeWorkspaces(dataDir) {
  const root = path.join(dataDir, "User", "workspaceStorage");
  let dirs;
  try {
    dirs = fs.readdirSync(root);
  } catch {
    return [];
  }
  const list = [];
  for (const d of dirs) {
    let at = 0;
    for (const f of ["state.vscdb", "state.vscdb-wal", "workspace.json"]) {
      try {
        at = Math.max(at, fs.statSync(path.join(root, d, f)).mtimeMs);
      } catch {}
    }
    if (at) list.push({ dir: path.join(root, d), at });
  }
  return list.sort((a, b) => b.at - a.at);
}

function readWorkspaceName(dir) {
  try {
    const w = JSON.parse(fs.readFileSync(path.join(dir, "workspace.json"), "utf8"));
    return projectName(w.folder ?? w.workspace ?? w.configuration);
  } catch {
    return undefined;
  }
}

// First absolute path inside a value: newline-separated text, or a binary-encoded path list.
function firstPath(v) {
  const text = Buffer.isBuffer(v) || v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : typeof v === "string" ? v : "";
  return /(?:[A-Za-z]:\\|\/)[^\x00-\x1f]+/.exec(text)?.[0];
}

// Zed lists workspaces in db/<channel>/db.sqlite with a last-used timestamp (UTC).
export function zedWorkspaces(dataDir, limit = 10) {
  const out = [];
  let channels;
  try {
    channels = fs.readdirSync(path.join(dataDir, "db"));
  } catch {
    return out;
  }
  for (const ch of channels) {
    const file = path.join(dataDir, "db", ch, "db.sqlite");
    if (!fs.existsSync(file)) continue;
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const rows = db.prepare(`SELECT * FROM workspaces ORDER BY timestamp DESC LIMIT ?`).all(limit);
      for (const r of rows) {
        const p = firstPath(r.paths) ?? firstPath(r.local_paths) ?? firstPath(r.local_paths_array);
        const name = p && path.basename(p.replace(/[\\/]+$/, ""));
        const at = Date.parse(String(r.timestamp ?? "").replace(" ", "T") + "Z") || 0;
        if (name) out.push({ name, at });
      }
    } catch {
      // Schema changes or a locked database: treat as no project.
    } finally {
      db?.close();
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

// Most recent workspaces of one editor, newest first: [{ name, at }].
function recentWorkspaces(editor, limit) {
  if (editor.zed) return editor.data().flatMap((d) => zedWorkspaces(d, limit)).sort((a, b) => b.at - a.at);
  const out = [];
  const all = editor.data().flatMap(vscodeWorkspaces).sort((a, b) => b.at - a.at);
  for (const w of all) {
    if (out.length >= limit) break;
    const name = readWorkspaceName(w.dir);
    if (name) out.push({ name, at: w.at });
  }
  return out;
}

export const installedEditors = () => EDITORS.filter((e) => e.data().some((d) => fs.existsSync(d)));

// Project names seen recently in any installed editor, for the settings page.
export function editorProjects(limit = 8) {
  return installedEditors().flatMap((e) => recentWorkspaces(e, limit).map((w) => w.name));
}

// Running editors with their current project:
// [{ id, name, running: true, startedAt, activeAt, project }].
export function readEditors({ hidden = [], showProject = true } = {}) {
  const running = runningEditors();
  return EDITORS.filter((e) => running[e.id]).map((e) => {
    const recent = recentWorkspaces(e, 10);
    const current = recent.find((w) => !hidden.includes(w.name));
    return {
      id: e.id,
      name: e.name,
      running: true,
      startedAt: running[e.id],
      activeAt: recent[0]?.at ?? running[e.id],
      project: showProject ? current?.name : undefined,
    };
  });
}
