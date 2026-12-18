import os from "node:os";
import path from "node:path";

// Settings, leaderboard token, usage cache, log and the installed copy of the app live here.
export const DATA_DIR = process.env.T3_DISCORD_HOME ?? path.join(os.homedir(), ".t3code-discord");
export const APP_DIR = path.join(DATA_DIR, "app");
export const LOG_FILE = path.join(DATA_DIR, "daemon.log");
export const PORT = Number(process.env.T3_DISCORD_PORT ?? 4777);
// The shared "T3 Code" Discord app: its name, icons, leaderboard sign-in and /leaderboard command.
export const DEFAULT_CLIENT_ID = "1583426724677427252";
