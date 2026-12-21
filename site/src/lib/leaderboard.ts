import { sql } from "./db";
import { topModel } from "./models";
import { PERIODS, type Period } from "./periods";

export { PERIODS, isPeriod, type Period } from "./periods";
export { modelName } from "./models";

// First UTC day included in a period, as YYYY-MM-DD.
export function since(period: Period) {
  const days = PERIODS[period].days;
  if (!days) return "1970-01-01";
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - (days - 1));
  return d.toISOString().slice(0, 10);
}

export type Row = {
  rank: number;
  discord_id: string;
  username: string;
  global_name: string | null;
  avatar: string | null;
  total: number;
  output: number;
  calls: number;
  top_model: string;
};

const ranked = (from: string, limit: number, userId: string | null = null) => sql()`
  WITH sources AS (
    SELECT user_id, day, provider, model, input + cache_write + cache_read + output AS t, output, calls
      FROM usage_days WHERE day BETWEEN ${from}::date AND (now() AT TIME ZONE 'UTC')::date
    UNION ALL
    SELECT user_id, day, provider, model, SUM(input + cache_write + cache_read + output), SUM(output), SUM(calls)
      FROM device_days WHERE day BETWEEN ${from}::date AND (now() AT TIME ZONE 'UTC')::date
     GROUP BY user_id, day, provider, model
  ), effective AS (
    -- Per user, day, provider and model: the total from clients before v0.2 or the sum of each
    -- computer's total, whichever is larger. The same usage is often in both, so never add them.
    SELECT DISTINCT ON (user_id, day, provider, model) user_id, model, t, output, calls
      FROM sources ORDER BY user_id, day, provider, model, t DESC, output DESC
  ), per AS (
    SELECT user_id, model, SUM(t) AS t, SUM(output) AS o, SUM(calls) AS c
      FROM effective GROUP BY user_id, model
  ), agg AS (
    SELECT user_id, SUM(t) AS total, SUM(o) AS output, SUM(c) AS calls,
           json_agg(json_build_object('m', model, 't', t::text)) AS models
      FROM per GROUP BY user_id
  ), ranked AS (
  SELECT COUNT(*) OVER () AS participants, RANK() OVER (ORDER BY agg.total DESC)::int AS rank,
         u.discord_id, u.username, u.global_name, u.avatar,
         agg.total::text, agg.output::text, agg.calls::text, agg.models
    FROM agg JOIN users u ON u.discord_id = agg.user_id
   WHERE agg.total > 0
  )
  SELECT * FROM ranked
   WHERE (${userId}::text IS NULL OR discord_id = ${userId})
   ORDER BY rank, username, discord_id
   LIMIT ${limit}`;

function parse(rows: Record<string, unknown>[]): Row[] {
  return rows.map(({ models, ...r }) => ({
    ...(r as Omit<Row, "top_model">),
    top_model: topModel(typeof models === "string" ? JSON.parse(models) : (models as { m: string; t: string }[]) ?? []),
    total: Number(r.total),
    output: Number(r.output),
    calls: Number(r.calls),
  }));
}

export async function leaderboard(period: Period, limit = 100) {
  return parse(await ranked(since(period), limit));
}

export async function rankOf(userId: string) {
  const out: Partial<Record<Period, { rank: number; total: number; of: number } | null>> = {};
  await Promise.all(
    (Object.keys(PERIODS) as Period[]).map(async (p) => {
      const [me] = await ranked(since(p), 1, userId);
      out[p] = me ? { rank: Number(me.rank), total: Number(me.total), of: Number(me.participants) } : null;
    }),
  );
  return out as Record<Period, { rank: number; total: number; of: number } | null>;
}

export function formatTokens(n: number) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 1 : 2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 1 : 2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}
