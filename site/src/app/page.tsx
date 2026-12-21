import { FaBluesky, FaGithub, FaXTwitter } from "react-icons/fa6";
import { LuChartNoAxesColumn, LuShieldCheck, LuTerminal, LuUserRoundPlus } from "react-icons/lu";
import Avatar from "./avatar";
import { CopyCommand, JoinLink, Tabs } from "./interactions";
import Link from "next/link";
import Image from "next/image";
import { Suspense } from "react";
import { avatarUrl } from "@/lib/auth";
import { formatTokens, isPeriod, leaderboard, type Period } from "@/lib/leaderboard";

export default function Page({ searchParams }: PageProps<"/">) {
  return (
    <main className="standings">
      <header className="mast">
        <Link className="brand" href="/"><Image width={32} height={32} src="/bee.png" alt="" />Swarmly</Link>
        <JoinLink className="join-link"><LuUserRoundPlus aria-hidden="true" />Join the leaderboard</JoinLink>
      </header>
      <div className="layout">
        <section className="rankings" aria-label="Token rankings">
          <h1>Token leaderboard</h1>
          <Suspense fallback={<Tabs period="week" />}>
            <PeriodTabs searchParams={searchParams} />
          </Suspense>
          <Suspense fallback={<div className="board skeleton" />}>
            <Board searchParams={searchParams} />
          </Suspense>
        </section>
        <aside className="guide">
          <svg viewBox="0 0 314 128" className="flight" aria-hidden="true" fill="none">
            <defs>
              <pattern id="comb" width="54" height="31.18" patternUnits="userSpaceOnUse">
                <path d="M0 0h9l9 15.59L9 31.18H0m54 0h-9l-9-15.59L45 0h9M18 15.59h18" stroke="currentColor" strokeWidth="1"/>
              </pattern>
            </defs>
            <rect width="314" height="128" fill="url(#comb)" />
            <path d="M2 93C59 121 127 29 84 40C39 52 113 130 185 74" stroke="#e5ac43" strokeDasharray="3 6" strokeLinecap="round" strokeWidth="2"/>
            <g transform="translate(222 57) rotate(26)" stroke="#19150e" strokeWidth="3" strokeLinejoin="round">
              <path d="M-6-18Q-9-32-19-34M6-18Q9-32 19-34" stroke="#ffba22" strokeLinecap="round"/>
              <path fill="#fff1d4" d="M-9 4Q-42-26-50-5Q-56 8-30 23Q-21 28-9 4ZM9 4Q42-26 50-5Q56 8 30 23Q21 28 9 4Z"/>
              <path fill="#ffba22" d="M0-24 16-15V3L0 12-16 3V-15ZM0 9 16 18V29L0 20-16 29V18ZM0 23 15 32 0 43-15 32Z"/>
            </g>
          </svg>
          <h2><LuChartNoAxesColumn aria-hidden="true" />How rankings work</h2>
          <p>Developers are ranked by total tokens used in Claude Code and Codex, including cached input.</p>
          <p>Each bar compares usage with the leader for the selected period. Days start at midnight UTC.</p>
          <h3><LuShieldCheck aria-hidden="true" />Privacy</h3>
          <p>Names and ranks are public. Only daily token and call totals by tool and model are shared. Prompts, code and project names stay local.</p>
        </aside>
        <aside className="join" id="join" tabIndex={-1}>
          <h2><LuTerminal aria-hidden="true" />Join the leaderboard</h2>
          <ol>
            <li>Run this in your terminal and choose <strong>Set up Swarmly</strong>.<CopyCommand command="npx swarmly-discord" /></li>
            <li>Open <a href="http://localhost:4777">Swarmly settings</a> and join with Discord.</li>
            <li>Choose your tools under <strong>Leaderboard sharing</strong>.</li>
          </ol>
        </aside>
      </div>
      <footer>
        <span>Usage is self-reported. Swarmly is independent of Discord, Claude Code and Codex.</span>
        <nav aria-label="Community and sharing">
          <a target="_blank" rel="noopener noreferrer" href="https://github.com/wkkny/swarmly" aria-label="GitHub" title="GitHub"><FaGithub aria-hidden="true" /></a>
          <a target="_blank" rel="noopener noreferrer" href="https://twitter.com/intent/tweet?text=Swarmly%20token%20leaderboard&url=https%3A%2F%2Fswarmly-app.vercel.app" aria-label="Share on X" title="Share on X"><FaXTwitter aria-hidden="true" /></a>
          <a target="_blank" rel="noopener noreferrer" href="https://bsky.app/intent/compose?text=Swarmly%20token%20leaderboard%20https%3A%2F%2Fswarmly-app.vercel.app" aria-label="Share on Bluesky" title="Share on Bluesky"><FaBluesky aria-hidden="true" /></a>
        </nav>
      </footer>
    </main>
  );
}

async function period(searchParams: PageProps<"/">["searchParams"]): Promise<Period> {
  const p = (await searchParams).period;
  return isPeriod(p) ? p : "week";
}

async function PeriodTabs({ searchParams }: { searchParams: PageProps<"/">["searchParams"] }) {
  return <Tabs period={await period(searchParams)} />;
}

async function Board({ searchParams }: { searchParams: PageProps<"/">["searchParams"] }) {
  const rows = await leaderboard(await period(searchParams));
  if (!rows.length) return <div className="board empty"><strong>No shared usage yet</strong><span>Try a longer period or <JoinLink>join the leaderboard</JoinLink>.</span></div>;
  const top = rows[0].total;
  return (
    <div className="board" role="table" aria-label="Leaderboard">
      <div className="row labels" role="row">
        <span role="columnheader">Rank</span>
        <span role="columnheader">Developer</span>
        <span role="columnheader" className="model">Top model</span>
        <span role="columnheader" className="calls num">Calls</span>
        <span role="columnheader" className="num">Tokens</span>
      </div>
      {rows.map((r) => (
        <div key={r.discord_id} className={`row r${r.rank}`} role="row">
          <span className="rank mono" role="cell">{r.rank}</span>
          <div className="who" role="cell">
            <Avatar src={avatarUrl(r, 128)} name={r.global_name ?? r.username} />
            <div className="identity">
              <div className="name">{r.global_name ?? r.username}</div>
              <span className="mobile-model">{r.top_model}</span>
              <div className="bar" aria-hidden="true"><span style={{ width: `${(r.total / top) * 100}%` }} /></div>
            </div>
          </div>
          <span className="model" role="cell">{r.top_model}</span>
          <span className="calls num mono" role="cell">{r.calls.toLocaleString("en-US")}</span>
          <span className="num mono" role="cell" title={`${r.total.toLocaleString("en-US")} tokens`}>
            <b>{formatTokens(r.total)}</b>
            <small>{formatTokens(r.output)} out</small>
          </span>
        </div>
      ))}
    </div>
  );
}
