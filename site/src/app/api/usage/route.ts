import { userFromRequest } from "@/lib/auth";
import { sql } from "@/lib/db";

const MAX_ROWS = 3000;
const MAX_FIELD = 5e9; // per row and field
const MAX_DAY_TOTAL = 5e9; // per user and day; well above any real day, blocks obvious junk

type In = { day: string; provider: string; model: string; input: number; cacheWrite: number; cacheRead: number; output: number; calls: number };

function validate(body: unknown): In[] | string {
  const rows = (body as { rows?: unknown })?.rows;
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) return `rows must be an array of at most ${MAX_ROWS}`;
  const min = new Date(Date.now() - 800 * 86400e3).toISOString().slice(0, 10);
  const max = new Date(Date.now() + 86400e3).toISOString().slice(0, 10);
  const perDay: Record<string, number> = {};
  const keys = new Set<string>();
  const out: In[] = [];
  for (const r of rows as Record<string, unknown>[]) {
    if (!r || typeof r !== "object" || Array.isArray(r)) return "invalid row";
    const day = r.day;
    if (typeof day !== "string") return "day required";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < min || day > max) return `bad day: ${day}`;
    const date = new Date(day + "T00:00:00Z");
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return "invalid date";
    if (r.provider !== "claude" && r.provider !== "codex") return "provider must be claude or codex";
    const model = r.model;
    if (typeof model !== "string" || !model.trim() || model.length > 100 || model.includes("\0") || /[\uD800-\uDFFF]/u.test(model)) return "invalid model";
    const key = JSON.stringify([day, r.provider, model]);
    if (keys.has(key)) return "duplicate usage row";
    keys.add(key);
    const nums = ["input", "cacheWrite", "cacheRead", "output", "calls"].map((k) => r[k]);
    if (!nums.every((n) => Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= MAX_FIELD)) return "token counts must be whole numbers";
    const [input, cacheWrite, cacheRead, output, calls] = nums as number[];
    if (calls > 2147483647) return "calls exceeds database limit";
    perDay[day] = (perDay[day] ?? 0) + input + cacheWrite + cacheRead + output;
    if (perDay[day] > MAX_DAY_TOTAL) return `implausible total for ${day}`;
    out.push({ day, provider: r.provider, model, input, cacheWrite, cacheRead, output, calls });
  }
  return out;
}

// Body: { rows: [{ day, provider, model, input, cacheWrite, cacheRead, output, calls }] }
// Rows are absolute totals for that day and model, so sending the same day again replaces it.
export async function POST(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  const rows = validate(await req.json().catch(() => null));
  if (typeof rows === "string") return Response.json({ error: rows }, { status: 400 });
  if (rows.length) {
    const db = sql();
    const id = user.discord_id;
    const payload = rows.map((r) => ({ ...r, cache_write: r.cacheWrite, cache_read: r.cacheRead }));
    // Serialize uploads per user. The second statement sees the preceding upload's
    // commit under READ COMMITTED, including rows omitted from this batch.
    const [, written] = await db.transaction([
      db`SELECT discord_id FROM users WHERE discord_id = ${id} FOR UPDATE`,
      db`WITH incoming AS (
        SELECT day::date, provider, model, input, cache_write, cache_read, output, calls
        FROM jsonb_to_recordset(${JSON.stringify(payload)}::jsonb)
          AS r(day text, provider text, model text, input bigint, cache_write bigint, cache_read bigint, output bigint, calls int)
      ), combined AS (
        SELECT day, input, cache_write, cache_read, output FROM incoming
        UNION ALL
        SELECT day, input, cache_write, cache_read, output FROM usage_days u
        WHERE user_id = ${id} AND day IN (SELECT day FROM incoming)
          AND NOT EXISTS (SELECT 1 FROM incoming i
            WHERE (i.day, i.provider, i.model) = (u.day, u.provider, u.model))
      )
      INSERT INTO usage_days (user_id, day, provider, model, input, cache_write, cache_read, output, calls)
      SELECT ${id}, i.* FROM incoming i
      WHERE NOT EXISTS (
        SELECT day FROM combined GROUP BY day
        HAVING SUM(input + cache_write + cache_read + output) > ${MAX_DAY_TOTAL}
      )
      ON CONFLICT (user_id, day, provider, model) DO UPDATE SET
        input = EXCLUDED.input, cache_write = EXCLUDED.cache_write, cache_read = EXCLUDED.cache_read,
        output = EXCLUDED.output, calls = EXCLUDED.calls, updated_at = now()
      RETURNING 1`,
    ], { isolationLevel: "ReadCommitted" });
    if (!written.length) return Response.json({ error: "daily token limit exceeded" }, { status: 400 });
  }
  return Response.json({ ok: true, rows: rows.length });
}
