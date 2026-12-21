import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const manifests = ["package.json", "pyproject.toml", "Cargo.toml", "go.mod", "Package.swift",
  "pom.xml", "build.gradle", "build.gradle.kts", "composer.json", "Gemfile", "pubspec.yaml",
  "mix.exs", "CMakeLists.txt", "deno.json", "setup.py", "requirements.txt", "build.zig"];
const marker = file => fs.lstatSync(file, { throwIfNoEntry: false });

const idFor = root => createHash("sha256").update(root).digest("hex").slice(0, 24);

// A linked checkout points into the main repository's .git/worktrees directory.
// Verify the backlink so similarly named repositories and submodules stay separate.
function linkedRoot(dir, stat) {
  if (!stat.isFile() || stat.size > 4096) return null;
  const file = path.join(dir, ".git");
  try {
    const match = /^gitdir: (.+)$/.exec(fs.readFileSync(file, "utf8").trim());
    if (!match || /^[\\/]{2}/.test(match[1])) return null;
    const admin = path.resolve(dir, match[1]);
    const git = path.dirname(path.dirname(admin));
    if (path.basename(path.dirname(admin)) !== "worktrees" || path.basename(git) !== ".git") return null;
    const back = path.join(admin, "gitdir");
    const info = marker(back);
    if (!info?.isFile() || info.size > 4096) return null;
    if (path.resolve(admin, fs.readFileSync(back, "utf8").trim()) !== file) return null;
    return path.dirname(git);
  } catch { return null; }
}

export function projectResolver(home = os.homedir()) {
  const cache = new Map();
  return cwd => {
    if (typeof cwd !== "string" || !path.isAbsolute(cwd) || /^[\\/]{2}|[\p{Cc}\p{Cf}]/u.test(cwd)) return null;
    const dir = path.resolve(cwd);
    if (cache.has(dir)) return cache.get(dir);
    const identify = (root, suggested) => ({
      project: path.basename(root),
      projectId: idFor(root),
      suggested,
    });
    const fallback = path.basename(dir) && !path.basename(dir).includes("\\") && dir !== home ? identify(dir, false) : null;
    cache.set(dir, fallback);
    let manifest = null;
    try {
      if (!marker(dir)?.isDirectory()) {
        if (fallback) fallback.unavailable = true;
        return fallback;
      }
      const parts = dir.split(path.sep);
      if (parts.some((part, i) => (part === ".t3" && parts[i+1] === "scratch") ||
          (part === ".codex" && parts[i+1] === "scratch"))) return fallback;
      for (let d = dir; d !== home && d !== path.dirname(d); d = path.dirname(d)) {
        const name = path.basename(d);
        if (!name || name.includes("\\")) break;
        const git = marker(path.join(d, ".git"));
        if (git?.isDirectory() || git?.isFile() || marker(path.join(d, ".hg"))?.isDirectory()) {
          // T3 stores linked checkouts under .t3/worktrees/<repository>/<branch>.
          const parent = path.dirname(d);
          const worktrees = path.dirname(parent);
          const t3 = path.basename(worktrees) === "worktrees" && path.basename(path.dirname(worktrees)) === ".t3";
          const linked = git && linkedRoot(d, git);
          if (linked) {
            const result = { ...identify(linked, true), alias: idFor(t3 ? parent : d) };
            cache.set(dir, result);
            return result;
          }
          manifest = t3 ? parent : d;
          break;
        }
        if (!manifest && manifests.some(file => marker(path.join(d, file))?.isFile())) manifest = d;
      }
      if (manifest) cache.set(dir, identify(manifest, true));
      return cache.get(dir);
    } catch {
      return fallback;
    }
  };
}

export function projectFields(cwd, timestamp, resolve = projectResolver()) {
  const project = resolve(cwd);
  if (!project) return {};
  const at = Date.parse(timestamp);
  return { ...project, at: Number.isFinite(at) ? at : 0 };
}

export function selectProjects(report, selected = []) {
  const ids = new Set(Array.isArray(selected) ? selected : []);
  const candidates = new Map();
  const aliases = new Map();
  for (const { projectId, project, suggested, at, alias, unavailable } of report.projects) {
    if (!projectId) continue;
    if (alias) aliases.set(alias, projectId);
    const prev = candidates.get(projectId);
    if (!prev || at > prev.at) candidates.set(projectId, { projectId, project, suggested, at, unavailable });
  }
  const selectedIds = new Set([...ids].map(id => aliases.get(id) ?? id));
  const projects = report.projects.filter(row => selectedIds.has(row.projectId));
  return { ...report, projects, selectedIds: [...selectedIds], candidates: [...candidates.values()].sort((a,b) => b.at - a.at) };
}

export function recentHarness(projects, settings, since, now = Date.now()) {
  if (!settings.enabled || !settings.harnessPresence || settings.noProject !== "last") return null;
  let latest;
  for (const row of projects) {
    if (!settings.usage.enabled.includes(row.provider) || !row.project ||
        row.at < since || row.at > now || now - row.at >= 300_000) continue;
    if (!latest || row.at > latest.at) latest = row;
  }
  if (!latest || settings.hiddenProjects.includes(latest.project)) return null;
  return {
    id: latest.provider, name: latest.provider === "claude" ? "Claude Code" : "Codex",
    running: true, project: latest.project, activeAt: latest.at, startedAt: latest.at,
  };
}

// Discord's elapsed timer should count from when work on this project began, not from the latest
// call, which would restart it every few seconds. Returns the run to pass back in on the next tick.
export function keepHarnessStart(run, harness) {
  if (!harness) return null;
  const key = `${harness.id}\0${harness.project}`;
  const next = run?.key === key ? run : { key, startedAt: harness.activeAt };
  harness.startedAt = next.startedAt;
  return next;
}

// Folder names read better on a Discord profile in title case: "swarmly-discord" → "Swarmly Discord".
// Names that already use capitals ("Nest", "iOS-app", "T3Code") were styled on purpose and stay as is.
export function displayProject(name) {
  if (typeof name !== "string" || /[A-Z]/.test(name)) return name;
  return name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map(w => w[0].toUpperCase() + w.slice(1))
    .join(" ") || name;
}
