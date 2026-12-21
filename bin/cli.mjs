#!/usr/bin/env node
// swarmly-discord: show your coding activity on your Discord profile and join the token leaderboard.
//   npx swarmly-discord          interactive menu
//   npx swarmly-discord start    run in the foreground
//   npx swarmly-discord stop     remove the background service (keeps your settings)
//   npx swarmly-discord status   show what's running
//   npx swarmly-discord usage    print your local Claude Code and Codex token totals

import { registerCommand, unregisterCommand } from "../src/command.mjs";
import { installedEditors } from "../src/editors.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { APP_DIR, DATA_DIR, LEGACY_DIR, LOG_FILE, PORT, moveLegacyData } from "../src/paths.mjs";

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKG = JSON.parse(fs.readFileSync(path.join(PKG_DIR, "package.json"), "utf8"));
const LABEL = "app.swarmly.discord";
// LaunchAgent label used up to 0.1.1.
const LEGACY_LABEL = "com.t3code.discord-presence";
const launchAgent = (label) => path.join(os.homedir(), "Library", "LaunchAgents", `${label}.plist`);
const SETTINGS_URL = `http://localhost:${PORT}`;
const isBun = typeof Bun !== "undefined";

const c = (n) => (s) => (process.stdout.isTTY && !("NO_COLOR" in process.env) ? `\x1b[${n}m${s}\x1b[0m` : s);
const bold = c(1), dim = c(2), green = c(32), yellow = c(33), red = c(31);
const ok = (s) => console.log(`${green("✓")} ${s}`);
const warn = (s) => console.log(`${yellow("!")} ${s}`);
const fail = (s) => {
  console.error(`${red("✗")} ${s}`);
  process.exit(1);
};

const HELP = `${bold("swarmly-discord")} ${dim(`v${PKG.version}`)}
Show what you're coding in T3 Code, Zed, or VS Code and its forks on your Discord profile,
and join the token leaderboard.

  ${bold("swarmly-discord")}          Interactive menu (defaults to setup without a terminal)
  ${bold("swarmly-discord setup")}    Set up: start in the background at login, open settings
  ${bold("swarmly-discord start")}    Run in the foreground (Ctrl+C to stop)
  ${bold("swarmly-discord stop")}     Stop and remove the background service (keeps settings)
  ${bold("swarmly-discord uninstall")} Stop and remove the service and local CLI link
  ${bold("swarmly-discord status")}   Show what's running
  ${bold("swarmly-discord usage")}    Print local Claude Code and Codex token totals (no editor or account needed)
  ${bold("swarmly-discord open")}     Open the settings page

Works with npx, bunx, pnpm dlx and yarn dlx. Data lives in ${DATA_DIR}`;

// ---------- checks ----------
async function checkRuntime() {
  try {
    await import("node:sqlite");
  } catch {
    fail(`Needs Node.js 22.13 or later, or Bun. You have ${isBun ? `Bun ${Bun.version}` : `Node.js ${process.versions.node}`}.`);
  }
}

function discordSocketPaths() {
  if (process.platform === "win32") return Array.from({ length: 10 }, (_, i) => `\\\\?\\pipe\\discord-ipc-${i}`);
  const base = (process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || process.env.TEMP || "/tmp").replace(/\/$/, "");
  const dirs = process.platform === "linux" ? ["", "/app/com.discordapp.Discord", "/snap.discord"] : [""];
  return dirs.flatMap((d) => Array.from({ length: 10 }, (_, i) => `${base}${d}/discord-ipc-${i}`));
}

async function discordRunning() {
  for (const p of discordSocketPaths()) {
    const up = await new Promise((res) => {
      const s = net.createConnection(p, () => (s.destroy(), res(true)));
      s.once("error", () => res(false));
    });
    if (up) return true;
  }
  return false;
}

const t3Installed = () => fs.existsSync(path.join(process.env.T3_USERDATA ?? path.join(os.homedir(), ".t3", "userdata"), "statev2.sqlite"));

async function settingsUp(timeoutMs = 0) {
  const until = Date.now() + timeoutMs;
  do {
    try {
      const res = await fetch(`${SETTINGS_URL}/api/status`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return await res.json();
    } catch {}
    if (timeoutMs) await new Promise((r) => setTimeout(r, 500));
  } while (Date.now() < until);
  return null;
}

function openUrl(url) {
  const [cmd, args] =
    process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { detached: true, stdio: "ignore" }).unref();
  } catch {}
}

// ---------- install a stable copy ----------
// npx/bunx/dlx run from a temporary cache that gets cleaned up, so the service runs from a copy.
// Copies file by file: Yarn PnP serves packages from zip archives, where fs.cpSync fails.
function copy(from, to) {
  if (fs.statSync(from).isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) copy(path.join(from, name), path.join(to, name));
  } else {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, fs.readFileSync(from));
  }
}

function copyApp() {
  // Re-running setup from the installed copy keeps it as is.
  if (path.resolve(PKG_DIR) === path.resolve(APP_DIR)) return;
  fs.rmSync(APP_DIR, { recursive: true, force: true });
  for (const item of ["package.json", "src", "web", "bin"]) copy(path.join(PKG_DIR, item), path.join(APP_DIR, item));
}

function serviceCommand() {
  const daemon = path.join(APP_DIR, "src", "daemon.mjs");
  const runtime = process.execPath; // the node or bun that ran this command
  return isBun ? [runtime, daemon] : [runtime, "--no-warnings", daemon];
}

// POSIX shell single-quoting.
const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// Starts the daemon now, detached, appending its output to the log. Used where there's no
// service manager to do it (Linux without systemd, and Windows).
function startDetached(cmd) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const log = fs.openSync(LOG_FILE, "a");
  spawn(cmd[0], cmd.slice(1), { detached: true, stdio: ["ignore", log, log], windowsHide: true }).unref();
  fs.closeSync(log);
}

// Stops a daemon started by startDetached, using the pid file it writes.
function stopByPid() {
  try {
    process.kill(Number(fs.readFileSync(path.join(DATA_DIR, "daemon.pid"), "utf8")));
  } catch {}
}

const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const services = {
  darwin: {
    file: launchAgent(LABEL),
    install(cmd) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(
        this.file,
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>${cmd.map((a) => `<string>${xml(a)}</string>`).join("")}</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(LOG_FILE)}</string>
  <key>StandardErrorPath</key><string>${xml(LOG_FILE)}</string>
</dict></plist>
`,
      );
      const domain = `gui/${process.getuid()}`;
      try {
        execFileSync("launchctl", ["bootout", `${domain}/${LABEL}`], { stdio: "ignore" });
      } catch {}
      // bootout returns before the old job is gone; bootstrap fails until it is.
      for (let i = 0; ; i++) {
        try {
          execFileSync("launchctl", ["bootstrap", domain, this.file], { stdio: "pipe" });
          return "LaunchAgent";
        } catch (e) {
          if (i >= 20) throw new Error(`launchctl bootstrap failed: ${String(e.stderr ?? e.message).trim()}`);
          execFileSync("sleep", ["0.5"]);
        }
      }
    },
    remove() {
      for (const label of [LABEL, LEGACY_LABEL]) {
        const job = `gui/${process.getuid()}/${label}`;
        try {
          execFileSync("launchctl", ["bootout", job], { stdio: "ignore" });
        } catch {}
        // Wait for the job to be gone so the next setup can load it again.
        for (let i = 0; i < 20; i++) {
          try {
            execFileSync("launchctl", ["print", job], { stdio: "ignore" });
            execFileSync("sleep", ["0.5"]);
          } catch {
            break;
          }
        }
        fs.rmSync(launchAgent(label), { force: true });
      }
    },
    stop() {
      this.remove();
    },
    installed() {
      return [LABEL, LEGACY_LABEL].some((label) => fs.existsSync(launchAgent(label)));
    },
  },
  linux: {
    file: path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "systemd", "user", "swarmly-discord.service"),
    // Without a systemd user session (WSL, some distros), a desktop autostart entry is used.
    autostart: path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "autostart", "swarmly-discord.desktop"),
    get script() {
      return path.join(DATA_DIR, "start.sh");
    },
    hasSystemd() {
      try {
        execFileSync("systemctl", ["--user", "show-environment"], { stdio: "ignore", timeout: 5000 });
        return true;
      } catch {
        return false;
      }
    },
    install(cmd) {
      if (!this.hasSystemd()) {
        this.stop();
        fs.writeFileSync(this.script, `#!/bin/sh\nexec ${cmd.map(sh).join(" ")} >> ${sh(LOG_FILE)} 2>&1\n`, { mode: 0o755 });
        fs.mkdirSync(path.dirname(this.autostart), { recursive: true });
        // Desktop entry Exec: a quoted path, escaping \ " ` $ as the spec requires.
        const exec = `"${this.script.replace(/[\\"`$]/g, "\\$&")}"`;
        fs.writeFileSync(this.autostart, `[Desktop Entry]\nType=Application\nName=Swarmly\nComment=Discord status for your editor\nExec=${exec}\nNoDisplay=true\nX-GNOME-Autostart-enabled=true\n`);
        startDetached(cmd);
        return "autostart entry";
      }
      fs.rmSync(this.autostart, { force: true });
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(
        this.file,
        `[Unit]
Description=Swarmly
After=graphical-session.target

[Service]
ExecStart=${cmd.map((a) => `"${a}"`).join(" ")}
Restart=always
RestartSec=10
StandardOutput=append:${LOG_FILE}
StandardError=append:${LOG_FILE}

[Install]
WantedBy=default.target
`,
      );
      execFileSync("systemctl", ["--user", "daemon-reload"]);
      execFileSync("systemctl", ["--user", "enable", "swarmly-discord.service"], { stdio: "ignore" });
      execFileSync("systemctl", ["--user", "restart", "swarmly-discord.service"]);
      return "systemd user service";
    },
    stop() {
      try {
        execFileSync("systemctl", ["--user", "stop", "swarmly-discord.service"], { stdio: "ignore", timeout: 10000 });
      } catch {}
      if (fs.existsSync(this.autostart)) stopByPid();
    },
    remove() {
      this.stop();
      try {
        execFileSync("systemctl", ["--user", "disable", "swarmly-discord.service"], { stdio: "ignore", timeout: 10000 });
      } catch {}
      fs.rmSync(this.file, { force: true });
      fs.rmSync(this.autostart, { force: true });
      fs.rmSync(this.script, { force: true });
      try {
        execFileSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore", timeout: 10000 });
      } catch {}
    },
    installed() {
      return fs.existsSync(this.file) || fs.existsSync(this.autostart);
    },
  },
  win32: {
    file: path.join(process.env.APPDATA ?? "", "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "swarmly-discord.vbs"),
    install(cmd) {
      this.stop();
      // A hidden-window launcher in the Startup folder; runs at every login.
      // cmd /c "<command>": with the whole command in one pair of quotes, cmd strips only those
      // and keeps each argument's own quotes. VBScript escapes a quote by doubling it.
      const command = `cmd /c "${cmd.map((a) => `"${a}"`).join(" ")} >> "${LOG_FILE}" 2>&1"`;
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, `Set sh = CreateObject("WScript.Shell")\r\nsh.Run "${command.replace(/"/g, '""')}", 0, False\r\n`);
      startDetached(cmd);
      return "Startup folder";
    },
    stop() {
      // The daemon records its pid; stop the running copy before replacing it.
      stopByPid();
    },
    remove() {
      this.stop();
      fs.rmSync(this.file, { force: true });
    },
    installed() {
      return fs.existsSync(this.file);
    },
  },
};

function service() {
  const s = services[process.platform];
  if (!s) fail(`Running at login isn't supported on ${process.platform}. Use "swarmly-discord start" instead.`);
  return s;
}

// ---------- commands ----------
async function setup() {
  console.log(`${bold("Swarmly")} ${dim(`v${PKG.version}`)}\n`);
  await checkRuntime();
  ok(`${isBun ? `Bun ${Bun.version}` : `Node.js ${process.versions.node}`}`);
  ok("Local usage tracking needs no editor, Discord or account");
  const editors = [...(t3Installed() ? ["T3 Code"] : []), ...installedEditors().map((e) => e.name)];
  if (editors.length) ok(`Optional Discord presence: found ${editors.join(", ")}`);
  else console.log(dim("  Optional Discord presence: appears while T3 Code, Zed, or VS Code and its forks is open."));
  if (await discordRunning()) ok("Optional Discord presence: Discord desktop app is running");
  else console.log(dim("  Optional Discord presence: start the Discord desktop app to show it (the browser version can't)."));

  if (DATA_DIR === LEGACY_DIR) {
    // The old service still writes to the old folder, so stop it before moving the data.
    services[process.platform]?.stop();
    moveLegacyData();
    ok(`Moved your settings to ${DATA_DIR}`);
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  copyApp();
  if (isBun && path.resolve(PKG_DIR) !== path.resolve(APP_DIR)) {
    const cli = path.join(APP_DIR, "bin", "cli.mjs");
    fs.writeFileSync(cli, fs.readFileSync(cli, "utf8").replace(/^#!.*/, "#!/usr/bin/env bun"));
  }
  registerCommand(ok, warn);
  const how = service().install(serviceCommand());
  ok(`Starts automatically at login ${dim(`(${how})`)}`);

  const status = await settingsUp(15000);
  if (!status) fail(`It didn't start. See the log: ${LOG_FILE}`);
  ok(`Running. Settings: ${bold(SETTINGS_URL)}`);
  console.log(`\n  Usage:        ${bold("swarmly-discord usage")} prints your local totals`);
  console.log(`  Optional:     Discord presence is configured on the settings page`);
  console.log(`  Optional:     ${bold("Join leaderboard")} on the settings page. Nothing is shared until you choose and confirm.\n`);
  if (!process.argv.includes("--no-open")) openUrl(SETTINGS_URL);
}

async function stop() {
  service().remove();
  ok(`Stopped and removed from login items. Your settings are kept in ${DATA_DIR}`);
}

async function status() {
  const s = await settingsUp();
  const svc = services[process.platform]?.installed();
  console.log(`Background service: ${svc ? green("installed") : dim("not installed")}`);
  if (!s) return console.log(`Status: ${red("not running")}`);
  console.log(`Settings:  ${SETTINGS_URL}`);
  console.log(`Discord:   ${s.discord.connected ? green(`connected as ${s.discord.user?.username}`) : yellow(s.discord.error ?? "not connected")}`);
  console.log(`Editor:    ${s.app?.running ? green([s.app.name, s.app.project].filter(Boolean).join(" · ")) : dim("none open")}`);
  if (s.activity) console.log(`Showing:   ${[s.activity.name, s.activity.details, s.activity.state].filter(Boolean).join(" · ")}`);
  const lb = s.leaderboard;
  if (lb?.joined && lb.me?.ranks?.week) console.log(`Leaderboard: #${lb.me.ranks.week.rank} this week`);
  else console.log(`Leaderboard: ${lb?.joined ? "joined" : dim("not joined")}`);
}

async function main() {
  const args = process.argv.slice(2);
  let cmd = args.find((a) => !a.startsWith("--") || ["--help", "--version"].includes(a)) ?? "setup";
  const interactive = process.stdin.isTTY && process.stdout.isTTY && process.env.TERM !== "dumb";
  if ((!args.length && interactive) || cmd === "menu") {
    if (!interactive) fail("The menu needs an interactive terminal. See --help for direct commands.");
    const { actions, choose, showUsage, sourcesScreen } = await import("../src/menu.mjs");
    let live, installed, items;
    // Usage and source controls return to the menu; every other choice runs and exits.
    for (;;) {
      live = await settingsUp();
      installed = services[process.platform]?.installed();
      console.log(`\n  ${bold("Swarmly")}  ${dim("v" + PKG.version)}`);
      console.log(`  ${live ? green("Running") : yellow("Offline")} · Login service ${installed ? "installed" : "not installed"}`);
      if (live) console.log(`  Discord ${live.discord?.connected ? "connected" : "disconnected"} · Editor ${live.app?.running ? live.app.name : "idle"}`);
      console.log();
      items = actions(!!live, installed);
      cmd = await choose(items);
      if (cmd === "usage") {
        await checkRuntime();
        console.log(`\n${await showUsage()}`);
      } else if (cmd === "sources") await sourcesScreen({ base: SETTINGS_URL, choose });
      else break;
    }
    if (cmd === "stop" || cmd === "uninstall") {
      const action = items.find(([id]) => id === cmd);
      console.log(`  ${action[1]}?\n`);
      cmd = await choose([["quit", "Cancel", "Leave everything unchanged"], action]);
    }
    if (cmd === "quit") return;
    if (cmd === "open") console.log(SETTINGS_URL);
  }
  if (cmd === "-h" || cmd === "--help" || cmd === "help") return console.log(HELP);
  if (cmd === "-v" || cmd === "--version") return console.log(PKG.version);
  if (cmd === "setup" || cmd === "install") return setup();
  if (cmd === "start") {
    await checkRuntime();
    return import("../src/daemon.mjs");
  }
  if (cmd === "stop") return stop();
  if (cmd === "uninstall") {
    await stop();
    unregisterCommand();
    return;
  }
  if (cmd === "status") return status();
  if (cmd === "open") return openUrl(SETTINGS_URL);
  if (cmd === "usage") {
    await checkRuntime();
    const { showUsage } = await import("../src/menu.mjs");
    return console.log(await showUsage());
  }
  console.log(HELP);
  process.exit(1);
}

main().catch((e) => fail(e.message));
