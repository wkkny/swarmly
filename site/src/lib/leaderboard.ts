import { sql } from "./db";

export const PERIODS = {
  today: { label: "Today", days: 1 },
  week: { label: "7 days", days: 7 },
  month: { label: "30 days", days: 30 },
  all: { label: "All time", days: null },
} as const;
export type Period = keyof typeof PERIODS;

export const isPeriod = (p: unknown): p is Period => typeof p === "string" && Object.hasOwn(PERIODS, p);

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
  WITH per AS (
    SELECT user_id, model,
           SUM(input + cache_write + cache_read + output) AS t,
           SUM(output) AS o, SUM(calls) AS c
      FROM usage_days WHERE day BETWEEN ${from}::date AND (now() AT TIME ZONE 'UTC')::date
     GROUP BY user_id, model
  ), agg AS (
    SELECT user_id, SUM(t) AS total, SUM(o) AS output, SUM(c) AS calls,
           (array_agg(model ORDER BY t DESC))[1] AS top_model
      FROM per GROUP BY user_id
  ), ranked AS (
  SELECT COUNT(*) OVER () AS participants, RANK() OVER (ORDER BY agg.total DESC)::int AS rank,
         u.discord_id, u.username, u.global_name, u.avatar,
         agg.total::text, agg.output::text, agg.calls::text, agg.top_model
    FROM agg JOIN users u ON u.discord_id = agg.user_id
   WHERE agg.total > 0
  )
  SELECT * FROM ranked
   WHERE (${userId}::text IS NULL OR discord_id = ${userId})
   ORDER BY rank, username, discord_id
   LIMIT ${limit}`;

function parse(rows: Record<string, unknown>[]): Row[] {
  return rows.map((r) => ({
    ...(r as Row),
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

export function prettyModel(m: string) {
  const c = m.match(/^claude-(\w+)-(\d+)-(\d+)/);
  if (c) return `${c[1][0].toUpperCase()}${c[1].slice(1)} ${c[2]}.${c[3]}`;
  return m.replace(/^gpt-/, "GPT-");
}
