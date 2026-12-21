"use client";

import Link, { useLinkStatus } from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { LuCheck, LuCopy } from "react-icons/lu";
import { PERIODS, type Period } from "@/lib/periods";

export function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const code = useRef<HTMLElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
    } catch {
      // Clipboard can be blocked (insecure origin, permissions). Select the text so ⌘C still works.
      const range = document.createRange();
      if (code.current) range.selectNodeContents(code.current);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1800);
  }

  return (
    <button type="button" className="command" data-copied={copied || undefined} onClick={copy} aria-label={`Copy command: ${command}`}>
      <code ref={code}>{command}</code>
      <span className="copy-icon" aria-hidden="true">{copied ? <LuCheck /> : <LuCopy />}</span>
      <span className="copy-status" aria-live="polite">{copied ? "Copied" : ""}</span>
    </button>
  );
}

/** Scrolls to the join panel and replays its highlight on every click, even when it's already in view. */
export function JoinLink({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <a
      className={className}
      href="#join"
      onClick={(e) => {
        const panel = document.getElementById("join");
        if (!panel || e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
        panel.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "nearest" });
        panel.removeAttribute("data-flash");
        void panel.offsetWidth; // restart the animation
        panel.setAttribute("data-flash", "");
        panel.focus({ preventScroll: true });
        history.replaceState(null, "", "#join");
      }}
    >
      {children}
    </a>
  );
}

function TabLabel({ label }: { label: string }) {
  const { pending } = useLinkStatus();
  return <span data-pending={pending || undefined}>{label}</span>;
}

export function Tabs({ period }: { period: Period }) {
  return (
    <nav className="tabs" aria-label="Period">
      {(Object.keys(PERIODS) as Period[]).map((p) => (
        <Link key={p} href={`/?period=${p}`} scroll={false} replace aria-current={p === period ? "page" : undefined}>
          <TabLabel label={PERIODS[p].label} />
        </Link>
      ))}
    </nav>
  );
}
