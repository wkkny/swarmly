import { avatarUrl, userFromRequest } from "@/lib/auth";
import { sql } from "@/lib/db";
import { rankOf } from "@/lib/leaderboard";

// Your profile and rank in each period; the local script shows these in your Discord status.
export async function GET(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  return Response.json({
    user: { id: user.discord_id, name: user.global_name ?? user.username, avatar: avatarUrl(user) },
    ranks: await rankOf(user.discord_id),
  });
}

// Leave the leaderboard: deletes your account and all usage.
export async function DELETE(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  await sql()`DELETE FROM users WHERE discord_id = ${user.discord_id}`;
  return Response.json({ ok: true });
}
