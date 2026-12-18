import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { APP_DIR } from "./paths.mjs";

const dir = path.join(os.homedir(), ".local", "bin");
const link = path.join(dir, "swarmly-discord");
const target = path.resolve(APP_DIR, "bin", "cli.mjs");

function ownsLink() {
  return fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() &&
    fs.readlinkSync(link) === target;
}

export function registerCommand(ok, warn) {
  if (process.platform === "win32") return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    // copyApp writes plain files without preserving executable permissions.
    fs.chmodSync(target, 0o755);
    if (!ownsLink()) fs.symlinkSync(target, link);
    if ((process.env.PATH ?? "").split(path.delimiter).some(p => p && path.resolve(p) === dir)) {
      ok("Command available: swarmly-discord");
    } else {
      warn('Installed ~/.local/bin/swarmly-discord. Add this to your shell profile and run it now: export PATH="$HOME/.local/bin:$PATH"');
    }
  } catch (error) {
    if (error.code === "EEXIST") warn(`Kept existing ${link}. Use npx swarmly-discord instead.`);
    else warn(`Could not install ${link}: ${error.message}. Use npx swarmly-discord instead.`);
  }
}

export function unregisterCommand() {
  if (process.platform !== "win32" && ownsLink()) fs.unlinkSync(link);
}
