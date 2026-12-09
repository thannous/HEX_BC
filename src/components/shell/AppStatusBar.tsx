"use client";

import { lazy, Suspense, useState, type CSSProperties } from "react";
import { usePathname } from "next/navigation";
import { KeyboardIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { PageStatus } from "./page-status";

import styles from "../DashboardShell.module.css";

const AgentConnection = lazy(async () => ({
  default: (await import("@/components/webmcp/DesktopAgentConnection")).DesktopAgentConnection,
}));

function DesktopAgentButton({ scope }: { scope: string }) {
  const [origin, setOrigin] = useState<string | null>(null);
  const button = <Button size="xs" variant="ghost" onClick={() => setOrigin(window.location.href)}>Agent du poste</Button>;
  return origin ? <Suspense fallback={button}><AgentConnection scope={scope} initialPage={origin} /></Suspense> : button;
}

/** The status bar: the product's name and the facts of the document on screen on the left; the folded assistant's
 *  entry, the desktop agent, the shortcuts and the version on the right. The page's trail is the page head's, at the top
 *  of the page, at every width. The organisation is in the account's menu. */
export function AppStatusBar({ agentScope, appVersion, appBuildId, onShowShortcuts, status = null, assistantTarget = null, className }: {
  agentScope?: string | null;
  appVersion: string;
  appBuildId: string | null;
  onShowShortcuts: () => void;
  /** What the page on screen handed over (page-status.tsx). */
  status?: PageStatus | null;
  /** Where the dashboard's assistant lays its entry (DashboardAssistantWorkspace); none on a site without it. */
  assistantTarget?: ((element: HTMLDivElement | null) => void) | null;
  className?: string;
}) {
  const pathname = usePathname();
  return (
    <footer className={cn("no-print", styles.statusBar, className)}>
      {/* The wordmark from 64rem, where the bar is always on screen; under 64rem it is in the bottom bar. Text, not a
          link: the first space, « Accueil », leads home. */}
      <p className={styles.statusWordmark}>MergeOne</p>
      {status ? <StatusFacts status={status} /> : null}
      <div className={styles.statusEnd}>
        {assistantTarget ? <div ref={assistantTarget} className={styles.statusAssistant} /> : null}
        {agentScope && <DesktopAgentButton key={agentScope + ":" + pathname} scope={agentScope}/>}
        <Button
          variant="ghost"
          size="xs"
          className={styles.statusAction}
          aria-label="Afficher les raccourcis clavier"
          onClick={onShowShortcuts}
        >
          <KeyboardIcon aria-hidden="true" strokeWidth={1.75} />
          <span>Raccourcis</span>
          <kbd className={styles.statusKey}>?</kbd>
        </Button>
        <p
          role="note"
          className={styles.statusText}
          aria-label={`Version de l'application ${appVersion}${appBuildId ? `, build ${appBuildId}` : ""}`}
        >
          {`v${appVersion}${appBuildId ? ` · ${appBuildId}` : ""}`}
        </p>
      </div>
    </footer>
  );
}

/** Between two facts: the board's middle dot, a comma for a screen reader. */
function Separator() {
  return <><span aria-hidden="true" className={styles.statusSeparator}>·</span><span className="sr-only">, </span></>;
}

/**
 * One line that never grows: the sheet's name gives way first, cut in its middle; then the facts leave from the end,
 * the activity first. Read as one sentence naming the document; not announced as it changes, since the screens say
 * their own changes.
 */
function StatusFacts({ status }: Readonly<{ status: PageStatus }>) {
  const facts = [status.scale, status.format, status.page].filter((fact): fact is string => Boolean(fact));
  const names = Boolean(status.sheet) || facts.length > 0;
  return (
    <p className={styles.statusFacts}>
      {names ? <span className="sr-only">Document affiché : </span> : null}
      {status.sheet ? <StatusSheet label={status.sheet} /> : null}
      {facts.map((fact, index) => (
        <span key={index} className={styles.statusFact}>
          {index > 0 || status.sheet ? <Separator /> : null}
          {fact}
        </span>
      ))}
      {status.activity ? (
        <span className={styles.statusActivity}>
          {names ? <span className="sr-only">. </span> : null}
          {status.activity}
        </span>
      ) : null}
    </p>
  );
}

// The end of a sheet's name is kept whole: sheets of one set share their start and differ there (level, zone, index).
const KEPT_END = 16;
const NAME_BREAK = /[\s_\-.·/]/;

/** Where the kept end of a name starts: its last 16 characters, from the word they cut into. */
function sheetKeptEnd(label: string): number {
  if (label.length <= KEPT_END + 4) return 0;
  let start = label.length - KEPT_END;
  while (start > 0 && !NAME_BREAK.test(label[start - 1]) && label.length - start < KEPT_END + 8) start -= 1;
  return start > 0 && NAME_BREAK.test(label[start - 1]) ? start : label.length - KEPT_END;
}

/**
 * The sheet's name, cut in its middle when the bar lacks room. A press (a pen, a finger, Enter) shows it whole above
 * the bar: a name read only in a tooltip would be out of reach without a mouse. The bar keeps its one line.
 */
function StatusSheet({ label }: Readonly<{ label: string }>) {
  const cut = sheetKeptEnd(label);
  const head = label.slice(0, cut);
  const tail = label.slice(cut);
  // What the sheet keeps when the bar lacks room: its end and the ellipsis before it, in characters of the mono font.
  const keep = { "--status-sheet-keep": `${tail.length + (head ? 1 : 0)}ch` } as CSSProperties;
  return (
    <Popover>
      <PopoverTrigger render={(
        // eslint-disable-next-line mergeone/no-raw-primitive -- the bar's mono name, cut in its middle: no house button keeps that one line.
        <button type="button" style={keep} className={cn(styles.statusSheet,
          "cursor-pointer rounded-tag border-0 bg-transparent p-0 text-start text-inherit [font:inherit] focus-visible:outline-2 focus-visible:outline-ring")} />
      )}>
        {head ? <span className={styles.statusSheetHead}>{head}</span> : null}
        <span className={styles.statusSheetTail}>{tail}</span>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-auto max-w-[min(36rem,calc(100vw-2rem))]">
        <PopoverTitle className="typo-meta m-0">Document affiché</PopoverTitle>
        <p className="typo-data m-0 break-all">{label}</p>
      </PopoverContent>
    </Popover>
  );
}
