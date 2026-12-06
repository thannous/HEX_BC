"use client";

import { SEND_GATING_CLEAR_MESSAGE, type SendBlocker, type SendBlockersReading } from "@/lib/estimates/send-blockers";

import { AssistantCard, AssistantCardInlineLink, AssistantCardNote, AssistantCardState } from "./AssistantCard";

const time = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });

type ShowLine = ((lineId: string) => boolean) | undefined;

function Flag({ blocker, versionId, showLine }: { blocker: SendBlocker; versionId: string; showLine: ShowLine }) {
  const { target } = blocker;
  return (
    <li className="py-1">
      <p className="m-0">{blocker.label}</p>
      <AssistantCardNote>{blocker.description}</AssistantCardNote>
      {blocker.forcing ? <AssistantCardNote>
        {blocker.forcing === "never" ? "Ne peut pas être forcé" : "Peut être forcé par un administrateur"}
      </AssistantCardNote> : null}
      {target.kind === "lines" ? (
        <p className="m-0 text-xs">
          {target.lines.map((line, index) => <span key={line.id}>
            {index > 0 ? ", " : null}
            <AssistantCardInlineLink href={`/dashboard/estimates/${versionId}/edit?focusItemId=${line.id}`} onClick={(event) => {
              // On the editor of this draft, the editor shows the line itself, under a filter, a search or a collapsed section.
              if (!showLine || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              if (showLine(line.id)) event.preventDefault();
            }}>{line.title}</AssistantCardInlineLink>
          </span>)}
          {target.more > 0 ? ` et ${target.more} ${target.more > 1 ? "autres" : "autre"}` : null}
        </p>
      ) : target.kind === "register" ? (
        <p className="m-0 text-xs"><AssistantCardInlineLink href={target.href}>Ouvrir le registre</AssistantCardInlineLink></p>
      ) : null}
    </li>
  );
}

function Section({ title, sign, blockers, versionId, showLine }: {
  title: string; sign: "blocking" | "proposed"; blockers: readonly SendBlocker[]; versionId: string; showLine: ShowLine;
}) {
  if (blockers.length === 0) return null;
  const heading = `${title} (${blockers.length})`;
  return (
    <section aria-label={heading} className="not-first:border-t not-first:border-(--workbook-composer-rule) not-first:pt-2">
      <h4 className="m-0 font-semibold"><AssistantCardState kind={sign}>{heading}</AssistantCardState></h4>
      <ul className="m-0 list-none p-0">{blockers.map((blocker, index) => <Flag key={`${blocker.key}-${index}`} blocker={blocker} versionId={versionId} showLine={showLine} />)}</ul>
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
    return <AssistantCard label="Contrôle d’envoi" title="Contrôle d’envoi"><p className="m-0">{reading.message}</p></AssistantCard>;
  }
  const checked = new Date(reading.checkedAt);
  return (
    <AssistantCard label="Contrôle d’envoi" title="Contrôle d’envoi"
      position={Number.isNaN(checked.getTime()) ? null : <time dateTime={reading.checkedAt}>{time.format(checked)}</time>}>
      {reading.blocking.length === 0 && reading.warnings.length === 0
        ? <p className="m-0"><AssistantCardState kind="validated">{SEND_GATING_CLEAR_MESSAGE}</AssistantCardState></p> : <>
          <Section title="Bloquants" sign="blocking" blockers={reading.blocking} versionId={reading.versionId} showLine={showLine} />
          <Section title="Avertissements" sign="proposed" blockers={reading.warnings} versionId={reading.versionId} showLine={showLine} />
        </>}
    </AssistantCard>
  );
}
