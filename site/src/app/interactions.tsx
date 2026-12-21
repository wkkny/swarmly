"use client";

import Link, { useLinkStatus } from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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

/**
 * Period tabs with one pill that slides to whichever tab the pointer (or keyboard focus) is on,
 * and back to the selected tab when it leaves. Before it has measured, the selected tab draws its
 * own background, so the first paint and no-JS both look right.
 */
export function Tabs({ period }: { period: Period }) {
  const nav = useRef<HTMLElement>(null);
  const [target, setTarget] = useState<Period | null>(null);
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  const shown = target ?? period;

  const measure = useCallback(() => {
    const el = nav.current?.querySelector<HTMLElement>(`[data-period="${shown}"]`);
    if (el) setPill({ x: el.offsetLeft, w: el.offsetWidth });
  }, [shown]);

  useLayoutEffect(measure, [measure]);
  useEffect(() => {
    if (!nav.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(nav.current);
    return () => observer.disconnect();
  }, [measure]);

  const follow = (e: { target: EventTarget }) => {
    const p = (e.target as HTMLElement).closest<HTMLElement>("[data-period]")?.dataset.period as Period | undefined;
    if (p) setTarget(p);
  };

  return (
    <nav
      ref={nav}
      className="tabs"
      aria-label="Period"
      data-ready={pill ? "" : undefined}
      onPointerOver={follow}
      onPointerDown={follow}
      onFocus={follow}
      onPointerLeave={() => setTarget(null)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setTarget(null); }}
    >
      {pill && <span className="tab-pill" aria-hidden="true" style={{ transform: `translateX(${pill.x}px)`, width: pill.w }} />}
      {(Object.keys(PERIODS) as Period[]).map((p) => (
        <Link key={p} data-period={p} href={`/?period=${p}`} scroll={false} replace aria-current={p === period ? "page" : undefined}>
          <TabLabel label={PERIODS[p].label} />
        </Link>
      ))}
    </nav>
  );
}
