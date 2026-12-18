import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("local CLI registration, PATH advice and safe uninstall", { skip: process.platform === "win32" }, t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "swarmly home "));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, ".local/bin");
  const link = path.join(bin, "swarmly-discord");
  const app = path.join(home, "app");
  for (const name of ["bin", "src", "package.json"]) {
    fs.cpSync(name, path.join(app, name), { recursive: true });
  }
  fs.chmodSync(path.join(app, "bin/cli.mjs"), 0o644);
  const env = { ...process.env, HOME: home, T3_DISCORD_HOME: home };
  const run = code => execFileSync(process.execPath, ["--input-type=module", "-e",
    'import {registerCommand, unregisterCommand} from "./src/command.mjs";' + code], { env, encoding: "utf8" });
  const install = () => run("registerCommand(console.log, console.log)");
  const remove = () => run("unregisterCommand()");
  assert.match(install(), /export PATH/);
  env.PATH = bin + path.delimiter + env.PATH;
  assert.match(install(), /Command available/);
  assert.match(execFileSync("swarmly-discord", ["--help"], { env, encoding: "utf8" }), /swarmly-discord uninstall/);
  remove();
  assert.equal(fs.lstatSync(link, { throwIfNoEntry: false }), undefined);
  fs.writeFileSync(link, "existing");
  assert.match(install(), /Kept existing/);
  remove();
  assert.equal(fs.readFileSync(link, "utf8"), "existing");
  fs.unlinkSync(link);
  fs.symlinkSync("unrelated", link);
  assert.match(install(), /Kept existing/);
  remove();
  assert.equal(fs.readlinkSync(link), "unrelated");
});
