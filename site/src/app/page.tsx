import Image from "next/image";
import { Suspense } from "react";
import { avatarUrl } from "@/lib/auth";
import { formatTokens, isPeriod, leaderboard, PERIODS, prettyModel, type Period } from "@/lib/leaderboard";

export default function Page({ searchParams }: PageProps<"/">) {
  return (
    <main>
      <header className="head">
        <Image width={52} height={52} src="/bee.png" alt="" />
        <div>
          <h1>Swarmly token leaderboard</h1>
          <p>Tokens used through T3 Code, VS Code and Cursor, from Claude and Codex.</p>
        </div>
      </header>
      <Suspense fallback={<Tabs period="week" />}>
        <PeriodTabs searchParams={searchParams} />
      </Suspense>
      <Suspense fallback={<div className="board skeleton" />}>
        <Board searchParams={searchParams} />
      </Suspense>
      <section className="join">
        <h2>Join the leaderboard</h2>
        <ol>
          <li>Run Swarmly (it shows your editor on your Discord profile).</li>
          <li>Open its settings page at <code>http://localhost:4777</code> and click <b>Join leaderboard</b>.</li>
          <li>Sign in with Discord. Your totals upload every few minutes.</li>
        </ol>
        <p className="note">
          Counts every model call made through T3 Code and the Claude Code and Codex extensions for VS Code and Cursor, read from the Claude and Codex logs on your computer, including cached input. Only daily
          totals per model are sent, never prompts or code. Numbers are self-reported. Swarmly is independent of these editors and Discord. Use <code>/leaderboard</code> in Discord after adding the
          Discord app linked to Swarmly.
        </p>
      </section>
    </main>
  );
}

async function period(searchParams: PageProps<"/">["searchParams"]): Promise<Period> {
  const p = (await searchParams).period;
  return isPeriod(p) ? p : "week";
}

function Tabs({ period }: { period: Period }) {
  return (
    <nav className="tabs" aria-label="Period">
      {(Object.keys(PERIODS) as Period[]).map((p) => (
        <a key={p} href={`/?period=${p}`} aria-current={p === period ? "page" : undefined}>
          {PERIODS[p].label}
        </a>
      ))}
    </nav>
  );
}

async function PeriodTabs({ searchParams }: { searchParams: PageProps<"/">["searchParams"] }) {
  return <Tabs period={await period(searchParams)} />;
}

async function Board({ searchParams }: { searchParams: PageProps<"/">["searchParams"] }) {
  const rows = await leaderboard(await period(searchParams));
  if (!rows.length) return <div className="board empty">Nobody has used tokens in this period yet.</div>;
  const top = rows[0].total;
  return (
    <div className="board" role="table" aria-label="Leaderboard">
      <div className="row labels" role="row">
        <span role="columnheader">#</span>
        <span role="columnheader">Person</span>
        <span role="columnheader" className="model">Top model</span>
        <span role="columnheader" className="num">Tokens</span>
      </div>
      {rows.map((r) => (
        <div key={r.discord_id} className={`row r${r.rank}`} role="row">
          <span className="rank mono" role="cell">{r.rank}</span>
          <div className="who" role="cell">
            <Image width={36} height={36} unoptimized src={avatarUrl(r, 64)} alt="" loading="lazy" />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="name">{r.global_name ?? r.username}</div>
              <div className="bar"><span style={{ width: `${Math.max(2, (r.total / top) * 100)}%` }} /></div>
            </div>
          </div>
          <span className="model" role="cell">{prettyModel(r.top_model)}</span>
          <span className="num mono" role="cell">
            <b>{formatTokens(r.total)}</b>
            <small>{formatTokens(r.output)} out</small>
          </span>
        </div>
      ))}
    </div>
  );
}
