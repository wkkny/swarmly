import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

test("data from older versions is used until setup moves it to ~/.swarmly", { skip: process.platform === "win32" }, t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "swarmly migrate "));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const legacy = path.join(home, ".t3code-discord");
  fs.mkdirSync(path.join(legacy, "app/bin"), { recursive: true });
  fs.writeFileSync(path.join(legacy, "config.json"), '{"state":"kept"}');
  fs.writeFileSync(path.join(legacy, "app/bin/cli.mjs"), "");
  const bin = path.join(home, ".local/bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.symlinkSync(path.join(legacy, "app/bin/cli.mjs"), path.join(bin, "swarmly-discord"));
  const env = { ...process.env, HOME: home };
  delete env.SWARMLY_HOME;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import * as p from "${path.resolve("src/paths.mjs")}";
    const before = p.DATA_DIR;
    p.moveLegacyData();
    fs.mkdirSync(p.APP_DIR + "/bin", { recursive: true });
    fs.writeFileSync(p.APP_DIR + "/bin/cli.mjs", "");
    const { registerCommand } = await import("${pathToFileURL(path.resolve("src/command.mjs")).href}");
    registerCommand(() => {}, () => {});
    console.log(JSON.stringify([before, p.DATA_DIR, p.APP_DIR]));
    import fs from "node:fs";
  `], { env, encoding: "utf8" });
  const swarmly = path.join(home, ".swarmly");
  assert.deepEqual(JSON.parse(out), [legacy, swarmly, path.join(swarmly, "app")]);
  assert.equal(fs.existsSync(legacy), false);
  assert.equal(fs.readFileSync(path.join(swarmly, "config.json"), "utf8"), '{"state":"kept"}');
  assert.equal(fs.readlinkSync(path.join(bin, "swarmly-discord")), path.join(swarmly, "app/bin/cli.mjs"));
});
