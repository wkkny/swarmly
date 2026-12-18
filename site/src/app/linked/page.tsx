import { Suspense } from "react";

export default function Linked({ searchParams }: PageProps<"/linked">) {
  return (
    <main className="center">
      <div>
        <img src="/swarmly-stable.png" alt="" />
        <Suspense fallback={<h1>Linking…</h1>}>
          <Message searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}

async function Message({ searchParams }: { searchParams: PageProps<"/linked">["searchParams"] }) {
  const { error, name } = await searchParams;
  if (error) {
    return (
      <>
        <h1>Couldn&apos;t join</h1>
        <p>{String(error)}</p>
      </>
    );
  }
  return (
    <>
      <h1>You&apos;re on the leaderboard{name ? `, ${name}` : ""}</h1>
      <p>You can close this tab. Your T3 Code token totals upload in the background every few minutes.</p>
      <p><a href="/">See the leaderboard</a></p>
    </>
  );
}
