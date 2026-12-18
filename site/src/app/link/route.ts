import { cookies } from "next/headers";
import { randomId, sign } from "@/lib/auth";

// The local script opens /link?code=<random secret>. After Discord sign-in, the callback stores an
// API token under that code, and the script collects it from /api/link/poll.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code") ?? "";
  if (!/^[a-f0-9]{32}$/.test(code)) return new Response("Invalid link code", { status: 400 });

  // Keep the signed cookie on the origin registered with Discord.
  if (url.hostname === "swarmly-app.vercel.app") {
    return Response.redirect(new URL(`/link?code=${code}`, "https://t3code-leaderboard.vercel.app"), 302);
  }
  const nonce = randomId();
  (await cookies()).set("lb_link", sign(`${code}:${nonce}`), {
    httpOnly: true,
    secure: url.protocol === "https:",
    sameSite: "lax",
    maxAge: 600,
    path: "/",
  });
  const auth = new URL("https://discord.com/oauth2/authorize");
  auth.search = new URLSearchParams({
    client_id: process.env.DISCORD_CLIENT_ID!,
    response_type: "code",
    scope: "identify",
    redirect_uri: `${url.origin}/api/auth/discord/callback`,
    state: nonce,
    prompt: "none",
  }).toString();
  return Response.redirect(auth, 302);
}
