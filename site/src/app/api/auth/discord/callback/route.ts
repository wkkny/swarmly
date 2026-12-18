import { cookies } from "next/headers";
import { DISCORD_API, hashToken, newToken, unsign } from "@/lib/auth";
import { sql } from "@/lib/db";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const destination = url.hostname === "t3code-leaderboard.vercel.app" ? "https://swarmly-app.vercel.app" : url.origin;
  const jar = await cookies();
  const link = unsign(jar.get("lb_link")?.value);
  const [code, nonce] = link?.split(":") ?? [];
  const fail = (why: string) => Response.redirect(new URL(`/linked?error=${encodeURIComponent(why)}`, destination), 302);

  if (!code || url.searchParams.get("state") !== nonce) return fail("The sign-in link expired. Try again from the settings page.");
  // A stale callback must not invalidate the current attempt.
  jar.delete("lb_link");
  if (url.searchParams.get("error")) return fail("Discord sign-in was cancelled.");

  const tokenRes = await fetch(`${DISCORD_API}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: url.searchParams.get("code") ?? "",
      redirect_uri: `${url.origin}/api/auth/discord/callback`,
      client_id: process.env.DISCORD_CLIENT_ID!,
      client_secret: process.env.DISCORD_CLIENT_SECRET!,
    }),
  });
  if (!tokenRes.ok) return fail("Discord sign-in failed.");
  const { access_token } = await tokenRes.json();
  const me = await (await fetch(`${DISCORD_API}/users/@me`, { headers: { authorization: `Bearer ${access_token}` } })).json();
  if (!me?.id) return fail("Couldn't read your Discord profile.");

  // Signing in again replaces the old token, so a lost token stops working.
  const token = newToken();
  await sql().transaction([
    sql()`INSERT INTO users (discord_id, username, global_name, avatar, token_hash)
          VALUES (${me.id}, ${me.username}, ${me.global_name ?? null}, ${me.avatar ?? null}, ${hashToken(token)})
          ON CONFLICT (discord_id) DO UPDATE SET username = EXCLUDED.username, global_name = EXCLUDED.global_name,
            avatar = EXCLUDED.avatar, token_hash = EXCLUDED.token_hash`,
    sql()`DELETE FROM link_codes WHERE created_at < now() - interval '10 minutes'`,
    sql()`INSERT INTO link_codes (code, token) VALUES (${code}, ${token})
          ON CONFLICT (code) DO UPDATE SET token = EXCLUDED.token, created_at = now()`,
  ]);
  return Response.redirect(new URL(`/linked?name=${encodeURIComponent(me.global_name ?? me.username)}`, destination), 302);
}
