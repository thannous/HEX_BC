"use client";

import Link from "next/link";

import { SEND_GATING_CLEAR_MESSAGE, type SendBlocker, type SendBlockersReading } from "@/lib/estimates/send-blockers";

import { AssistantCard } from "./AssistantCard";

const LINK = "underline underline-offset-2 text-(--workbook-composer-send) outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const MUTED = "text-[11.5px] text-(--workbook-composer-muted)";
const time = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });

type ShowLine = ((lineId: string) => boolean) | undefined;

function Flag({ blocker, versionId, showLine }: { blocker: SendBlocker; versionId: string; showLine: ShowLine }) {
  const { target } = blocker;
  return (
    <li className="py-[3px]">
      <p className="text-[13px]">{blocker.label}</p>
      <p className={MUTED}>{blocker.description}</p>
      {blocker.forcing ? <p className={MUTED}>
        {blocker.forcing === "never" ? "Ne peut pas être forcé" : "Peut être forcé par un administrateur"}
      </p> : null}
      {target.kind === "lines" ? (
        <p className="text-[12px]">
          {target.lines.map((line, index) => <span key={line.id}>
            {index > 0 ? ", " : null}
            <Link href={`/dashboard/estimates/${versionId}/edit?focusItemId=${line.id}`} className={LINK} onClick={(event) => {
              // On the editor of this draft, the editor shows the line itself, under a filter, a search or a collapsed section.
              if (!showLine || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              if (showLine(line.id)) event.preventDefault();
            }}>{line.title}</Link>
          </span>)}
          {target.more > 0 ? ` et ${target.more} ${target.more > 1 ? "autres" : "autre"}` : null}
        </p>
      ) : target.kind === "register" ? (
        <p className="text-[12px]"><Link href={target.href} className={LINK}>Ouvrir le registre</Link></p>
      ) : null}
    </li>
  );
}

function Section({ title, blockers, versionId, showLine }: {
  title: string; blockers: readonly SendBlocker[]; versionId: string; showLine: ShowLine;
}) {
  if (blockers.length === 0) return null;
  const heading = `${title} (${blockers.length})`;
  return (
    <section aria-label={heading} className="not-first:mt-1.5 not-first:border-t not-first:border-(--workbook-composer-border) not-first:pt-1.5">
      <h4 className="font-[650]">{heading}</h4>
      <ul>{blockers.map((blocker, index) => <Flag key={`${blocker.key}-${index}`} blocker={blocker} versionId={versionId} showLine={showLine} />)}</ul>
    </section>
  );
}

/**
 * What blocks the send of a draft, drawn by the application from the send check (TI-742), without any model call:
 * the control's labels and descriptions, whether each blocker can be forced, and where to correct it. It forces nothing
 * and sends nothing.
 */
export function AssistantSendBlockersCard({ reading, showLine }: {
  reading: SendBlockersReading;
  /** The editor's own way to show a line of this draft, when it is the page; the link opens the editor otherwise. */
  showLine?: (lineId: string) => boolean;
}) {
  if (!reading.draft) {
    return <AssistantCard label="Contrôle d’envoi" title="Contrôle d’envoi"><p>{reading.message}</p></AssistantCard>;
  }
  const checked = new Date(reading.checkedAt);
  return (
    <AssistantCard label="Contrôle d’envoi" title="Contrôle d’envoi"
      meta={Number.isNaN(checked.getTime()) ? null : <time dateTime={reading.checkedAt}>{time.format(checked)}</time>}>
      {reading.blocking.length === 0 && reading.warnings.length === 0 ? <p>{SEND_GATING_CLEAR_MESSAGE}</p> : <>
        <Section title="Bloquants" blockers={reading.blocking} versionId={reading.versionId} showLine={showLine} />
        <Section title="Avertissements" blockers={reading.warnings} versionId={reading.versionId} showLine={showLine} />
      </>}
    </AssistantCard>
  );
}
