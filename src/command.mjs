import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { APP_DIR, LEGACY_DIR } from "./paths.mjs";

const win = process.platform === "win32";
// Windows adds %LOCALAPPDATA%\Microsoft\WindowsApps to every user's PATH by default.
const dir = win
  ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "Microsoft", "WindowsApps")
  : path.join(os.homedir(), ".local", "bin");
const link = path.join(dir, win ? "swarmly-discord.cmd" : "swarmly-discord");
// APP_DIR can move during setup, so resolve the target on each call.
const target = () => path.resolve(APP_DIR, "bin", "cli.mjs");
const legacyTarget = path.resolve(LEGACY_DIR, "app", "bin", "cli.mjs");
const MARK = "rem Added by Swarmly";

function linkTarget() {
  return fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() ? fs.readlinkSync(link) : undefined;
}

// Only touch a command file Swarmly created.
function ownsLink() {
  if (win) {
    try {
      return fs.readFileSync(link, "utf8").includes(MARK);
    } catch {
      return false;
    }
  }
  return [target(), legacyTarget].includes(linkTarget());
}

const onPath = () => {
  const norm = (p) => (win ? path.resolve(p).toLowerCase() : path.resolve(p));
  return (process.env.PATH ?? "").split(path.delimiter).some((p) => p && norm(p) === norm(dir));
};

export function registerCommand(ok, warn) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (win) {
      if (fs.existsSync(link) && !ownsLink()) throw Object.assign(new Error("exists"), { code: "EEXIST" });
      // A batch file that runs the installed copy with the same runtime that ran setup.
      fs.writeFileSync(link, `@echo off\r\n${MARK}\r\n"${process.execPath}" "${target()}" %*\r\n`);
    } else {
      // copyApp writes plain files without preserving executable permissions.
      fs.chmodSync(target(), 0o755);
      if (linkTarget() === legacyTarget) fs.unlinkSync(link);
      if (!ownsLink()) fs.symlinkSync(target(), link);
    }
    if (onPath()) ok("Command available: swarmly-discord");
    else if (win) warn(`Installed ${link}, but that folder isn't on your PATH. Use npx swarmly-discord instead.`);
    else warn('Installed ~/.local/bin/swarmly-discord. Add this to your shell profile and run it now: export PATH="$HOME/.local/bin:$PATH"');
  } catch (error) {
    if (error.code === "EEXIST") warn(`Kept existing ${link}. Use npx swarmly-discord instead.`);
    else warn(`Could not install ${link}: ${error.message}. Use npx swarmly-discord instead.`);
  }
}

export function unregisterCommand() {
  if (ownsLink()) fs.unlinkSync(link);
}
