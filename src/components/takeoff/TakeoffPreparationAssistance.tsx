"use client";

import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { assistTakeoffPreparationAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TakeoffPreparationSourcePreview } from "@/components/takeoff/TakeoffPreparationSourcePreview";
import { Textarea } from "@/components/ui/textarea";
import { AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS } from "@/lib/affaires/intake";
import {
  applyTakeoffPreparationProposal,
  attachTakeoffPreparationAssistanceProvenance,
  createTakeoffPreparationQuestion,
  orderTakeoffPreparationQuestions,
  type TakeoffPreparationAssistance as Assistance,
} from "@/lib/takeoff/preparation-assistance";
import { planReadingScope } from "@/lib/takeoff/plan-reading-inputs";
import { TAKEOFF_PREPARATION_OBJECTIVES, takeoffPreparationSchema, type TakeoffPreparation } from "@/lib/takeoff/preparation";
import type { TakeoffAssistancePlace } from "./TakeoffPreparationPage";

const FIELD_LABELS = {
  objective: "Objectif", "scope.lots": "Lots", "scope.networks": "Réseaux", "scope.levels": "Niveaux",
  "scope.zones": "Zones", "scope.inclusions": "Inclusions", "scope.exclusions": "Exclusions", "conventions.unit": "Unité",
};
const SCOPE_LABELS = {
  buildings: "Bâtiments", lots: "Lots", networks: "Réseaux", levels: "Niveaux", zones: "Zones", inclusions: "Inclusions", exclusions: "Exclusions",
};

export function TakeoffPreparationAssistance({ projectId, draft, onChange, save, disabled, onGoTo, onOrderQuestions }: {
  projectId: string;
  draft: TakeoffPreparation;
  onChange: (draft: TakeoffPreparation) => void;
  save: () => Promise<number | null>;
  disabled: boolean;
  /** Leads to the place a proposal talks about; the surface knows which of its steps holds it. */
  onGoTo: (place: TakeoffAssistancePlace) => void;
  onOrderQuestions: (ids: string[]) => void;
}) {
  const [instruction, setInstruction] = useState("");
  const [submittedInstruction, setSubmittedInstruction] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Assistance | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [accepted, setAccepted] = useState<string[]>([]);
  const [editingExclusion, setEditingExclusion] = useState<{ text: string; proposalId?: string } | null>(null);
  const [manualNotice, setManualNotice] = useState("");
  const baseDraft = useRef("");
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const stale = result !== null && (baseDraft.current !== JSON.stringify(draft) || submittedInstruction !== instruction.trim());
  const exclusionEditor = editingExclusion?.proposalId && stale ? null : editingExclusion;
  const transmittedScope = planReadingScope(draft.scope);
  const scopeRows = Object.entries(SCOPE_LABELS).map(([field, label]) => ({
    label, values: transmittedScope[field as keyof typeof SCOPE_LABELS] ?? [],
  })).filter(({ values }) => values.length > 0);

  useEffect(() => {
    if (stale) onOrderQuestions([]);
  }, [onOrderQuestions, stale]);

  async function propose() {
    const submitted = instruction.trim();
    const before = JSON.stringify(latestDraft.current);
    setBusy(true);
    setError(null);
    setResult(null);
    setAccepted([]);
    setEditingExclusion(null);
    setManualNotice("");
    setSubmittedInstruction(submitted);
    onOrderQuestions([]);
    try {
      const expectedRevision = await save();
      const response = unwrapTakeoffActionResult(await assistTakeoffPreparationAction({ projectId, expectedRevision, instruction: submitted || undefined }));
      baseDraft.current = before;
      setResult(response);
      setAccepted([]);
      if (JSON.stringify(latestDraft.current) === before) onOrderQuestions(response.decisions.ordered_question_ids);
    } catch (cause) {
      setError(cause instanceof TakeoffActionError ? cause.message : "L'assistance est indisponible. Poursuivez la préparation manuellement.");
    } finally { setBusy(false); }
  }

  function adopt(id: string, next: TakeoffPreparation) {
    const traced = result && next !== draft ? attachTakeoffPreparationAssistanceProvenance(next, result, id) : next;
    baseDraft.current = JSON.stringify(traced);
    onChange(traced);
    setAccepted((previous) => [...previous, id]);
  }

  function sources(ids: string[]) {
    return ids.map((sourceId) => draft.sources.find((source) => source.document_id === sourceId)?.document_name ?? "Source à revoir").join(" · ") || "Aucune source établie";
  }

  function addExclusion() {
    const value = exclusionEditor?.text.trim();
    if (!value || disabled || busy) return;
    if (draft.scope.exclusions.some((entry) => entry.toLocaleLowerCase("fr-FR") === value.toLocaleLowerCase("fr-FR"))) {
      setManualNotice("Cette exclusion figure déjà dans le métré.");
      setEditingExclusion(null);
      return;
    }
    const scope = takeoffPreparationSchema.shape.scope.safeParse({
      ...draft.scope, exclusions: [...draft.scope.exclusions, value], confirmed: false,
    });
    if (!scope.success) {
      setManualNotice("Impossible d’ajouter cette exclusion. Vérifiez la taille de la liste des exclusions.");
      return;
    }
    const next = { ...draft, scope: scope.data };
    if (exclusionEditor?.proposalId) {
      const proposalId = exclusionEditor.proposalId;
      setResult((current) => current && ({ ...current, proposals: current.proposals.filter((proposal) => proposal.id !== proposalId) }));
      if (!stale) baseDraft.current = JSON.stringify(next);
    }
    onChange(next);
    setManualNotice("Exclusion ajoutée au métré.");
    setEditingExclusion(null);
  }

  return <details className="rounded-control border border-border bg-surface-subtle p-4">
    <summary className="cursor-pointer text-sm font-medium">Assistance au cadrage</summary>
    <div className="mt-4 space-y-4">
      <p className="text-sm text-muted-foreground">Indiquez les zones, ouvrages ou cas particuliers que l’IA doit prendre en compte pendant le métré. Vous pourrez choisir ce qui est ajouté au périmètre.</p>
      <label className="block space-y-1 text-sm"><span>Votre consigne pour le métré</span><Textarea maxLength={2000} value={instruction} onChange={(event) => setInstruction(event.target.value)} placeholder="Ex. Ne pas considérer les locaux techniques." disabled={disabled || busy} /></label>
      <Button type="button" variant="outline" size="sm" onClick={() => void propose()} disabled={disabled || busy}>{busy ? "Analyse en cours…" : instruction.trim() ? "Analyser ma consigne" : "Proposer un cadrage"}</Button>
      <div aria-live="polite" className="space-y-4">
        {error && <p className="text-sm text-warning">{error}</p>}
        {result && <>
          {result.status !== "available" ? <div className="space-y-1 text-sm">
            <p className="font-medium">Assistance indisponible</p>
            <p className="text-muted-foreground">{result.message}</p>
            {submittedInstruction && <p>La consigne n’a pas été analysée.</p>}
            {result.capabilities.writing.provider === "chatgpt" && <Link href="/dashboard/profile" className="text-primary underline">Ouvrir Mon profil</Link>}
          </div> : <>
            {(result.proposals.length > 0 || result.questions.length > 0) && <h4 className="text-sm font-semibold">{submittedInstruction ? "Ce que l’assistant a compris" : "Propositions de cadrage"}</h4>}
            {!stale && result.proposals.length === 0 && result.questions.length === 0 && !manualNotice && <p className="text-sm text-muted-foreground">{submittedInstruction ? "Aucune modification de périmètre n’a été proposée pour cette consigne." : "Aucune modification du cadrage proposée."}</p>}
          </>}
          {result.capabilities.writing.billing && <p className="text-xs text-muted-foreground">
            Rédaction via {result.capabilities.writing.billing === "chatgpt_plan" ? "le forfait ChatGPT" : "l’API configurée"}.
          </p>}
          {result.capabilities.decisions.status === "available" && result.decisions.status !== "unavailable" && <p className="text-xs text-muted-foreground">Classement via l’API Decisions, avec une connexion distincte.</p>}
          {stale && (result.proposals.length > 0 || result.questions.length > 0) && <p className="text-sm text-warning">La consigne ou le cadrage a changé. Relancez l’assistance pour actualiser les propositions.</p>}
          {!stale && result.proposals.map((proposal) => {
            const applied = accepted.includes(proposal.id);
            const exclusion = proposal.field === "scope.exclusions";
            const next = applyTakeoffPreparationProposal(draft, proposal);
            return <div key={proposal.id} className="space-y-2 rounded-control border border-border bg-surface p-4 text-sm">
              <p className="font-medium">{proposal.field.startsWith("scope.") && "Périmètre › "}{FIELD_LABELS[proposal.field]} · {applied ? "Ajouté au brouillon" : "À confirmer"}</p>
              <p className="wrap-anywhere">{proposal.field === "objective" ? proposal.values.map((value) => value in TAKEOFF_PREPARATION_OBJECTIVES ? TAKEOFF_PREPARATION_OBJECTIVES[value as keyof typeof TAKEOFF_PREPARATION_OBJECTIVES] : value).join(" · ") : proposal.values.join(" · ")}</p>
              <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">Origine et explication</summary><p className="mt-1">{proposal.origin === "instruction" ? "Votre consigne pour le métré" : sources(proposal.source_document_ids)}</p><p className="mt-1">{proposal.explanation}</p>{proposal.source_document_ids.map((sourceId) => <TakeoffPreparationSourcePreview key={sourceId} projectId={projectId} documentId={sourceId} name={draft.sources.find((source) => source.document_id === sourceId)?.document_name ?? "la pièce"} />)}</details>
              {!applied && <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" disabled={disabled || next === draft} onClick={() => adopt(proposal.id, next)}>{exclusion ? "Ajouter au métré" : `Utiliser la proposition pour ${FIELD_LABELS[proposal.field]}`}</Button>
                {exclusion && proposal.values.length === 1 && <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setEditingExclusion({ text: proposal.values[0], proposalId: proposal.id })}>Corriger la proposition</Button>}
              </div>}
            </div>;
          })}
          {!stale && orderTakeoffPreparationQuestions(result.questions, result.decisions.ordered_question_ids).map((question) => <div key={question.id} className="space-y-2 rounded-control border border-border bg-surface p-4 text-sm"><p className="font-medium">{question.question}</p><details className="text-xs text-muted-foreground"><summary className="cursor-pointer">Pourquoi cette question ?</summary><p className="mt-1">{question.explanation}</p><p className="mt-1">Sources : {sources(question.source_document_ids)}</p></details><button type="button" className={buttonVariants({ variant: "outline", size: "sm" })} disabled={disabled || accepted.includes(question.id)} onClick={() => { adopt(question.id, createTakeoffPreparationQuestion(draft, question)); onGoTo("questions"); }}>Ajouter ce point à préciser</button></div>)}
          {!stale && (result.decisions.status === "available" || result.decisions.status === "partial") && result.decisions.document_classifications.length > 0 && <details open={!submittedInstruction} className="space-y-2 rounded-control border border-border bg-surface p-4 text-sm">
            <summary className="cursor-pointer font-medium">Classement proposé des pièces</summary>
            <p className="text-xs text-muted-foreground">Decisions : {result.decisions.message} Accès API distinct de la connexion ChatGPT.</p>
            <ul aria-label="Propositions de classement des pièces" className="space-y-2">
              {result.decisions.document_classifications.map((classification) => <li key={classification.document_id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <span className="min-w-0 break-words">{sources([classification.document_id])}</span>
                <span className="text-xs text-muted-foreground">{classification.status === "proposed" && classification.document_kind ? `${AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS[classification.document_kind]} · À confirmer` : "À classer"}</span>
              </li>)}
            </ul>
          </details>}
          {result.decisions.next_action && !stale && <button type="button" className="text-sm text-primary underline" onClick={() => onGoTo(result.decisions.next_action!)}>Voir la prochaine étape proposée</button>}
        </>}
      </div>
      {exclusionEditor ? <div className="space-y-2">
        <label className="block space-y-1 text-sm"><span>Exclusion à ajouter</span><Input value={exclusionEditor.text} maxLength={1000}
          disabled={disabled || busy} placeholder="Ex. Locaux techniques" onChange={(event) => setEditingExclusion({ ...exclusionEditor, text: event.target.value })}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addExclusion(); } }} /></label>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={addExclusion} disabled={disabled || busy || !exclusionEditor.text.trim()}>Ajouter l’exclusion au métré</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditingExclusion(null)}>Annuler</Button>
        </div>
      </div> : <Button type="button" size="sm" variant="outline" disabled={disabled || busy} onClick={() => { setManualNotice(""); setEditingExclusion({ text: "" }); }}>Renseigner une exclusion manuellement</Button>}
      <div className="space-y-2 border-t border-border pt-4 text-sm">
        <h4 className="font-semibold">Périmètre transmis au lecteur de plans au lancement</h4>
        {manualNotice && <p role="status">{manualNotice}</p>}
        {scopeRows.length > 0 ? <dl className="space-y-1">
          {scopeRows.map(({ label, values }) => <div key={label} className="flex flex-wrap gap-x-2">
            <dt className="font-medium">{label}</dt><dd className="wrap-anywhere text-muted-foreground">{values.join(" · ")}</dd>
          </div>)}
        </dl> : <p className="text-muted-foreground">Aucun périmètre particulier à transmettre.</p>}
        {transmittedScope.exclusions.length < draft.scope.exclusions.length && <p className="text-muted-foreground">Certaines exclusions du brouillon contiennent des informations que le lecteur de plans ne reçoit pas.</p>}
      </div>
    </div>
  </details>;
}
