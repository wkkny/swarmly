import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { displayProject, keepHarnessStart, projectFields, recentHarness, selectProjects } from "../src/harnesses/project.mjs";
import { scanReport } from "../src/usage.mjs";
import { formatDashboard } from "../src/menu.mjs";

test("session and turn folders survive caching, forks and cross-tool aggregation", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-project-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const opts = { env: {}, home, cacheFile: path.join(home, "cache") };
  const timestamp = "2026-12-21T10:00:00Z";
  const usage = { input_tokens: 10, output_tokens: 1 };
  const save = (file, events) => {
    const dest = path.join(home, file);
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    fs.writeFileSync(dest, events.map(e => JSON.stringify({timestamp, ...e})).join("\n"));
  };
  const call = response_id => ({type:"token_usage_record", payload:{response_id, usage}});
  const repo = path.join(home, "parent-canary", "swarmly");
  fs.mkdirSync(path.join(repo, ".git"), {recursive: true});
  fs.mkdirSync(path.join(repo, "src"));
  const events = [
    {type:"session_meta", payload:{cwd:repo}}, call("1"),
    {type:"turn_context", payload:{cwd:path.join(home, "other")}}, call("2"),
    {type:"turn_context", payload:{}}, call("3"),
  ];
  save(".codex/sessions/a.jsonl", events);
  save(".codex/sessions/b.jsonl", events);
  save(".claude/projects/log.jsonl", [{type:"assistant", cwd:path.join(repo,"src"), message:{id:"a", usage}}]);
  const report = await scanReport(opts);
  assert.deepEqual(await scanReport(opts), report);
  const {candidates, projects} = selectProjects(report);
  assert.deepEqual(projects, []);
  assert.deepEqual(candidates.filter(c => c.suggested).map(c => c.project), ["swarmly"]);
  const chosen = selectProjects(report, candidates.filter(c => c.suggested).map(c => c.projectId));
  assert.doesNotMatch(formatDashboard(chosen), /other/);
  assert.match(formatDashboard(report), /swarmly +33\n +other +11/);
  assert.doesNotMatch(JSON.stringify(report.rows), /swarmly|other/);
  assert.doesNotMatch(JSON.stringify(report) + fs.readFileSync(opts.cacheFile), /parent-canary/);
  for (const cwd of ["/", "relative/path", "/tmp/unsafe\nname", "C:\\", null]) assert.deepEqual(projectFields(cwd, timestamp), {});
});

test("harness presence requires opt-in, fresh calls and a visible project", () => {
  const settings = { enabled:true, harnessPresence:true, noProject:"last", usage:{enabled:["codex"]}, hiddenProjects:[] };
  const rows = [{provider:"codex", project:"work", at:1000}];
  const app = (patch = {}, since = 900, now = 1100) => recentHarness(rows, {...settings, ...patch}, since, now);
  assert.equal(app().project, "work");
  assert.equal(app({}, 1001), null);
  assert.equal(app({}, 900, 301000), null);
  assert.equal(app({}, 900, 999), null);
  for (const patch of [{enabled:false}, {harnessPresence:false}, {noProject:"hide"}, {usage:{enabled:[]}}, {hiddenProjects:["work"]}]) assert.equal(app(patch), null);
});

test("linked worktrees share their main project and honor the previous selection", t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-worktrees-"));
  t.after(() => fs.rmSync(home, { recursive:true, force:true }));
  const repo = path.join(home, "dev", "Nest");
  const tree = path.join(home, ".t3", "worktrees", "Nest", "feature");
  const admin = path.join(repo, ".git", "worktrees", "feature");
  for (const d of [tree, admin]) fs.mkdirSync(d, {recursive:true});
  const file = path.join(tree, ".git");
  fs.writeFileSync(file, "gitdir: " + admin + "\n");
  const previous = projectFields(tree, 0).projectId;
  fs.writeFileSync(path.join(admin, "gitdir"), file + "\n");
  const projects = [tree, repo, path.join(home,"old","Nest")].map(d => projectFields(d, 0));
  const result = selectProjects({projects}, [previous]);
  assert.equal(result.candidates.length, 2);
  assert.equal(result.candidates.filter(c => c.unavailable).length, 1);
  assert.equal(result.projects.length, 2);
  assert.deepEqual(result.selectedIds, [projects[1].projectId]);
});

test("project names are title-cased for Discord unless already styled", () => {
  for (const [raw, shown] of [
    ["swarmly", "Swarmly"], ["swarmly-discord", "Swarmly Discord"], ["my_app", "My App"],
    ["next.js", "Next.js"], ["t3code", "T3code"], ["Nest", "Nest"], ["iOS-app", "iOS-app"],
    ["--", "--"], ["", ""], [undefined, undefined],
  ]) assert.equal(displayProject(raw), shown);
});

test("harness presence timer starts with the project, not the latest call", () => {
  const at = (activeAt, project = "swarmly", id = "claude") => ({ id, project, activeAt, startedAt: activeAt });
  let run = null;
  const first = at(1000);
  run = keepHarnessStart(run, first);
  assert.equal(first.startedAt, 1000);
  const later = at(5000);
  run = keepHarnessStart(run, later);
  assert.equal(later.startedAt, 1000, "same project keeps its start");
  const other = at(9000, "nest");
  run = keepHarnessStart(run, other);
  assert.equal(other.startedAt, 9000, "switching project restarts the timer");
  assert.equal(keepHarnessStart(run, null), null, "going idle ends the run");
});
