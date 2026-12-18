<img src="https://raw.githubusercontent.com/wkkny/swarmly/main/web/bee.png" alt="Swarmly worker bee" width="96" height="96" />

# Swarmly

Swarmly is independent and is not affiliated with T3 Code or Discord.

Show what you're doing in T3 Code on your Discord profile, and compete on the
[Swarmly token leaderboard](https://swarmly-app.vercel.app).

> **Playing Swarmly**
> Working on my-app
> \#1 on the weekly leaderboard
> 01:12:34 elapsed

## Install

Open Discord desktop and run these commands with Node.js 22.13 or later. No dependency install is needed.

```sh
git clone https://github.com/wkkny/swarmly.git
cd swarmly
node bin/cli.mjs
```

Or run one of these commands with your preferred package manager:

```sh
npx swarmly-discord
bunx swarmly-discord
pnpm dlx swarmly-discord
yarn dlx swarmly-discord
```

It checks your setup, starts itself in the background at every login, and opens the settings page
at http://localhost:4777. Then:

1. In Discord, turn on **Settings → Activity Privacy → Share your detected activities with others**.
2. Optional: on the settings page, click **Join leaderboard** and sign in with Discord.

Needs Node.js 22.13 or later, or Bun. Works on macOS, Linux and Windows.

By default, the second line shows your weekly leaderboard position when a rank is available.
Swarmly uses the most recently updated top-level thread in a visible project. Simply viewing
another thread may not change your status. Archived and deleted threads are skipped.
Choose **Show no project** to omit project names. Legacy `{thread}` templates hide their line.

## Commands

On macOS and Linux, setup links `~/.local/bin/swarmly-discord` to the installed copy.
If that directory is missing from PATH, run `export PATH="$HOME/.local/bin:$PATH"`
and add the same line to your shell profile. Setup leaves existing commands in that
location alone. On Windows, keep using `npx swarmly-discord`.

| Command | |
|---|---|
| `swarmly-discord` | Set up or restart the installed version |
| `swarmly-discord start` | Run in the foreground instead |
| `swarmly-discord stop` | Stop and remove from login items (keeps settings) |
| `swarmly-discord uninstall` | Stop and remove the login item and CLI link (keeps settings) |
| `swarmly-discord status` | Show what's running |
| `swarmly-discord usage` | Print your T3 Code token totals |
| `swarmly-discord open` | Open the settings page |

From the checkout, run `node bin/cli.mjs <command>`. To update, run `git pull --ff-only` and then `node bin/cli.mjs`. With a package runner, prefix with `npx`, `bunx`, `pnpm dlx` or `yarn dlx`. To update, run `npx swarmly-discord@latest`.

## Settings page

Change the status text, the activity type (Playing, Watching, Listening to, Competing in) and
name, hide projects, toggle the Stable or Nightly icon and timer, and add a button. A live preview
shows the Discord card and member list. Text can use `{project}`, `{channel}`,
`{version}`, and once you've joined the leaderboard `{rank}`, `{tokens}`, `{rankToday}`,
`{tokensToday}`, `{rankAll}` and `{tokensAll}`.

## Token leaderboard

Ranks people by tokens used through T3 Code: every Claude and Codex model call, including cached
input. Counts come from the providers' logs on your computer (`~/.claude/projects` and
`~/.codex/sessions`), filtered to T3 Code sessions. Daily token and call counts by provider and model are uploaded
every 5 minutes. Prompts and code stay local. **Leave and delete my data** on the settings page removes
your account and totals. Cursor and OpenCode don't log usage locally, so they aren't counted.

In Discord, `/leaderboard` shows the top 10 once the Discord app for Swarmly is added to your account or server.

## Privacy

- Reads T3 Code metadata in read-only mode. No macOS Automation permission is needed. Discord receives your configured activity, including the project name by default.
- The settings page only listens on `127.0.0.1`.
- Automatic log scanning starts only after you join the public leaderboard. The manual `usage` command runs locally without uploading. Your Discord identity and ranking are public when you join. Your settings, token and caches are in `~/.t3code-discord`.

## Repository layout

- `bin/cli.mjs`: the `swarmly-discord` command (setup, background service)
- `src/daemon.mjs`: talks to Discord, serves the settings page, uploads usage
- `src/usage.mjs`: reads token usage from the Claude and Codex logs
- `web/index.html`: the settings page
- `site/`: the leaderboard website and `/leaderboard` bot (Next.js on Vercel, Neon Postgres)
- `icons/`: the Stable and Nightly icons uploaded to the Discord app

## License

MIT
