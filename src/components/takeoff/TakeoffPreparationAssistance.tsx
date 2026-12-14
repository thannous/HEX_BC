"use client";

import { useProfileKeyCeiling } from "@/components/ai/useProfileKeyCeiling";
import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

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
const WRITING_BILLING = {
  chatgpt_plan: "Via le forfait ChatGPT", personal_api_key: "Via la clé API OpenAI (facturée)", separate_api: "Via la clé API OpenAI (facturée)",
} as const;
/** Pen and finger: every control of the rubric is at least 44 px tall on a coarse pointer. */
const TOUCH = "pointer-coarse:h-11";
const TOUCH_TEXT = "pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center";
/** A summary keeps its disclosure marker: it grows by its padding. */
const TOUCH_SUMMARY = "pointer-coarse:py-4";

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
  const offer = useProfileKeyCeiling("generationOrDocument");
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
  // The step « Ce que je veux mesurer » already says the scope; only what the reader will not receive is said here.
  const withheld = planReadingScope(draft.scope).exclusions.length < draft.scope.exclusions.length;
  const id = useId();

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
      const response = unwrapTakeoffActionResult(await assistTakeoffPreparationAction({ projectId, expectedRevision, ...(offer && { offerId: offer.offerId }), instruction: submitted || undefined }));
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

  const display = (proposal: Assistance["proposals"][number]) => (proposal.field === "objective"
    ? proposal.values.map((value) => value in TAKEOFF_PREPARATION_OBJECTIVES ? TAKEOFF_PREPARATION_OBJECTIVES[value as keyof typeof TAKEOFF_PREPARATION_OBJECTIVES] : value)
    : proposal.values).join(" · ");
  const found = result !== null && (result.proposals.length > 0 || result.questions.length > 0);

  return <section aria-labelledby={`${id}-title`} className="takeoff-prep-assist">
    <h3 id={`${id}-title`} className="takeoff-prep-aside-title">Assistance au cadrage</h3>
    <label className="grid gap-1 text-sm"><span className="font-medium">{draft.scope.instruction ? "Précision pour l’assistant" : "Consigne pour le métré"}</span>
      <Textarea maxLength={2000} value={instruction} onChange={(event) => setInstruction(event.target.value)} placeholder="Ex. Pas de locaux techniques."
        disabled={disabled || busy} className="min-h-20 px-4 py-2" /></label>
    {offer && <p className="text-sm text-muted-foreground">{offer.notice}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" size="sm" className={TOUCH} onClick={() => void propose()} disabled={disabled || busy}>
        {busy ? "Analyse en cours…" : instruction.trim() ? "Analyser la consigne" : "Proposer un cadrage"}</Button>
      {!exclusionEditor && <Button type="button" size="sm" variant="ghost" className={TOUCH} disabled={disabled || busy}
        onClick={() => { setManualNotice(""); setEditingExclusion({ text: "" }); }}><Plus aria-hidden />Ajouter une exclusion</Button>}
    </div>
    {exclusionEditor && <div className="grid gap-2">
      <label className="grid gap-1 text-sm"><span>Exclusion à ajouter</span><Input value={exclusionEditor.text} maxLength={1000}
        disabled={disabled || busy} placeholder="Ex. Locaux techniques" onChange={(event) => setEditingExclusion({ ...exclusionEditor, text: event.target.value })}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addExclusion(); } }} /></label>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" className={TOUCH} onClick={addExclusion} disabled={disabled || busy || !exclusionEditor.text.trim()}>Ajouter l’exclusion au métré</Button>
        <Button type="button" size="sm" variant="ghost" className={TOUCH} onClick={() => setEditingExclusion(null)}>Annuler</Button>
      </div>
    </div>}
    <div aria-live="polite" className="grid gap-2">
      {error && <p className="text-sm text-warning">{error}</p>}
      {manualNotice && <p role="status" className="text-sm">{manualNotice}</p>}
      {result && <>
        {result.status !== "available" ? <p className={result.status === "failed" ? "text-xs text-warning" : "text-xs text-muted-foreground"}>
          {result.message} <Link href="/dashboard/profile" className={`text-primary underline ${TOUCH_TEXT}`}>Mon profil</Link>
        </p> : result.capabilities.writing.billing && <p className="text-xs text-muted-foreground">{WRITING_BILLING[result.capabilities.writing.billing]}</p>}
        {stale && found && <p className="text-xs text-warning">Consigne ou cadrage modifié : relancez l’analyse.</p>}
        {!stale && !found && result.status === "available" && !manualNotice && <p className="text-xs text-muted-foreground">
          {submittedInstruction ? "Aucune proposition pour cette consigne." : "Aucune proposition de cadrage."}</p>}
        {!stale && result.proposals.length > 0 && <ul aria-label="Propositions de cadrage" className="grid gap-2">
          {result.proposals.map((proposal) => {
            const applied = accepted.includes(proposal.id);
            const exclusion = proposal.field === "scope.exclusions";
            const next = applyTakeoffPreparationProposal(draft, proposal);
            const label = display(proposal);
            return <li key={proposal.id} className="grid gap-2 rounded-control border border-border bg-surface px-4 py-2 text-sm">
              <p className="wrap-anywhere"><span className="text-muted-foreground">{FIELD_LABELS[proposal.field]} · </span><span className="font-medium">{label}</span></p>
              {applied ? <p className="text-xs text-success">Ajouté</p> : <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" className={TOUCH} aria-label={`Ajouter « ${label} »`} disabled={disabled || next === draft} onClick={() => adopt(proposal.id, next)}>Ajouter</Button>
                {exclusion && proposal.values.length === 1 && <Button type="button" size="sm" variant="ghost" className={TOUCH} aria-label={`Corriger « ${label} »`}
                  disabled={disabled} onClick={() => setEditingExclusion({ text: proposal.values[0], proposalId: proposal.id })}>Corriger</Button>}
              </div>}
              <details className="text-xs text-muted-foreground"><summary className={`cursor-pointer ${TOUCH_SUMMARY}`}>Origine et explication</summary>
                <p className="mt-1">{proposal.origin === "instruction" ? "Votre consigne pour le métré" : sources(proposal.source_document_ids)}</p>
                <p className="mt-1">{proposal.explanation}</p>
                {proposal.source_document_ids.map((sourceId) => <TakeoffPreparationSourcePreview key={sourceId} projectId={projectId} documentId={sourceId} name={draft.sources.find((source) => source.document_id === sourceId)?.document_name ?? "la pièce"} />)}
              </details>
            </li>;
          })}
        </ul>}
        {!stale && result.questions.length > 0 && <ul aria-label="Points à préciser proposés" className="grid gap-2">
          {orderTakeoffPreparationQuestions(result.questions, result.decisions.ordered_question_ids).map((question) => <li key={question.id} className="grid gap-2 rounded-control border border-border bg-surface px-4 py-2 text-sm">
            <p className="wrap-anywhere font-medium">{question.question}</p>
            <button type="button" className={buttonVariants({ variant: "outline", size: "sm", className: `${TOUCH} justify-self-start` })} disabled={disabled || accepted.includes(question.id)}
              onClick={() => { adopt(question.id, createTakeoffPreparationQuestion(draft, question)); onGoTo("questions"); }}>Ajouter ce point à préciser</button>
            <details className="text-xs text-muted-foreground"><summary className={`cursor-pointer ${TOUCH_SUMMARY}`}>Pourquoi cette question ?</summary>
              <p className="mt-1">{question.explanation}</p><p className="mt-1">Sources : {sources(question.source_document_ids)}</p></details>
          </li>)}
        </ul>}
        {!stale && (result.decisions.status === "available" || result.decisions.status === "partial") && result.decisions.document_classifications.length > 0 && <details open={!submittedInstruction} className="grid gap-2 rounded-control border border-border bg-surface px-4 py-2 text-sm">
          <summary className={`cursor-pointer font-medium ${TOUCH_SUMMARY}`}>Classement proposé des pièces</summary>
          <p className="text-xs text-muted-foreground">Decisions : {result.decisions.message}</p>
          <ul aria-label="Propositions de classement des pièces" className="mt-2 grid gap-2">
            {result.decisions.document_classifications.map((classification) => <li key={classification.document_id} className="grid">
              <span className="min-w-0 wrap-anywhere">{sources([classification.document_id])}</span>
              <span className="text-xs text-muted-foreground">{classification.status === "proposed" && classification.document_kind ? `${AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS[classification.document_kind]} · À confirmer` : "À classer"}</span>
            </li>)}
          </ul>
        </details>}
        {result.decisions.next_action && !stale && <button type="button" className={`justify-self-start text-left text-sm text-primary underline ${TOUCH_TEXT}`} onClick={() => onGoTo(result.decisions.next_action!)}>Voir la prochaine étape proposée</button>}
      </>}
    </div>
    {withheld && <p className="text-xs text-muted-foreground">Certaines exclusions ne sont pas transmises au lecteur de plans.</p>}
  </section>;
}
