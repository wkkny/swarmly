import path from "node:path";
import { emitKeypressEvents, moveCursor, clearScreenDown } from "node:readline";

export function actions(running, installed) {
  const items = [
    ["setup", installed ? "Restart background service" : "Set up Swarmly", "Start at login and open settings"],
    ["status", "Show status", "Inspect Discord, editor and leaderboard"],
    ["usage", "View token usage", "Today, this week, this month and all time by harness and model"],
    ["sources", "Sources and sharing", "Choose which harnesses are tracked and shared"],
  ];
  if (running) items.unshift(["open", "Open settings", "Manage presence and leaderboard in your browser"]);
  else items.push(["start", "Run in foreground", "Run until Ctrl+C without changing login items"]);
  if (installed) items.push(["stop", "Stop background service", "Remove from login items and keep settings"]);
  if (installed || running) items.push(["uninstall", "Uninstall", "Remove login item and CLI link, keeping settings"]);
  items.push(["quit", "Exit", "Leave everything unchanged"]);
  return items;
}

export function choose(items, input = process.stdin, output = process.stdout) {
  emitKeypressEvents(input);
  const raw = input.isRaw;
  let index = 0;
  const render = () => {
    const fit = text => text.slice(0, Math.max(1, output.columns - 1));
    const lines = items.map(([, label], i) => {
      const line = fit(`  ${i === index ? "›" : " "} ${i + 1}  ${label}`);
      return i === index && !("NO_COLOR" in process.env) ? `\x1b[1;36m${line}\x1b[0m` : line;
    });
    lines.push("", fit("  " + items[index][2]), fit("  ↑↓ or number to select · Enter to run · q to exit"));
    output.write(lines.join("\n"));
  };
  function erase() {
    moveCursor(output, 0, -(items.length + 2));
    output.write("\r");
    clearScreenDown(output);
  }
  return new Promise(resolve => {
    function finish(value = "quit") {
      input.off("keypress", press);
      input.off("end", finish);
      input.setRawMode(raw);
      input.pause();
      erase();
      resolve(value);
    }
    function press(_, key) {
      const name = key?.name;
      if (["escape", "q"].includes(name) || (key?.ctrl && ["c", "d"].includes(name))) return finish();
      if (name === "return" || name === "enter") return finish(items[index][0]);
      if (name === "up" || name === "k") index = (index + items.length - 1) % items.length;
      else if (name === "down" || name === "j") index = (index + 1) % items.length;
      else if (items[Number(name) - 1]) index = Number(name) - 1;
      else return;
      erase();
      render();
    }
    input.setRawMode(true);
    input.on("keypress", press);
    input.once("end", finish);
    input.resume();
    render();
  });
}

// ---------- usage dashboard ----------
// Everything below is local: it reads the harnesses' own logs through scanReport and the settings
// file, never the network. Names come from log files, so they are treated as untrusted text.

export const DEFAULT_USAGE = Object.freeze({ enabled: ["claude", "codex"], sharing: "off", shared: [] });
export const HISTORY_DAYS = 800;

// Replaces terminal control characters (escape sequences, bidi overrides) so a hostile model
// name can't rewrite the screen, and keeps one name from filling it.
export function clean(value, max = 48) {
  const text = String(value ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "?");
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

const fmt = (n) => n.toLocaleString("en-US");
const total = (r) => r.input + r.cacheWrite + r.cacheRead + r.output;
const day = (d) => d.toISOString().slice(0, 10);

// UTC period starts for `now`: today, the Monday of this week and the first of this month.
export function periods(now = new Date()) {
  const today = day(now);
  const monday = new Date(now);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return [
    { name: "Today", from: today, to: today },
    { name: "This week", from: day(monday), to: today, note: "from Monday" },
    { name: "This month", from: today.slice(0, 8) + "01", to: today },
    { name: "All time", from: "0000-00-00", to: "9999-99-99" },
  ];
}

const STATE = { disabled: "turned off", missing: "no logs found", empty: "no usage recorded" };

// Plain-text dashboard derived only from report rows and source states.
export function formatDashboard({ rows, sources, projects = [] }, { now = new Date(), usage = DEFAULT_USAGE } = {}) {
  const harnesses = sources.map((s) => ({ ...s, label: clean(s.label) }));
  for (const r of rows) if (!harnesses.some((h) => h.id === r.provider)) harnesses.push({ id: r.provider, label: clean(r.provider), state: "ready", skipped: 0 });
  const line = (indent, name, value) => `${" ".repeat(indent)}${name.padEnd(34 - indent)}${value.padStart(16)}`;
  const out = ["Swarmly usage · read from local logs on this machine", ""];
  for (const p of periods(now)) {
    const within = rows.filter((r) => r.day >= p.from && r.day <= p.to);
    out.push(`${p.name} · ${p.name === "All time" ? "every recorded day" : p.from === p.to ? p.from : `${p.from} to ${p.to}`}${p.note ? ` (${p.note})` : ""}`);
    out.push(line(2, "Total", fmt(within.reduce((n, r) => n + total(r), 0))));
    for (const h of harnesses) {
      const mine = within.filter((r) => r.provider === h.id);
      if (h.state === "disabled" || h.state === "missing") {
        out.push(line(2, h.label, STATE[h.state]));
        continue;
      }
      const mark = h.state === "error" || h.skipped ? " (partial)" : "";
      out.push(line(2, h.label, fmt(mine.reduce((n, r) => n + total(r), 0)) + mark));
      const byModel = new Map();
      for (const r of mine) byModel.set(r.model, (byModel.get(r.model) ?? 0) + total(r));
      for (const [model, n] of [...byModel].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))) out.push(line(4, clean(model, 28), fmt(n)));
    }
    const totals = new Map();
    for (const r of projects) {
      if (r.day >= p.from && r.day <= p.to) totals.set(r.project, (totals.get(r.project) ?? 0) + r.tokens);
    }
    if ([...totals.keys()].some(Boolean)) {
      out.push("  By project");
      for (const [name, n] of [...totals].sort((a, b) => b[1] - a[1])) {
        out.push(line(4, clean(name ?? "(unattributed)", 28), fmt(n)));
      }
    }
    out.push("");
  }
  const notes = harnesses.flatMap((h) => {
    if (h.state === "error") return [`${h.label}: some logs could not be read, so totals may be partial.`];
    if (h.skipped) return [`${h.label}: ${fmt(h.skipped)} malformed usage record${h.skipped === 1 ? "" : "s"} skipped, so totals may be partial.`];
    if (h.state === "missing") return [`${h.label}: no log folder found. This is not a zero; nothing was measured.`];
    if (h.state === "disabled") return [`${h.label}: tracking is off. Turn it on under Sources and sharing.`];
    return [];
  });
  out.push(...notes, ...(notes.length ? [""] : []));
  out.push("Totals count recorded input, cache reads and writes, and output tokens. Days, weeks (Monday start)");
  out.push("and months use UTC. Totals reflect logs still on disk.");
  const mode = usage.sharing === "legacy" ? "legacy (only T3 Code and VS Code sessions)" : usage.sharing === "all" ? "all sessions" : "off";
  const shared = sources.filter(s => usage.shared?.includes(s.id)).map(s => s.label);
  out.push(`Leaderboard sharing: ${mode}${shared.length ? " · " + shared.join(", ") : ""}`);
  return out.join("\n");
}

function sanitizeUsage(raw, known) {
  const list = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => known.includes(x)))] : []);
  if (!raw || typeof raw !== "object") return { ...DEFAULT_USAGE, enabled: [...known] };
  const enabled = list(raw.enabled);
  const sharing = ["off", "legacy", "all"].includes(raw.sharing) ? raw.sharing : "off";
  return { enabled, sharing, shared: sharing === "off" ? [] : list(raw.shared).filter((id) => enabled.includes(id)) };
}

import { selectProjects } from "./harnesses/project.mjs";
import { readSettings, readUsageSettings as readUsage } from "./settings.mjs";

// Offline report. `deps` are test hooks: readUsage, scan, now.
export async function showUsage(deps = {}) {
  const { adapters } = await import("./harnesses/registry.mjs");
  const known = adapters.map((a) => a.id);
  let note = "";
  let usage;
  try {
    usage = sanitizeUsage(await (deps.readUsage ?? readUsage)(), known);
  } catch {
    usage = sanitizeUsage(null, known);
    note = "Could not read settings; showing all sources with sharing off.\n\n";
  }
  let scan = deps.scan;
  if (!scan) {
    const { scanReport } = await import("./usage.mjs");
    const { DATA_DIR } = await import("./paths.mjs");
    scan = async (options) => {
      const report = await scanReport({ cacheFile: path.join(DATA_DIR, "cache", "usage.json"), ledgerFile: path.join(DATA_DIR, "usage.sqlite"), ...options });
      return selectProjects(report, readSettings().settings.projectIds);
    };
  }
  const report = await scan({ enabled: usage.enabled, scope: "all" });
  const hint = report.candidates?.length && !report.projects.length ? "\nChoose projects under Privacy → My projects in Swarmly settings." : "";
  return note + formatDashboard(report, { now: deps.now, usage }) + hint;
}

// ---------- sources and sharing controls ----------
// Pure planning: returns the next complete usage object, plus the confirmation the user must
// accept first when the change shares more than before. The daemon validates again.
export function planChange(usage, action, labels) {
  const name = (id) => labels[id] ?? clean(id);
  const order = (ids) => Object.keys(labels).filter((id) => ids.includes(id));
  const sharing = ["legacy", "all"].includes(usage.sharing) ? usage.sharing : "off";
  const next = (enabled, shared) => ({ enabled: order(enabled), sharing: shared.length ? sharing : "off", shared: order(shared) });
  const window = `UTC days from ${HISTORY_DAYS} days ago through tomorrow`;
  const warn = (ids) => [
    `Share ${ids.map(name).join(" and ")} usage on the leaderboard?`,
    `Every recorded day in the last ${HISTORY_DAYS} days (${window}) is uploaded, including history from before today.`,
    "Matching daily rows replace your current leaderboard scores, which can change them.",
    "Turning sharing off later stops uploads but keeps what was already shared. Sharing covers one machine.",
  ].join("\n");
  if (action.type === "stop") return { usage: { enabled: order(usage.enabled), sharing: "off", shared: [] } };
  if (action.type === "track") {
    if (!(action.id in labels)) return { error: "Unknown source." };
    if (usage.enabled.includes(action.id)) {
      const enabled = usage.enabled.filter((id) => id !== action.id);
      return { usage: next(enabled, usage.shared.filter((id) => id !== action.id)) };
    }
    return { usage: next([...usage.enabled, action.id], usage.shared) };
  }
  if (action.type === "all") {
    if (!usage.enabled.length) return { error: "Turn on tracking for a source first." };
    return { usage: { enabled: order(usage.enabled), sharing: "all", shared: order(usage.enabled) }, confirm: warn(order(usage.enabled)) };
  }
  if (action.type === "share") {
    if (!usage.enabled.includes(action.id)) return { error: "Turn on tracking for this source first." };
    if (usage.shared.includes(action.id)) return { usage: next(usage.enabled, usage.shared.filter((id) => id !== action.id)) };
    if (sharing === "legacy") return { error: "Choose to share all usage before adding sources." };
    const out = { enabled: order(usage.enabled), sharing: "all", shared: order([...usage.shared, action.id]) };
    return { usage: out, confirm: warn([action.id]) };
  }
  return { error: "Unknown change." };
}

export function sourceItems(usage, labels) {
  const name = (id) => labels[id] ?? clean(id);
  const items = [];
  for (const id of Object.keys(labels)) {
    const on = usage.enabled.includes(id);
    items.push([`track:${id}`, `${name(id)}: tracking ${on ? "on" : "off"}`, on ? "Enter to stop counting this harness locally (also stops sharing it)" : "Enter to count this harness's local logs"]);
  }
  const mode = usage.sharing;
  if (mode === "off") {
    if (usage.enabled.length > 1) {
      for (const id of usage.enabled) items.push([`share:${id}`, `Share only ${name(id)}…`, "Review the history to share before confirming"]);
    }
    if (usage.enabled.length) items.push(["all", "Share all enabled sources…", "Opt in after seeing what is shared. Nothing is shared until you confirm"]);
  } else {
    if (mode === "legacy") items.push(["all", "Share all usage instead of the legacy subset…", "Replaces historical scores; you confirm first"]);
    items.push(["stop", "Stop sharing", "Stops uploads. Data already on the leaderboard stays; delete it by removing your account"]);
    for (const id of usage.enabled) {
      const shared = usage.shared.includes(id);
      if (shared) items.push([`share:${id}`, `${name(id)}: shared`, "Enter to stop sharing this harness"]);
      else if (mode === "all") items.push([`share:${id}`, `${name(id)}: not shared`, "Enter to share this harness…"]);
    }
  }
  items.push(["back", "Back", "Return to the menu"]);
  return items;
}

export const OFFLINE =
  "The background service isn't running, so settings can't be saved.\n" +
  "  Run `swarmly-discord start` in another terminal (stops with Ctrl+C), or `swarmly-discord setup` to start it at login.\n" +
  "  Nothing was installed or changed.";

async function getStatus(base, fetchImpl) {
  try {
    const res = await fetchImpl(`${base}/api/status`, { signal: AbortSignal.timeout(1500) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

// Interactive loop. `choose(items)` resolves an item id; `say(text)` prints.
export async function sourcesScreen({ base, choose: pick = choose, say = console.log, fetchImpl = fetch } = {}) {
  const { adapters } = await import("./harnesses/registry.mjs");
  const labels = Object.fromEntries(adapters.map((a) => [a.id, a.label]));
  for (;;) {
    const status = await getStatus(base, fetchImpl);
    if (!status) return say(`\n  ${OFFLINE}\n`);
    if (!status.settings?.usage) return say("\n  This running service predates usage controls. Restart it with `swarmly-discord setup`, then try again.\n");
    const usage = sanitizeUsage(status.settings.usage, Object.keys(labels));
    const names = (ids) => (ids.length ? ids.map((id) => labels[id]).join(", ") : "none");
    say(`\n  Local tracking: ${names(usage.enabled)}`);
    say(`  Leaderboard sharing: ${usage.sharing === "off" ? "off" : `${usage.sharing === "legacy" ? "legacy subset" : "all"} · ${names(usage.shared)}`}\n`);
    const [kind, id] = String(await pick(sourceItems(usage, labels))).split(":");
    if (kind === "back" || kind === "quit") return;
    const plan = planChange(usage, { type: kind, id }, labels);
    if (plan.error) {
      say(`  ${plan.error}`);
      continue;
    }
    if (plan.confirm && status.leaderboard?.joined === false) {
      say("  Join the leaderboard in settings before sharing usage.");
      continue;
    }
    if (plan.confirm) {
      say(plan.confirm.split("\n").map((l) => `  ${l}`).join("\n") + "\n");
      if ((await pick([["no", "Cancel", "Leave sharing unchanged"], ["yes", "Yes, share", "Confirm and save"]])) !== "yes") continue;
    }
    try {
      const res = await fetchImpl(`${base}/api/settings`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ usage: plan.usage }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) say("  Saved.");
      else say(`  Not saved: ${clean((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`, 120)}`);
    } catch {
      say(`  Not saved. ${OFFLINE}`);
    }
  }
}
