<img src="https://raw.githubusercontent.com/wkkny/swarmly/main/web/bee.png" alt="Swarmly worker bee" width="96" height="96" />

# Swarmly

Swarmly is independent and is not affiliated with any of the editors it supports or with Discord.

Track Claude Code and Codex usage locally across terminals and editors. Optionally show your editor activity on Discord and compete on the
[Swarmly token leaderboard](https://swarmly-app.vercel.app).

> **Playing Swarmly**
> Working on my-app
> \#1 on the weekly leaderboard
> 01:12:34 elapsed

## Check usage locally

Run `npx swarmly-discord usage` or `node bin/cli.mjs usage` from a checkout. Once the package is available, the report works offline without setup, a running editor, a Discord account or a background service.

Swarmly reads recorded calls in `~/.claude/projects` and `~/.codex/sessions`, including terminal sessions, extensions and automation. It respects `CLAUDE_CONFIG_DIR` and `CODEX_HOME`. Calls missing from those logs cannot be counted. Totals include cached input and use UTC days. Weeks start on Monday.

### Projects from local sessions

Open [Privacy → My projects](http://localhost:4777/#harness-presence) in settings. Click **Choose projects**, check the folders you want, then click **Save**. Search across suggested projects and other folders. Only folders you add appear in local project totals and harness presence. Removing one keeps overall usage and leaderboard totals unchanged. Use **Manage hidden** to hide specific names on Discord.

Claude Code supplies working folders on assistant messages and Codex on sessions and turns. Swarmly looks for a local Git or Mercurial root, then common software manifests. T3 worktrees are grouped by repository. These are suggestions, so chats inside a selected project still count toward that project. Matching folder names can be selected separately but their displayed totals are grouped by name. Project names and paths stay out of leaderboard uploads.

**Harness presence** is off by default. Enable it under **Privacy** to prioritize new calls from added projects over editor activity for five minutes. Swarmly checks tracked tools every 30 seconds. Background calls can also trigger presence. **Hidden projects** and **Show nothing** apply to harness projects. Local reports still show their names.

## Supported editors for Discord presence

T3 Code, Zed, and VS Code with its forks: VSCodium, Cursor, Grok Build, Windsurf, Devin, Trae, Kiro, Void and Positron.
When several are open, Discord shows the one you used most recently.

## Install

For optional Discord presence, open Discord desktop. Run these commands with Node.js 22.13 or later. No dependency install is needed.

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

Choose **Set up Swarmly** with the arrow keys and Enter. Press **q** to exit without changes.
Swarmly checks your setup, starts itself in the background at every login, and opens the settings page
at http://localhost:4777. Then:

1. In Discord, turn on **Settings → Activity Privacy → Share your detected activities with others**.
2. Optional: on the settings page, join with Discord and choose which tools to share.

Needs Node.js 22.13 or later, or Bun. Works on macOS, Linux and Windows.

| | Starts at login with | `swarmly-discord` command |
| --- | --- | --- |
| macOS | LaunchAgent | `~/.local/bin` |
| Linux | systemd user service, or an autostart entry where systemd isn't available (WSL, some distros) | `~/.local/bin` |
| Windows | Startup folder | `%LOCALAPPDATA%\Microsoft\WindowsApps` |

On Linux, Discord and editors installed with Flatpak or Snap are detected too.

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
| `swarmly-discord` | Open the interactive menu (runs setup when input or output is redirected or TERM is dumb) |
| `swarmly-discord setup` | Set up or restart directly. Add `--no-open` to skip the browser |
| `swarmly-discord start` | Run in the foreground instead |
| `swarmly-discord stop` | Stop and remove from login items (keeps settings) |
| `swarmly-discord uninstall` | Stop and remove the login item and CLI link (keeps settings) |
| `swarmly-discord status` | Show what's running |
| `swarmly-discord usage` | Print local Claude Code and Codex token totals |
| `swarmly-discord open` | Open the settings page |

From the checkout, run `node bin/cli.mjs <command>`. To update, run `git pull --ff-only` and then `node bin/cli.mjs setup`. With a package runner, prefix with `npx`, `bunx`, `pnpm dlx` or `yarn dlx`. To update, run `npx swarmly-discord@latest setup`.

## Settings page

Change the status text, the activity type (Playing, Watching, Listening to, Competing in) and
name, hide projects, toggle the Stable or Nightly icon and timer, and add a button. A live preview
shows the Discord card and member list. Text can use `{project}`, `{app}` (the editor's name), `{channel}`,
`{version}`, and once you've joined the leaderboard `{rank}`, `{tokens}`, `{rankToday}`,
`{tokensToday}`, `{rankAll}` and `{tokensAll}`.

## Token leaderboard

New accounts start with sharing off. Joining makes your Discord identity and rank public. Choose which tools to share separately. Existing linked installations keep sharing only sessions marked as T3 Code or the VS Code extensions until you explicitly expand sharing or turn it off.

Every five minutes Swarmly sends daily totals for the shared tools, grouped by tool and model. These include input, cached reads and writes, output and call counts. Prompts, code and project paths stay local. The sync window runs from 800 days ago through tomorrow (UTC). Expanding sharing can change historical scores. A sync replaces matching totals, so two computers using the same account can overwrite each other's totals.

Turning off sharing stops future uploads. Previously uploaded totals remain on the leaderboard. Choosing **Leave** and confirming deletion on the settings page removes your account and totals.

In Discord, `/leaderboard` shows the top 10 once the Discord app for Swarmly is added to your account or server.

## Privacy

- Reads T3 Code metadata, the process list, and each supported editor's workspace history in read-only mode. When several editors are open, Discord shows the one you used most recently. No macOS Automation or Accessibility permission is needed. Discord receives your configured activity, including the project name by default.
- The settings page only listens on `127.0.0.1`.
- Local reports scan enabled sources without uploading. Background sync only uploads shared sources. Your settings, token and caches are in `~/.swarmly`.

## Repository layout

- `bin/cli.mjs`: the `swarmly-discord` command (setup, background service)
- `src/daemon.mjs`: talks to Discord, serves the settings page, uploads usage
- `src/usage.mjs`: aggregates recorded calls from the adapters in `src/harnesses/`
- `web/index.html`: the settings page
- `site/`: the leaderboard website and `/leaderboard` bot (Next.js on Vercel, Neon Postgres)
- `icons/`: the Stable and Nightly icons uploaded to the Discord app

## License

MIT
