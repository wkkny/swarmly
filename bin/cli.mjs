#!/usr/bin/env node
// swarmly-discord: show T3 Code on your Discord profile and join the token leaderboard.
//   npx swarmly-discord          set up (install the background service and open settings)
//   npx swarmly-discord start    run in the foreground
//   npx swarmly-discord stop     remove the background service (keeps your settings)
//   npx swarmly-discord status   show what's running
//   npx swarmly-discord usage    print your T3 Code token totals

import { registerCommand, unregisterCommand } from "../src/command.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { APP_DIR, DATA_DIR, LOG_FILE, PORT } from "../src/paths.mjs";

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKG = JSON.parse(fs.readFileSync(path.join(PKG_DIR, "package.json"), "utf8"));
const LABEL = "com.t3code.discord-presence";
const SETTINGS_URL = `http://localhost:${PORT}`;
const isBun = typeof Bun !== "undefined";

const c = (n) => (s) => (process.stdout.isTTY ? `\x1b[${n}m${s}\x1b[0m` : s);
const bold = c(1), dim = c(2), green = c(32), yellow = c(33), red = c(31);
const ok = (s) => console.log(`${green("✓")} ${s}`);
const warn = (s) => console.log(`${yellow("!")} ${s}`);
const fail = (s) => {
  console.error(`${red("✗")} ${s}`);
  process.exit(1);
};

const HELP = `${bold("swarmly-discord")} ${dim(`v${PKG.version}`)}
Show T3 Code on your Discord profile and join the token leaderboard.

  ${bold("swarmly-discord")}          Set up: start in the background at login, open settings
  ${bold("swarmly-discord start")}    Run in the foreground (Ctrl+C to stop)
  ${bold("swarmly-discord stop")}     Stop and remove the background service (keeps settings)
  ${bold("swarmly-discord uninstall")} Stop and remove the service and local CLI link
  ${bold("swarmly-discord status")}   Show what's running
  ${bold("swarmly-discord usage")}    Print your T3 Code token totals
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

const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const services = {
  darwin: {
    file: path.join(os.homedir(), "Library", "LaunchAgents", `${LABEL}.plist`),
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
          return;
        } catch (e) {
          if (i >= 20) throw new Error(`launchctl bootstrap failed: ${String(e.stderr ?? e.message).trim()}`);
          execFileSync("sleep", ["0.5"]);
        }
      }
    },
    remove() {
      const job = `gui/${process.getuid()}/${LABEL}`;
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
      fs.rmSync(this.file, { force: true });
    },
    installed() {
      return fs.existsSync(this.file);
    },
  },
  linux: {
    file: path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "systemd", "user", "swarmly-discord.service"),
    install(cmd) {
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
    },
    remove() {
      try {
        execFileSync("systemctl", ["--user", "disable", "--now", "swarmly-discord.service"], { stdio: "ignore" });
      } catch {}
      fs.rmSync(this.file, { force: true });
      try {
        execFileSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
      } catch {}
    },
    installed() {
      return fs.existsSync(this.file);
    },
  },
  win32: {
    file: path.join(process.env.APPDATA ?? "", "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "swarmly-discord.vbs"),
    pidFile: path.join(DATA_DIR, "daemon.pid"),
    install(cmd) {
      this.stop();
      // A hidden-window launcher in the Startup folder; runs at every login.
      const line = cmd.map((a) => `""${a}""`).join(" ");
      fs.writeFileSync(
        this.file,
        `Set sh = CreateObject("WScript.Shell")\r\nsh.Run "cmd /c ${line} >> ""${LOG_FILE}"" 2>&1", 0, False\r\n`,
      );
      spawn("wscript", [this.file], { detached: true, stdio: "ignore" }).unref();
    },
    stop() {
      // The daemon records its pid; stop the running copy before replacing it.
      try {
        process.kill(Number(fs.readFileSync(this.pidFile, "utf8")));
      } catch {}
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
  if (t3Installed()) ok("T3 Code found");
  else warn("T3 Code's data wasn't found. Open T3 Code at least once; the status appears when it's running.");
  if (await discordRunning()) ok("Discord desktop app is running");
  else warn("Discord desktop app isn't running. Start it; the status appears once it's open (the browser version can't show it).");

  fs.mkdirSync(DATA_DIR, { recursive: true });
  copyApp();
  if (isBun && path.resolve(PKG_DIR) !== path.resolve(APP_DIR)) {
    const cli = path.join(APP_DIR, "bin", "cli.mjs");
    fs.writeFileSync(cli, fs.readFileSync(cli, "utf8").replace(/^#!.*/, "#!/usr/bin/env bun"));
  }
  registerCommand(ok, warn);
  service().install(serviceCommand());
  ok(`Starts automatically at login ${dim(`(${process.platform === "darwin" ? "LaunchAgent" : process.platform === "linux" ? "systemd user service" : "Startup folder"})`)}`);

  const status = await settingsUp(15000);
  if (!status) fail(`It didn't start. See the log: ${LOG_FILE}`);
  ok(`Running. Settings: ${bold(SETTINGS_URL)}`);
  console.log(`\n  Next: on the settings page, click ${bold("Join leaderboard")} to compete on tokens.\n`);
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
  console.log(`T3 Code:   ${s.t3.running ? green(`${s.t3.channel} open`) : dim("not open")}`);
  if (s.activity) console.log(`Showing:   ${[s.activity.name, s.activity.details, s.activity.state].filter(Boolean).join(" · ")}`);
  const lb = s.leaderboard;
  if (lb?.joined && lb.me?.ranks?.week) console.log(`Leaderboard: #${lb.me.ranks.week.rank} this week`);
  else console.log(`Leaderboard: ${lb?.joined ? "joined" : dim("not joined")}`);
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args.find((a) => !a.startsWith("--") || ["--help", "--version"].includes(a)) ?? "setup";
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
    process.argv[1] = fileURLToPath(new URL("../src/usage.mjs", import.meta.url));
    return import("../src/usage.mjs");
  }
  console.log(HELP);
  process.exit(1);
}

main().catch((e) => fail(e.message));
