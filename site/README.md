# Swarmly token leaderboard

The site at https://t3code-leaderboard.vercel.app and the `/leaderboard` Discord command.
Next.js on Vercel with Neon Postgres.

Environment variables: `DATABASE_URL` (from the Neon integration), `DISCORD_CLIENT_ID`,
`DISCORD_CLIENT_SECRET`, `DISCORD_PUBLIC_KEY`, `SESSION_SECRET`.

```sh
pnpm install
vercel env pull .env.local
node --env-file=.env.local scripts/migrate.mjs            # create tables
node --env-file=.env.local scripts/register-commands.mjs  # register /leaderboard
pnpm dev
```

In the Discord Developer Portal, add `<site>/api/auth/discord/callback` as an OAuth2 redirect and
set the Interactions Endpoint URL to `<site>/api/discord/interactions`.
