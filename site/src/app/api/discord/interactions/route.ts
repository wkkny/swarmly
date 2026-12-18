import crypto from "node:crypto";
import { formatTokens, isPeriod, leaderboard, PERIODS, prettyModel, rankOf, type Period } from "@/lib/leaderboard";

// Discord sends slash commands here. Set this URL as the app's Interactions Endpoint URL.
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function verify(body: string, signature: string | null, timestamp: string | null) {
  if (!signature || !timestamp) return false;
  try {
    const key = crypto.createPublicKey({
      key: Buffer.concat([SPKI_PREFIX, Buffer.from(process.env.DISCORD_PUBLIC_KEY!, "hex")]),
      format: "der",
      type: "spki",
    });
    return crypto.verify(null, Buffer.from(timestamp + body), key, Buffer.from(signature, "hex"));
  } catch {
    return false;
  }
}

const EPHEMERAL = 1 << 6;

export async function POST(req: Request) {
  const body = await req.text();
  if (!verify(body, req.headers.get("x-signature-ed25519"), req.headers.get("x-signature-timestamp"))) {
    return new Response("invalid request signature", { status: 401 });
  }
  const i = JSON.parse(body);
  if (i.type === 1) return Response.json({ type: 1 }); // PING

  if (i.type === 2 && i.data?.name === "leaderboard") {
    const opt = i.data.options?.find((o: { name: string }) => o.name === "period")?.value;
    const period: Period = isPeriod(opt) ? opt : "week";
    const origin = new URL(req.url).origin;
    const site = process.env.VERCEL_ENV === "production" ? "https://swarmly-app.vercel.app" : origin;
    const rows = await leaderboard(period, 10);
    const caller = i.member?.user?.id ?? i.user?.id;
    const lines = rows.map((r) => {
      const medal = ["🥇", "🥈", "🥉"][r.rank - 1] ?? `\`${String(r.rank).padStart(2)}\``;
      const name = r.discord_id === caller ? `**${r.global_name ?? r.username}** ← you` : `**${r.global_name ?? r.username}**`;
      return `${medal} ${name} · ${formatTokens(r.total)} tokens · ${prettyModel(r.top_model)}`;
    });
    let footer = "";
    if (caller && !rows.some((r) => r.discord_id === caller)) {
      const me = (await rankOf(caller))[period];
      footer = me ? `\nYou: #${me.rank} of ${me.of} · ${formatTokens(me.total)} tokens` : "";
    }
    return Response.json({
      type: 4,
      data: {
        embeds: [
          {
            title: `Swarmly token leaderboard · ${PERIODS[period].label}`,
            url: `${site}/?period=${period}`,
            description: (lines.join("\n") || "Nobody has tokens in this period yet.") + footer,
            color: 0x8b5cf6,
            footer: { text: "Tokens used through T3 Code, VS Code and Cursor (Claude + Codex), including cached input" },
          },
        ],
      },
    });
  }

  return Response.json({ type: 4, data: { content: "Unknown command", flags: EPHEMERAL } });
}
