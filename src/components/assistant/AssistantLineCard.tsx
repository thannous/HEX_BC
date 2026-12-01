"use client";

import { estimateLineCard, type EstimateLineDetail } from "@/lib/assistant/line-card";

import { AssistantCard, AssistantCardButton, AssistantCardLink, AssistantCardRows } from "./AssistantCard";

/**
 * The saved calculation of one estimate line, drawn by the application from the
 * engine reading, without any model call. Its actions reuse the editor's own:
 * the focus link of a citation, the supplier comparison the editor declared for
 * this line, and an ordinary written question.
 */
export function AssistantLineCard({ detail, versionId, compareSuppliers, askCctp }: {
  detail: EstimateLineDetail;
  versionId: string;
  /** Present only when the editor declared the comparison for this line. */
  compareSuppliers?: () => void;
  /** Null while a question cannot be sent. */
  askCctp: (() => void) | null;
}) {
  const card = estimateLineCard(detail);
  return (
    <AssistantCard label={`Calcul de la ligne ${card.title}`} title={card.title} details={card.quantity} meta={card.meta}
      footer={<>
        <AssistantCardLink href={`/dashboard/estimates/${versionId}/edit?focusItemId=${detail.id}`}>Ouvrir la ligne</AssistantCardLink>
        {compareSuppliers ? <AssistantCardButton type="button" onClick={compareSuppliers}>Comparer les fournisseurs</AssistantCardButton> : null}
        <AssistantCardButton type="button" disabled={!askCctp} onClick={() => askCctp?.()}>Que dit le CCTP ?</AssistantCardButton>
      </>}>
      <AssistantCardRows rows={card.rows} />
      {card.notes.map((note) => <p key={note} className="pt-1.5 text-[11.5px] text-(--workbook-composer-muted)">{note}</p>)}
    </AssistantCard>
  );
}
