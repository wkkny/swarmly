import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

test("offline usage keeps private content local and separates legacy calls across cache hits", t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "swarmly-local-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, SWARMLY_CONFIG: path.join(home, "config.json"), SWARMLY_HOME: home, CLAUDE_CONFIG_DIR: home, CODEX_HOME: home };
  for (const dir of ["projects", "sessions"]) fs.mkdirSync(path.join(home, dir));
  const timestamp = "2026-01-01T00:15:00+01:00";
  const claude = (entrypoint, output_tokens) => JSON.stringify({
    type: "assistant", timestamp, entrypoint, prompt: "private-canary",
    message: { id: "private-call", model: "example", usage: {
      input_tokens: 100, cache_creation_input_tokens: 10, cache_read_input_tokens: 30, output_tokens,
    } },
  });
  fs.writeFileSync(path.join(home, "projects", "a.jsonl"), [claude("t3-code", 1), claude("cli", 20)].join("\n"));
  const codex = JSON.stringify({ type: "token_usage_record", timestamp, payload: {
    response_id: "private-response", model: "example", usage: { input_tokens: 100, cached_input_tokens: 30, output_tokens: 20 },
  } });
  for (const name of ["original", "fork"]) fs.writeFileSync(path.join(home, "sessions", name + ".jsonl"), codex);
  const result = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import {scanReport, totalTokens} from "./src/usage.mjs";
    const cacheFile = process.env.SWARMLY_HOME + "/report.json";
    for (const scope of ["all", "legacy", "all"]) {
      const report = await scanReport({scope, cacheFile});
      console.log(JSON.stringify({report, total: report.rows.reduce((n, row) => n + totalTokens(row), 0)}));
    }
  `], { env, encoding: "utf8" });
  assert.doesNotMatch(result, /private-|swarmly-local-/);
  const reports = result.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(reports.map(r => r.total), [280, 141, 280]);
  assert.deepEqual(reports[0].report.rows.map(r => [r.day, r.calls]), [["2025-12-31", 1], ["2025-12-31", 1]]);
  fs.writeFileSync(env.SWARMLY_CONFIG, JSON.stringify({ usage: { enabled: ["codex"], shared: [], sharing: "off" } }));
  const output = execFileSync(process.execPath, ["src/usage.mjs"], { env, encoding: "utf8" });
  assert.match(output, /All time: 120 tokens/);
  assert.doesNotMatch(output, /private-/);
  assert.doesNotMatch(fs.readFileSync(path.join(home, "report.json"), "utf8"), /private-canary/);
});
