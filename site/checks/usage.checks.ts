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
});

test("rank before limiting, preserve ties and exclude tomorrow", async () => {
  await pg.exec("DELETE FROM usage_days");
  expect(await upload([row, { ...row, day: day(1) }])).toBe(200);
  await pg.query("INSERT INTO usage_days(user_id,day,provider,model,input) VALUES ('2',$1,'codex','b',$2)", [day(0), row.input]);
  expect(await leaderboard("today", 1)).toHaveLength(1);
  expect((await rankOf("2")).today).toEqual({ rank: 1, total: row.input, of: 2 });
  expect((await rankOf("1")).all?.total).toBe(row.input);
});
