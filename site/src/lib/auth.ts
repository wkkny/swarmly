import crypto from "node:crypto";
import { sql } from "./db";

export const DISCORD_API = "https://discord.com/api/v10";

export const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");
export const newToken = () => `t3lb_${crypto.randomBytes(32).toString("base64url")}`;
export const randomId = () => crypto.randomBytes(16).toString("hex");

function hmac(value: string) {
  return crypto.createHmac("sha256", process.env.SESSION_SECRET!).update(value).digest("base64url");
}

export const sign = (value: string) => `${value}.${hmac(value)}`;

export function unsign(signed: string | undefined) {
  if (!signed) return null;
  const i = signed.lastIndexOf(".");
  if (i < 0) return null;
  const value = signed.slice(0, i);
  const a = Buffer.from(signed.slice(i + 1));
  const b = Buffer.from(hmac(value));
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? value : null;
}

export type User = {
  discord_id: string;
  username: string;
  global_name: string | null;
  avatar: string | null;
};

// The user a request's `Authorization: Bearer <token>` belongs to.
export async function userFromRequest(req: Request): Promise<User | null> {
  const m = req.headers.get("authorization")?.match(/^Bearer (t3lb_[\w-]{20,})$/);
  if (!m) return null;
  const rows = (await sql()`
    UPDATE users SET last_seen_at = now() WHERE token_hash = ${hashToken(m[1])}
    RETURNING discord_id, username, global_name, avatar`) as User[];
  return rows[0] ?? null;
}

export function avatarUrl(u: Pick<User, "discord_id" | "avatar">, size = 64) {
  if (!u.avatar) return `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(u.discord_id) >> BigInt(22)) % 6}.png`;
  return `https://cdn.discordapp.com/avatars/${u.discord_id}/${u.avatar}.${u.avatar.startsWith("a_") ? "gif" : "png"}?size=${size}`;
}
