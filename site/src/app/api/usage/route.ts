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
  const out: In[] = [];
  for (const r of rows as Record<string, unknown>[]) {
    const day = String(r.day ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < min || day > max) return `bad day: ${day}`;
    if (r.provider !== "claude" && r.provider !== "codex") return "provider must be claude or codex";
    const model = String(r.model ?? "").slice(0, 100);
    if (!model) return "model required";
    const nums = ["input", "cacheWrite", "cacheRead", "output", "calls"].map((k) => r[k]);
    if (!nums.every((n) => Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= MAX_FIELD)) return "token counts must be whole numbers";
    const [input, cacheWrite, cacheRead, output, calls] = nums as number[];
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
    await sql()`
      INSERT INTO usage_days (user_id, day, provider, model, input, cache_write, cache_read, output, calls)
      SELECT ${user.discord_id}, r.day::date, r.provider, r.model, r.input, r.cache_write, r.cache_read, r.output, r.calls
        FROM jsonb_to_recordset(${JSON.stringify(rows.map((r) => ({ ...r, cache_write: r.cacheWrite, cache_read: r.cacheRead })))}::jsonb)
          AS r(day text, provider text, model text, input bigint, cache_write bigint, cache_read bigint, output bigint, calls int)
      ON CONFLICT (user_id, day, provider, model) DO UPDATE SET
        input = EXCLUDED.input, cache_write = EXCLUDED.cache_write, cache_read = EXCLUDED.cache_read,
        output = EXCLUDED.output, calls = EXCLUDED.calls, updated_at = now()`;
  }
  return Response.json({ ok: true, rows: rows.length });
}
