import Link from "next/link";
import Image from "next/image";
import { Suspense } from "react";

export default function Linked({ searchParams }: PageProps<"/linked">) {
  return (
    <main className="center">
      <div>
        <Image width={64} height={64} src="/bee.png" alt="" />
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
      <h1>Discord sign-in complete{name ? `, ${name}` : ""}</h1>
      <p>Return to Swarmly settings on the computer where you started. Your first sync is complete when you see your rankings there.</p>
      <p><Link href="/">See the leaderboard</Link></p>
    </>
  );
}
