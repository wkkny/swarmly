// Swarmly: Discord Rich Presence for your coding activity, with a local settings page.
// Reads T3 Code, VS Code, Cursor and Zed state (read-only) and talks to the Discord desktop client over its
// local IPC socket. No dependencies: Node 22.13+ or Bun (node:sqlite).

import net from "node:net";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import { scanUsage } from "./usage.mjs";
import { readEditors, editorProjects } from "./editors.mjs";
import { DATA_DIR, DEFAULT_CLIENT_ID, PORT } from "./paths.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));


// ---------- runtime options (env) ----------
const env = process.env;
const OPTS = {
  clientId: env.SWARMLY_CLIENT_ID || DEFAULT_CLIENT_ID,
  userData: env.T3_USERDATA ?? path.join(os.homedir(), ".t3", "userdata"),
  pollMs: Number(env.SWARMLY_POLL_MS ?? 3000),
  port: PORT,
  configFile: env.SWARMLY_CONFIG ?? path.join(DATA_DIR, "config.json"),
  leaderboardUrl: (env.SWARMLY_LEADERBOARD_URL ?? "https://swarmly-app.vercel.app").replace(/\/$/, ""),
  tokenFile: path.join(DATA_DIR, "leaderboard-token"),
  usageCache: path.join(DATA_DIR, "cache", "usage.json"),
  uploadMs: 5 * 60_000,
  debug: env.SWARMLY_DEBUG === "1" || process.argv.includes("--debug"),
  dryRun: process.argv.includes("--dry-run") || process.argv.includes("--once"),
};

const log = (...a) => console.log(new Date().toISOString(), ...a);
const dbg = (...a) => OPTS.debug && log("[debug]", ...a);


// ---------- user settings (edited from the web page) ----------
const DEFAULTS = {
  enabled: true,
  verb: "playing", // Discord's fixed verbs: playing · watching · listening · competing
  name: "Swarmly", // bold name after the verb; any text
  memberList: "name", // what the member list shows after the verb: name · details · state
  details: "Working on {project}",
  state: "{rank} on the weekly leaderboard",
  noProject: "last", // "last": show the last project you worked in · "hide": leave project lines out
  hiddenProjects: [], // skipped during project lookup
  showIcon: true,
  iconText: "",
  showTimer: true,
  timerFrom: "app", // "app": since the editor started · "project": since you switched project
  buttonLabel: "",
  buttonUrl: "",
};

// Discord activity types and status_display_type values.
const VERBS = { playing: 0, listening: 2, watching: 3, competing: 5 };
const MEMBER_LIST = { name: 0, state: 1, details: 2 };

let settings = loadSettings();

function loadSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(OPTS.configFile, "utf8")) };
  } catch {
    return { ...DEFAULTS };
  }
}

function sanitize(input) {
  const s = { ...settings };
  const str = (v, n) => String(v ?? "").slice(0, n);
  if ("enabled" in input) s.enabled = !!input.enabled;
  if (Object.hasOwn(VERBS, input.verb)) s.verb = input.verb;
  if ("name" in input) s.name = str(input.name, 128);
  if (Object.hasOwn(MEMBER_LIST, input.memberList)) s.memberList = input.memberList;
  if ("details" in input) s.details = str(input.details, 128);
  if ("state" in input) s.state = str(input.state, 128);
  if (["last", "hide"].includes(input.noProject)) s.noProject = input.noProject;
  if (Array.isArray(input.hiddenProjects)) s.hiddenProjects = input.hiddenProjects.map((p) => str(p, 200)).filter(Boolean);
  if ("showIcon" in input) s.showIcon = !!input.showIcon;
  if ("iconText" in input) s.iconText = str(input.iconText, 128);
  if ("showTimer" in input) s.showTimer = !!input.showTimer;
  if (["app", "project"].includes(input.timerFrom)) s.timerFrom = input.timerFrom;
  if ("buttonLabel" in input) s.buttonLabel = str(input.buttonLabel, 32);
  if ("buttonUrl" in input) s.buttonUrl = str(input.buttonUrl, 512);
  return s;
}

function saveSettings(input) {
  settings = sanitize(input);
  fs.mkdirSync(path.dirname(OPTS.configFile), { recursive: true });
  fs.writeFileSync(OPTS.configFile, JSON.stringify(settings, null, 2) + "\n");
}

// ---------- T3 Code state ----------
// server-runtime.json is written by the running T3 Code server; null when T3 Code is closed.
function readRuntime() {
  try {
    const rt = JSON.parse(fs.readFileSync(path.join(OPTS.userData, "server-runtime.json"), "utf8"));
    process.kill(rt.pid, 0);
    return rt;
  } catch {
    return null;
  }
}

let db;
const openDb = () => (db ??= new DatabaseSync(path.join(OPTS.userData, "statev2.sqlite"), { readOnly: true }));
function projectTitles() {
  return openDb()
    .prepare(`SELECT title FROM projection_projects WHERE deleted_at IS NULL AND title <> 'No project' ORDER BY updated_at DESC`)
    .all()
    .map((r) => r.title);
}

// Most recently active top-level thread that belongs to a real, not-hidden project.
function recentProject(hidden) {
  return openDb()
    .prepare(
      `SELECT p.title, t.updated_at FROM orchestration_v2_projection_threads t
         JOIN projection_projects p ON p.project_id = t.project_id
        WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND p.deleted_at IS NULL AND p.title <> 'No project'
          AND json_extract(t.payload_json,'$.lineage.relationshipToParent') IS NULL
          AND p.title NOT IN (SELECT value FROM json_each(?))
        ORDER BY t.updated_at DESC LIMIT 1`,
    )
    .get(JSON.stringify(hidden));
}

function readT3() {
  const rt = readRuntime();
  if (!rt) return null;
  const recent = recentProject(settings.hiddenProjects);
  const nightly = /nightly/i.test(rt.serverVersion ?? "");
  const startedAt = Date.parse(rt.startedAt) || Date.now();
  return {
    id: "t3",
    name: "T3 Code",
    running: true,
    channel: nightly ? "Nightly" : "Stable",
    version: rt.serverVersion ?? "",
    startedAt,
    activeAt: Math.max(startedAt, Date.parse(recent?.updated_at) || 0),
    project: settings.noProject === "last" ? recent?.title : undefined,
  };
}

// Every running app, most recently used first. Discord shows the first one.
let lastT3 = null;
function readApps() {
  try {
    lastT3 = readT3();
  } catch (e) {
    // Keep the previous T3 Code state on a transient read error.
    dbg("T3 Code state read failed:", e.message);
    db?.close?.();
    db = undefined;
  }
  let editors = [];
  try {
    editors = readEditors({ hidden: settings.hiddenProjects, showProject: settings.noProject === "last" });
  } catch (e) {
    dbg("editor detection failed:", e.message);
  }
  return [lastT3, ...editors].filter(Boolean).sort((a, b) => b.activeAt - a.activeAt);
}

// ---------- presence ----------
const clip = (s, n = 128) => (s && s.length > n ? s.slice(0, n - 1) + "…" : s);

// Missing variables hide their line, including legacy {thread} templates.
function fill(template, vars) {
  if (!template?.trim()) return undefined;
  let missing = false;
  const out = template.replace(/\{(\w+)\}/g, (m, k) => {
    if (!(k in vars)) return m;
    if (!vars[k]) missing = true;
    return vars[k] ?? "";
  });
  const text = out.trim();
  // Discord rejects details/state shorter than 2 characters.
  return missing || text.length < 2 ? undefined : clip(text);
}

let projectSince = { project: undefined, at: Date.now() };

function buildActivity(app) {
  if (!settings.enabled || !app?.running) return null;
  const key = `${app.id}:${app.project}`;
  if (key !== projectSince.project) projectSince = { project: key, at: Date.now() };

  const vars = { project: app.project, app: app.name, thread: undefined, channel: app.channel, version: app.version, ...rankVars() };
  const activity = {
    type: VERBS[settings.verb],
    name: fill(settings.name, vars) ?? "Swarmly",
    status_display_type: MEMBER_LIST[settings.memberList],
  };
  const details = fill(settings.details, vars);
  const state = fill(settings.state, vars);
  if (details) activity.details = details;
  if (state) activity.state = state;
  if (settings.showTimer) {
    activity.timestamps = { start: settings.timerFrom === "project" ? projectSince.at : app.startedAt };
  }
  if (settings.showIcon) {
    activity.assets = { large_image: OPTS.leaderboardUrl + "/bee.png" };
    const text = fill(settings.iconText, vars);
    if (text) activity.assets.large_text = text;
  }
  if (settings.buttonLabel.trim() && /^https?:\/\//.test(settings.buttonUrl)) {
    activity.buttons = [{ label: settings.buttonLabel.trim(), url: settings.buttonUrl }];
  }
  return activity;
}

// ---------- Discord IPC ----------
const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 };

function ipcPaths() {
  const base =
    process.platform === "win32"
      ? "\\\\?\\pipe\\"
      : (env.XDG_RUNTIME_DIR || env.TMPDIR || env.TMP || env.TEMP || "/tmp").replace(/\/$/, "") + "/";
  const dirs = process.platform === "linux" ? ["", "app/com.discordapp.Discord/", "snap.discord/"] : [""];
  return dirs.flatMap((d) => Array.from({ length: 10 }, (_, i) => `${base}${d}discord-ipc-${i}`));
}

function encode(op, data) {
  const json = Buffer.from(JSON.stringify(data));
  const head = Buffer.alloc(8);
  head.writeInt32LE(op, 0);
  head.writeInt32LE(json.length, 4);
  return Buffer.concat([head, json]);
}

class DiscordIPC {
  sock = null;
  ready = false;
  user = null;
  lastError = null;
  buf = Buffer.alloc(0);

  async connect() {
    for (const p of ipcPaths()) {
      const sock = await new Promise((res) => {
        const s = net.createConnection(p, () => res(s));
        s.once("error", () => res(null));
      });
      if (!sock) continue;
      this.sock = sock;
      this.buf = Buffer.alloc(0);
      sock.on("data", (d) => this.onData(d));
      sock.on("close", () => {
        if (this.ready) log("Discord disconnected");
        this.sock = null;
        this.ready = false;
      });
      sock.on("error", () => {});
      try {
        await new Promise((res, rej) => {
          this.onReady = res;
          this.onFail = rej;
          sock.write(encode(OP.HANDSHAKE, { v: 1, client_id: OPTS.clientId }));
          setTimeout(() => rej(new Error("Discord didn't answer; retrying")), 5000);
        });
      } catch (e) {
        // Close the half-open connection so the next attempt starts clean.
        sock.destroy();
        this.sock = null;
        throw e;
      }
      return;
    }
    throw new Error("Discord isn't running");
  }

  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 8) {
      const op = this.buf.readInt32LE(0);
      const len = this.buf.readInt32LE(4);
      if (this.buf.length < 8 + len) break;
      const msg = JSON.parse(this.buf.subarray(8, 8 + len).toString());
      this.buf = this.buf.subarray(8 + len);
      if (op === OP.PING) this.sock?.write(encode(OP.PONG, msg));
      else if (op === OP.CLOSE) {
        this.onFail?.(new Error(`Discord closed the connection: ${msg.message ?? msg.code}`));
        this.sock?.destroy();
      } else if (msg.evt === "READY") {
        this.ready = true;
        this.lastError = null;
        this.user = msg.data?.user ?? null;
        log(`Connected to Discord as ${this.user?.username ?? "?"}`);
        this.onReady?.();
      } else if (msg.evt === "ERROR") {
        this.lastError = msg.data?.message ?? "Unknown Discord error";
        log("Discord error:", this.lastError);
      } else dbg("discord:", msg.cmd, msg.evt ?? "");
    }
  }

  setActivity(activity) {
    if (!this.ready) return;
    this.sock.write(
      encode(OP.FRAME, {
        cmd: "SET_ACTIVITY",
        args: { pid: process.pid, activity: activity ?? undefined },
        nonce: crypto.randomUUID(),
      }),
    );
  }

  close() {
    this.sock?.end();
  }
}

// ---------- main loop ----------
const ipc = new DiscordIPC();
let last = "";
let current = { app: { running: false }, apps: [], activity: null, discordError: null, updatedAt: 0 };

async function tick() {
  const apps = readApps();
  const app = apps[0] ?? { running: false };
  const activity = buildActivity(app);
  current = { ...current, app, apps, activity, updatedAt: Date.now() };

  const key = JSON.stringify(activity);
  if (OPTS.dryRun) {
    if (key !== last) log("activity:", JSON.stringify(activity, null, 2));
    last = key;
    return;
  }

  if (!ipc.ready) {
    try {
      await ipc.connect();
      last = "";
      current.discordError = null;
    } catch (e) {
      current.discordError = e.message;
      dbg(e.message);
      return;
    }
  }
  if (key !== last) {
    ipc.setActivity(activity);
    dbg("set activity", key);
    last = key;
  }
}

let timer;
let ticking = Promise.resolve();
function runTick() {
  clearTimeout(timer);
  ticking = ticking
    .then(tick)
    .catch((e) => log("tick error:", e.message))
    .finally(() => (timer = setTimeout(runTick, OPTS.pollMs)));
  return ticking;
}

// ---------- leaderboard ----------
const lb = {
  token: readToken(),
  linking: null, // { code, url, until }
  me: null, // { user, ranks } from /api/me
  lastUpload: null,
  error: null,
};

function readToken() {
  try {
    return fs.readFileSync(OPTS.tokenFile, "utf8").trim() || null;
  } catch {
    return null;
  }
}

function writeToken(token) {
  lb.token = token;
  fs.mkdirSync(path.dirname(OPTS.tokenFile), { recursive: true });
  if (token) fs.writeFileSync(OPTS.tokenFile, token, { mode: 0o600 });
  else fs.rmSync(OPTS.tokenFile, { force: true });
}

const fmtTokens = (n) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(n >= 1e10 ? 1 : 2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 1 : 2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n);

// {rank} {tokens} = 7 days; {rankToday} {tokensToday}; {rankAll} {tokensAll}
function rankVars() {
  const r = lb.me?.ranks ?? {};
  const v = (x, f) => (x ? f(x) : undefined);
  return {
    rank: v(r.week, (x) => `#${x.rank}`),
    tokens: v(r.week, (x) => fmtTokens(x.total)),
    rankToday: v(r.today, (x) => `#${x.rank}`),
    tokensToday: v(r.today, (x) => fmtTokens(x.total)),
    rankAll: v(r.all, (x) => `#${x.rank}`),
    tokensAll: v(r.all, (x) => fmtTokens(x.total)),
  };
}

async function api(method, pathname, body) {
  const token = lb.token;
  const res = await fetch(`${OPTS.leaderboardUrl}${pathname}`, {
    method,
    headers: { authorization: `Bearer ${lb.token}`, ...(body && { "content-type": "application/json" }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 401 && token === lb.token && method !== "DELETE") {
    log("Leaderboard token was rejected; sign in again to rejoin");
    writeToken(null);
    lb.me = null;
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

let activeSync = null;

async function syncLeaderboard() {
  while (activeSync) {
    if (activeSync.token === lb.token) return activeSync.promise;
    await activeSync.promise;
  }
  if (!lb.token) return;
  const promise = uploadUsage().finally(() => { activeSync = null; });
  activeSync = { token: lb.token, promise };
  return promise;
}

async function uploadUsage() {
  const token = lb.token;
  if (!token) return;
  try {
    const rows = await scanUsage({ cacheFile: OPTS.usageCache });
    // Mirror the inclusive UTC window and request limit in site/src/app/api/usage.
    const now = Date.now();
    const dayAt = (offset) => new Date(now + offset * 86400_000).toISOString().slice(0, 10);
    const min = dayAt(-800), max = dayAt(1);
    const eligible = rows.filter(({ day }) => day >= min && day <= max);
    for (let i = 0; i < eligible.length; i += 3000) {
      if (token !== lb.token) return;
      await api("POST", "/api/usage", { rows: eligible.slice(i, i + 3000) });
    }
    if (token !== lb.token) return;
    lb.lastUpload = Date.now();
    const me = await api("GET", "/api/me");
    if (token !== lb.token) return;
    lb.me = me;
    lb.error = null;
    dbg("leaderboard synced", rows.length, "rows");
  } catch (e) {
    if (token !== lb.token && lb.token) return;
    lb.error = e.message;
    log("Leaderboard sync failed:", e.message);
  }
}

function startLinking() {
  // A retry may open another browser while the original tab is still authorizing.
  if (lb.linking && Date.now() < lb.linking.until) return lb.linking.url;
  lb.error = null;
  const code = crypto.randomBytes(16).toString("hex");
  lb.linking = { code, url: `${OPTS.leaderboardUrl}/link?code=${code}`, until: Date.now() + 10 * 60_000 };
  (async () => {
    while (lb.linking?.code === code && Date.now() < lb.linking.until) {
      await new Promise((r) => setTimeout(r, 2000));
      try {
        const res = await fetch(`${OPTS.leaderboardUrl}/api/link/poll?code=${code}`, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error();
        const json = await res.json();
        if (lb.linking?.code !== code || Date.now() >= lb.linking.until) break;
        lb.error = null;
        if (json.token) {
          writeToken(json.token);
          lb.linking = null;
          log("Joined the leaderboard");
          await syncLeaderboard();
          runTick();
          return;
        }
      } catch {
        if (lb.linking?.code === code) lb.error = "Couldn’t reach the leaderboard. Retrying…";
      }
    }
    if (lb.linking?.code === code) {
      lb.linking = null;
      lb.error = "Sign-in expired. Start again to get a new link.";
    }
  })();
  return lb.linking.url;
}

async function leaveLeaderboard() {
  if (!lb.token) throw new Error("Sign in again to delete your account.");
  const result = await api("DELETE", "/api/me");
  if (result.ok !== true) throw new Error("Deletion was not confirmed.");
  writeToken(null);
  lb.me = null;
  lb.lastUpload = null;
  lb.error = null;
}

function leaderboardStatus() {
  return {
    url: OPTS.leaderboardUrl,
    joined: !!lb.token,
    linking: !!lb.linking,
    me: lb.me,
    lastUpload: lb.lastUpload,
    error: lb.error,
  };
}

// ---------- settings page ----------
function status() {
  return {
    settings,
    defaults: DEFAULTS,
    projects: [...new Set([...(current.app.running || db ? safe(projectTitles, []) : []), ...safe(editorProjects, [])])],
    app: current.app,
    apps: current.apps,
    activity: current.activity,
    discord: {
      connected: ipc.ready,
      user: ipc.user && {
        username: ipc.user.username,
        globalName: ipc.user.global_name,
        avatar: ipc.user.avatar
          ? `https://cdn.discordapp.com/avatars/${ipc.user.id}/${ipc.user.avatar}.png?size=128`
          : null,
      },
      error: current.discordError ?? ipc.lastError,
    },
    leaderboard: leaderboardStatus(),
    updatedAt: current.updatedAt,
  };
}

function safe(fn, fallback) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function readBody(req) {
  return new Promise((res, rej) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 64_000) req.destroy();
    });
    req.on("end", () => res(data));
    req.on("error", rej);
  });
}

function startServer() {
  const page = path.join(HERE, "..", "web", "index.html");
  const server = http.createServer(async (req, res) => {
    const send = (code, body, type = "application/json") => {
      res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
      res.end(type === "application/json" ? JSON.stringify(body) : body);
    };
    // Only same-origin requests may change settings (blocks other sites from POSTing to localhost).
    const host = req.headers.host ?? "";
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) return send(403, { error: "forbidden" });

    try {
      if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
        return send(200, fs.readFileSync(page, "utf8"), "text/html; charset=utf-8");
      }
      if (req.method === "GET" && req.url === "/bee.png") {
        return send(200, fs.readFileSync(path.join(HERE, "..", "web", "bee.png")), "image/png");
      }
      if (req.method === "GET" && req.url === "/api/status") return send(200, status());
      if (req.method === "PUT" && req.url === "/api/settings") {
        if (req.headers["content-type"] !== "application/json") return send(415, { error: "json only" });
        const origin = req.headers.origin;
        if (origin && origin !== `http://${host}`) return send(403, { error: "forbidden" });
        saveSettings(JSON.parse(await readBody(req)));
        await runTick();
        return send(200, status());
      }
      if (req.method === "POST" && req.url?.startsWith("/api/leaderboard/")) {
        const origin = req.headers.origin;
        if (origin && origin !== `http://${host}`) return send(403, { error: "forbidden" });
        if (req.url === "/api/leaderboard/join") return send(200, { url: startLinking() });
        if (req.url === "/api/leaderboard/sync") {
          await syncLeaderboard();
          await runTick();
          return send(200, status());
        }
        if (req.url === "/api/leaderboard/leave") {
          await leaveLeaderboard();
          await runTick();
          return send(200, status());
        }
      }
      send(404, { error: "not found" });
    } catch (e) {
      send(400, { error: e.message });
    }
  });
  server.on("error", (e) => log(`Settings page unavailable: ${e.message}`));
  server.listen(OPTS.port, "127.0.0.1", () => log(`Settings: http://localhost:${OPTS.port}`));
}

// ---------- start ----------
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    ipc.setActivity(null);
    setTimeout(() => {
      ipc.close();
      process.exit(0);
    }, 200);
  });
}

log(`swarmly-discord started${OPTS.dryRun ? " (dry-run)" : ""}`);
if (!OPTS.dryRun) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, "daemon.pid"), String(process.pid));
}

if (process.argv.includes("--once")) {
  await tick();
  process.exit(0);
}
startServer();
runTick();
syncLeaderboard().then(() => runTick());
setInterval(() => syncLeaderboard().then(() => runTick()), OPTS.uploadMs);
