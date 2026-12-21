import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DATA_DIR } from "./paths.mjs";

const sources = ["claude", "codex"];
const configFile = () => process.env.SWARMLY_CONFIG ?? path.join(DATA_DIR, "config.json");

export function defaultUsageSettings(linked = false) {
  return { enabled: [...sources], sharing: linked ? "legacy" : "off", shared: linked ? [...sources] : [] };
}

export function validUsageSettings(usage) {
  const validIds = (ids) => Array.isArray(ids) && new Set(ids).size === ids.length &&
    ids.every((id) => sources.includes(id));
  return !!usage && validIds(usage.enabled) && validIds(usage.shared) &&
    usage.shared.every((id) => usage.enabled.includes(id)) &&
    (usage.sharing === "off" ? usage.shared.length === 0 :
      ["legacy", "all"].includes(usage.sharing) && usage.shared.length > 0);
}

export function storeSettings(settings) {
  const file = configFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function readSettings({ linked, migrate = false } = {}) {
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(configFile(), "utf8"));
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new Error();
  } catch (error) {
    if (error.code !== "ENOENT") {
      return { settings: { usage: defaultUsageSettings() }, error: "Could not read settings. Usage sharing is off." };
    }
    saved = {};
  }
  if (Object.hasOwn(saved, "usage")) {
    if (validUsageSettings(saved.usage)) {
      // A missing token can leave old consent on disk after a failed unlink write.
      // Preserve local choices without carrying that consent to another account.
      if (!linked) saved.usage = { ...saved.usage, sharing: "off", shared: [] };
      return { settings: saved };
    }
    const usage = defaultUsageSettings();
    if (Array.isArray(saved.usage?.enabled)) {
      usage.enabled = sources.filter((id) => saved.usage.enabled.includes(id));
    }
    return { settings: { ...saved, usage }, error: "Invalid usage settings. Usage sharing is off." };
  }
  const settings = { ...saved, usage: defaultUsageSettings(linked) };
  if (migrate && linked) {
    try {
      storeSettings(settings);
    } catch {
      return { settings: { ...saved, usage: defaultUsageSettings() }, error: "Could not save usage settings migration. Usage sharing is off." };
    }
  }
  return { settings };
}

export function readUsageSettings() {
  let linked = false;
  try {
    linked = !!fs.readFileSync(path.join(DATA_DIR, "leaderboard-token"), "utf8").trim();
  } catch {}
  return readSettings({ linked }).settings.usage;
}
