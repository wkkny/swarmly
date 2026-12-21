import { readFileSync } from "node:fs";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { POST } from "@/app/api/usage/route";
import { hashToken, newToken } from "@/lib/auth";
import { leaderboard, rankOf } from "@/lib/leaderboard";

const pg = new PGlite();
const token = newToken();
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const row = { day: day(0), model: "a", provider: "claude", input: 3e9, cacheWrite: 0, cacheRead: 0, output: 0, calls: 1 };

// Run Neon tagged templates against local PostgreSQL, preserving parameter binding.
function statement(parts: TemplateStringsArray, ...values: unknown[]) {
  const query = parts.reduce((s, part, i) => s + "$" + i + part);
  const run = (client: Transaction | PGlite) => client.query(query, values).then(r => r.rows);
  return { run, then: (resolve: (rows: unknown[]) => void, reject: (e: unknown) => void) =>
    run(pg).then(resolve, reject) };
}

vi.mock("@/lib/db", () => ({
  sql: () => Object.assign(statement, {
    transaction: (queries: ReturnType<typeof statement>[]) => pg.transaction(async tx => {
      const results = [];
      for (const query of queries) results.push(await query.run(tx));
      return results;
    }),
  }),
}));

beforeAll(async () => {
  await pg.exec(readFileSync("scripts/schema.sql", "utf8"));
  await pg.query("INSERT INTO users(discord_id, username, token_hash) VALUES ('1','one',$1), ('2','two',NULL)", [hashToken(token)]);
}, 30000);
afterAll(() => pg.close());

async function upload(rows: unknown[], key = token) {
  return (await POST(new Request("http://localhost/api/usage", {
    method: "POST", headers: { authorization: "Bearer " + key }, body: JSON.stringify({ rows }),
  }))).status;
}

test("authentication and invalid rows", async () => {
  expect(await upload([row], newToken())).toBe(401);
  for (const rows of [[null], [row, row], [{ ...row, calls: 3e9 }], [{ ...row, day: day(0).slice(0, 8) + "00" }]]) {
    expect(await upload(rows)).toBe(400);
  }
});

test("replacements count once and over-limit batches write nothing", async () => {
  expect(await upload([row])).toBe(200);
  expect(await upload([row])).toBe(200);
  expect(await upload([{ ...row, model: "b" }, { ...row, day: day(-1) }])).toBe(400);
  expect((await leaderboard("week"))[0].total).toBe(row.input);
  expect((await leaderboard("week"))[0].top_model).toBe("a");
});

test("rank before limiting, preserve ties and exclude tomorrow", async () => {
  await pg.exec("DELETE FROM usage_days");
  expect(await upload([row, { ...row, day: day(1) }])).toBe(200);
  await pg.query("INSERT INTO usage_days(user_id,day,provider,model,input) VALUES ('2',$1,'codex','b',$2)", [day(0), row.input]);
  expect(await leaderboard("today", 1)).toHaveLength(1);
  expect((await rankOf("2")).today).toEqual({ rank: 1, total: row.input, of: 2 });
  expect((await rankOf("1")).all?.total).toBe(row.input);
});

test("retrying expanded totals replaces matching rows and keeps omitted tools", async () => {
  await pg.exec("DELETE FROM usage_days");
  const editor = { ...row, input: 10 };
  const terminal = { ...editor, provider: "codex", input: 20 };
  expect(await upload([editor, terminal])).toBe(200);
  const expanded = { ...editor, input: 15, calls: 2 };
  expect(await upload([expanded])).toBe(200);
  expect(await upload([expanded])).toBe(200);
  expect((await rankOf("1")).today?.total).toBe(35);
});

const dev = (n: number) => n.toString(16).padStart(32, "0");
async function sendDevice(device: string, rows: unknown[], key = token) {
  return (await POST(new Request("http://localhost/api/usage", {
    method: "POST", headers: { authorization: "Bearer " + key }, body: JSON.stringify({ device, rows }),
  }))).status;
}
const m = (input: number, extra: Record<string, unknown> = {}) => ({ ...row, model: "m", input, output: 0, calls: 1, ...extra });
const today = async () => (await rankOf("1")).today?.total ?? 0;
const reset = () => pg.exec("DELETE FROM usage_days; DELETE FROM device_days");

test("per-computer totals grow but never shrink, and computers add up", async () => {
  await reset();
  expect(await sendDevice("bad", [m(1)])).toBe(400);
  expect(await sendDevice(dev(1), [m(100)])).toBe(200);
  expect(await sendDevice(dev(1), [m(100)])).toBe(200);
  expect(await today()).toBe(100);
  expect(await sendDevice(dev(1), [m(40)])).toBe(200); // local logs deleted
  expect(await today()).toBe(100);
  expect(await sendDevice(dev(1), [m(150)])).toBe(200);
  expect(await sendDevice(dev(2), [m(30)])).toBe(200); // a second computer
  expect(await today()).toBe(180);
  expect((await leaderboard("today"))[0]).toMatchObject({ total: 180, calls: 2, top_model: "m" });
});

test("older daily totals and computer totals: the larger counts, never both", async () => {
  await reset();
  expect(await upload([m(1000, { calls: 7 })])).toBe(200);
  expect(await sendDevice(dev(1), [m(600)])).toBe(200);
  expect(await today()).toBe(1000);
  expect(await sendDevice(dev(2), [m(500)])).toBe(200);
  expect(await today()).toBe(1100);
  expect(await sendDevice(dev(1), [m(10, { provider: "codex" })])).toBe(200);
  expect(await today()).toBe(1110);
});

test("the daily limit spans every computer, and a rejected upload writes nothing", async () => {
  await reset();
  expect(await sendDevice(dev(1), [m(3e9)])).toBe(200);
  expect(await sendDevice(dev(2), [m(2.5e9)])).toBe(400);
  expect(await today()).toBe(3e9);
  expect(await sendDevice(dev(1), [m(3e9)])).toBe(200); // re-sending is fine
  expect(await sendDevice(dev(1), [m(5e9)])).toBe(200); // growing to the limit is fine
});

test("computers per account are capped", async () => {
  await reset();
  for (let i = 0; i < 10; i++) expect(await sendDevice(dev(i), [m(1)])).toBe(200);
  expect(await sendDevice(dev(10), [m(1)])).toBe(400);
  expect(await sendDevice(dev(3), [m(2)])).toBe(200);
});

test("leaving deletes per-computer totals", async () => {
  await pg.query("INSERT INTO users(discord_id, username) VALUES ('3','three')");
  await pg.query("INSERT INTO device_days(user_id,device_id,day,provider,model,input) VALUES ('3',$1,$2,'claude','m',5)", [dev(1), day(0)]);
  await pg.exec("DELETE FROM users WHERE discord_id = '3'");
  expect((await pg.query("SELECT 1 FROM device_days WHERE user_id = '3'")).rows).toHaveLength(0);
});
