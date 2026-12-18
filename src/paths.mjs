import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME_DIR = path.join(os.homedir(), ".swarmly");
// Versions up to 0.1.1 kept their data here. Setup moves it to HOME_DIR.
export const LEGACY_DIR = path.join(os.homedir(), ".t3code-discord");
const CUSTOM_DIR = process.env.SWARMLY_HOME;

// Settings, leaderboard token, usage cache, log and the installed copy of the app live here.
// These are live bindings: moveLegacyData() repoints them for modules that import them.
export let DATA_DIR, APP_DIR, LOG_FILE;
function useDir(dir) {
  DATA_DIR = dir;
  APP_DIR = path.join(dir, "app");
  LOG_FILE = path.join(dir, "daemon.log");
}
useDir(CUSTOM_DIR ?? (!fs.existsSync(HOME_DIR) && fs.existsSync(LEGACY_DIR) ? LEGACY_DIR : HOME_DIR));

// Call only after the background service has stopped, since it writes to the old folder.
export function moveLegacyData() {
  if (DATA_DIR !== LEGACY_DIR) return false;
  fs.renameSync(LEGACY_DIR, HOME_DIR);
  useDir(HOME_DIR);
  return true;
}

export const PORT = Number(process.env.SWARMLY_PORT ?? 4777);
// The shared Swarmly Discord app: its icons, leaderboard sign-in and /leaderboard command.
export const DEFAULT_CLIENT_ID = "1583426724677427252";
