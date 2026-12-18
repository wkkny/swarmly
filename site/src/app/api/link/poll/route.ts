import { sql } from "@/lib/db";

// The local script polls with its link code; the token is handed out once, then deleted.
export async function GET(req: Request) {
  const code = new URL(req.url).searchParams.get("code") ?? "";
  if (!/^[a-f0-9]{32}$/.test(code)) return Response.json({ error: "invalid code" }, { status: 400 });
  const rows = (await sql()`
    DELETE FROM link_codes WHERE code = ${code} AND created_at > now() - interval '10 minutes'
    RETURNING token`) as { token: string }[];
  if (!rows[0]) return Response.json({ pending: true }, { status: 202 });
  return Response.json({ token: rows[0].token });
}
