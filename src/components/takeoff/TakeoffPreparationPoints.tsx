"use client";

import { useState } from "react";

import { TakeoffPreparationSourcePreview } from "@/components/takeoff/TakeoffPreparationSourcePreview";
import { RESERVATION_NOT_TOLD, type PreparationSourceOption } from "@/components/takeoff/TakeoffPreparationFields";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberedItems } from "@/components/ui/numbered-items";
import { Textarea } from "@/components/ui/textarea";
import { orderTakeoffPreparationQuestions } from "@/lib/takeoff/preparation-assistance";
import type { TakeoffPreparation } from "@/lib/takeoff/preparation";
import { buildAffaireRegisterSectionHref } from "@/lib/affaires/register";
import { planReadingReservationReach } from "@/lib/takeoff/plan-reading-inputs";

type Unknown = TakeoffPreparation["unknowns"][number];
type Status = Unknown["status"];

const STATES: Record<Status, { label: string; variant: "warning" | "success" | "neutral" }> = {
  open: { label: "Ouvert", variant: "warning" },
  answered: { label: "Réponse retenue", variant: "success" },
  accepted: { label: "En réserve", variant: "neutral" },
  excluded: { label: "Hors périmètre", variant: "neutral" },
};
export function PointSummary({ draft, sources }: { draft: TakeoffPreparation; sources: TakeoffPreparation["sources"] }) {
  if (!draft.unknowns.length) return null;
  return <ul className="divide-y divide-border-subtle">
    {draft.unknowns.map(point => {
      const source = sources.find(item => item.document_id === point.source_document_id);
      const reach = planReadingReservationReach(sources, point);
      return <li key={point.id} className="py-2">
        <p className="font-medium">{point.question}</p>
        <p>{[source?.document_name, point.page && `p. ${point.page}`, STATES[point.status].label,
          point.answer, point.responsible].filter(Boolean).join(" · ")}</p>
        {reach !== "told" && <p className="text-warning">{RESERVATION_NOT_TOLD[reach]}</p>}
      </li>;
    })}
  </ul>;
}

const DECISIONS: { status: Exclude<Status, "open">; label: string }[] = [
  { status: "answered", label: "Réponse retenue" },
  { status: "accepted", label: "Garder en réserve" },
  { status: "excluded", label: "Hors périmètre" },
];

/** Who raised the point: the member (`manual:`), the dossier's plan reading (a plan's index, `source_revision:`), or the assistance. */
function origin(unknown: Unknown) {
  if (unknown.id.startsWith("manual:register:")) return "Repris des points à traiter";
  if (unknown.id.startsWith("manual:")) return "Ajouté par vous";
  if (unknown.id.startsWith("source_revision:")) return "Repris du dossier";
  return "Proposé par l’assistance";
}

/**
 * « Modifier » and « Supprimer » of a point the member added: its wording is rewritten in place (Entrée keeps it, Échap
 * leaves it), and removing it asks once, on the point itself. Points raised by the dossier or the assistance are set
 * out of scope instead: they would come back at the next reading.
 */
function ManualPointControls({ question, onRename, onRemove }: {
  question: string; onRename: (question: string) => void; onRemove: () => void;
}) {
  const [mode, setMode] = useState<"idle" | "edit" | "remove">("idle");
  const [text, setText] = useState(question);
  const save = () => { if (text.trim()) { onRename(text.trim()); setMode("idle"); } };
  if (mode === "edit") {
    return <div className="takeoff-prep-point-row">
      <Input autoFocus aria-label={`Libellé du point ${question}`} value={text} maxLength={4000}
        className="takeoff-prep-add-point-question pointer-coarse:h-11" onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); save(); }
          if (event.key === "Escape") { event.preventDefault(); setMode("idle"); }
        }} />
      <Button type="button" size="sm" className="pointer-coarse:h-11" disabled={!text.trim()} onClick={save}>Enregistrer</Button>
      <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" onClick={() => setMode("idle")}>Annuler</Button>
    </div>;
  }
  if (mode === "remove") {
    return <div role="group" aria-label={`Confirmer la suppression de ${question}`} className="takeoff-prep-point-row">
      <span className="text-sm">Supprimer ce point et sa réponse ?</span>
      <Button type="button" variant="danger" size="sm" className="pointer-coarse:h-11" onClick={onRemove}>Supprimer</Button>
      <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" onClick={() => setMode("idle")}>Garder</Button>
    </div>;
  }
  return <div className="takeoff-prep-point-row">
    <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" aria-label={`Modifier le point ${question}`}
      onClick={() => { setText(question); setMode("edit"); }}>Modifier</Button>
    <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" aria-label={`Supprimer le point ${question}`}
      onClick={() => setMode("remove")}>Supprimer</Button>
  </div>;
}

/** « 2 réponses retenues · 1 réserve · 1 ouvert », or « Aucun »: the points as the launch takes them. */
export function describePreparationPoints(unknowns: readonly Unknown[]) {
  const count = (status: Status) => unknowns.filter((unknown) => unknown.status === status).length;
  const parts = [
    [count("answered"), "réponse retenue", "réponses retenues"],
    [count("accepted"), "réserve", "réserves"],
    [count("excluded"), "hors périmètre", "hors périmètre"],
    [count("open"), "ouvert", "ouverts"],
  ] as const;
  return parts.filter(([value]) => value > 0).map(([value, one, many]) => `${value} ${value > 1 ? many : one}`).join(" · ") || "Aucun";
}

/**
 * The points to clarify of the page: what the plans do not say. Each says who raised it and on which piece, then takes
 * its retained answer, who decided it and the decision: the answer retained, kept as a reservation (a point whose impact
 * allows it), or out of scope. Choosing the decision shown again reopens the point; editing the answer keeps the decision.
 */
export function PreparationPoints({ draft, onChange, projectId, availableSources, orderedQuestionIds, effectiveSources = draft.sources }: {
  draft: TakeoffPreparation; onChange: (draft: TakeoffPreparation) => void; projectId: string;
  availableSources: PreparationSourceOption[]; orderedQuestionIds: string[];
  /** The sources the launch sends: a piece kept out of them tells the reader nothing. */
  effectiveSources?: TakeoffPreparation["sources"];
}) {
  // A changed point is a changed recap: the one confirmation at launch is asked again.
  const update = (id: string, patch: Partial<Unknown>) =>
    onChange({ ...draft, unknowns: draft.unknowns.map((item) => item.id === id ? { ...item, ...patch } : item),
      conventions: { ...draft.conventions, confirmed: false } });
  const remove = (id: string) =>
    onChange({ ...draft, unknowns: draft.unknowns.filter((item) => item.id !== id), conventions: { ...draft.conventions, confirmed: false } });
  return <NumberedItems label="Points à préciser" items={orderTakeoffPreparationQuestions(draft.unknowns, orderedQuestionIds).map((unknown) => {
    const state = STATES[unknown.status];
    const sourceName = unknown.source_document_id
      ? draft.sources.find((source) => source.document_id === unknown.source_document_id)?.document_name ?? unknown.source_document_id : null;
    const reach = planReadingReservationReach(effectiveSources, unknown);
    const incomplete = unknown.status !== "open" && !(unknown.answer?.trim() && unknown.responsible?.trim());
    return {
      id: unknown.id,
      title: unknown.question,
      // Once decided, the pressed decision under the answer says it.
      tag: unknown.status === "open" ? <Badge variant={state.variant}>{state.label}</Badge> : null,
      bodyProps: { role: "group", "aria-label": unknown.question },
      sentence: <>{origin(unknown)}{sourceName ? ` · ${sourceName}${unknown.page ? `, page ${unknown.page}` : ""}` : ""}
        {reach === "told" ? null : <span className="mt-1 block text-warning">{RESERVATION_NOT_TOLD[reach]}</span>}</>,
      action: <>
        {unknown.id.startsWith("manual:register:") && <a className="text-sm text-primary underline" target="_blank" rel="noreferrer"
          href={buildAffaireRegisterSectionHref({ projectId, focusEntryId: unknown.id.slice("manual:register:".length) })}>Voir le point dans le registre</a>}
        {unknown.source_document_id && availableSources.some((source) => source.document_id === unknown.source_document_id)
          ? <TakeoffPreparationSourcePreview projectId={projectId} documentId={unknown.source_document_id} name={sourceName ?? "la pièce concernée"} page={unknown.page} />
          : null}
        {unknown.id.startsWith("manual:")
          ? <ManualPointControls key={unknown.question} question={unknown.question}
            onRename={(question) => update(unknown.id, { question })} onRemove={() => remove(unknown.id)} />
          : null}
      </>,
      content: <div className="takeoff-prep-point">
        <Textarea className="min-h-16" aria-label={`Réponse retenue à ${unknown.question}`} placeholder="Réponse retenue"
          value={unknown.answer ?? ""} onChange={(event) => update(unknown.id, { answer: event.target.value || null })} />
        <div className="takeoff-prep-point-row">
          <Input className="takeoff-prep-point-decider" aria-label={`Décidé par, pour ${unknown.question}`} placeholder="Décidé par"
            value={unknown.responsible ?? ""} onChange={(event) => update(unknown.id, { responsible: event.target.value || null })} />
          <div role="group" aria-label={`Décision pour ${unknown.question}`} className="takeoff-prep-point-decisions">
            {DECISIONS.filter(({ status }) => status !== "accepted" || unknown.impact === "reservation").map(({ status, label }) =>
              <Button key={status} type="button" variant="outline" size="sm" aria-pressed={unknown.status === status}
                className="pointer-coarse:h-11 aria-pressed:border-primary aria-pressed:bg-primary/10"
                onClick={() => update(unknown.id, { status: unknown.status === status ? "open" : status })}>{label}</Button>)}
          </div>
        </div>
        {incomplete && <p className="text-xs text-warning">Ajoutez la réponse et qui décide.</p>}
      </div>,
    };
  })} />;
}
