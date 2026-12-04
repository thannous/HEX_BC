"use client";

import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/layout/empty-state";
import { Button } from "@/components/ui/button";
import { AffaireConfirmDialog } from "@/components/affaires/AffaireConfirmDialog";
import { BriefReviewPanel } from "@/components/affaires/BriefReviewPanel";
import { useToast } from "@/components/feedback/toast-provider";
import type {
  AffaireIntakeBriefDraft,
  AffaireIntakeBriefSource,
} from "@/lib/affaires/intake";
import {
  BRIEF_REVIEW_SECTIONS, BRIEF_REVIEW_FIELDS, type BriefReviewSection,
  normalizeAffaireIntakeTextList,
} from "@/lib/affaires/intake";
import {
  updateAffaireBrief,
  confirmAffaireBrief,
  readAffaireBriefChoices,
  previewAffaireBriefTakeoff,
  resolveAffaireBriefPlanGap,
} from "@/app/dashboard/affaires/_actions/intake";
import {
  COCKPIT_OPEN_SURFACE_EVENT,
  type CockpitOpenSurfaceEventDetail,
} from "@/lib/cockpit/events";
import { ArrowRightIcon, FileIcon, InfoIcon } from "lucide-react";

import { BriefTakeoffObjectiveFields } from "@/components/affaires/BriefTakeoffObjectiveFields";
import type { BriefTakeoffChoice } from "@/lib/takeoff/brief-takeoff-framing";
import type { BriefPlanOption, BriefPlanSelection } from "@/lib/takeoff/brief-plan-choice";
import type { TakeoffPaymentChoice } from "@/lib/takeoff/payment-choice";
import { TakeoffPaymentFields } from "@/components/takeoff/TakeoffPaymentFields";
import { useTakeoffPaymentSettings } from "@/components/takeoff/useTakeoffPaymentSettings";
import "./BriefDraftCard.css";

import { useBriefSectionReview } from "./useBriefSectionReview";
import { BriefSectionEditor } from "./BriefSectionEditor";

type BriefDraftCardProps = {
  viewerProfileId?: string | null;
  projectId: string;
  briefDraft: AffaireIntakeBriefDraft | null;
  isReadOnly?: boolean;
  hideConfirmAction?: boolean;
  hasPlans?: boolean;
  onOpenDocuments?: () => void;
  onBackToDossier?: () => void;
};

type BriefChoices = Extract<Awaited<ReturnType<typeof readAffaireBriefChoices>>, { plans: unknown }>;
type BriefFramingPreview = Awaited<ReturnType<typeof previewAffaireBriefTakeoff>>;
type BriefChoicesRead =
  | { state: "pending" | "failed" }
  | ({ state: "ready" } & BriefChoices);

const PLAN_READING_LABELS: Record<BriefPlanOption["state"], string> = {
  analysed: "Déjà analysé",
  in_progress: "Analyse en cours",
  not_analysed: "Non analysé",
  unverified: "Lecture à vérifier. L’empreinte de cette copie est inconnue. Son contenu sera comparé aux lectures précédentes avant tout lancement.",
};

function buildSourceLookup(sources: AffaireIntakeBriefSource[]) {
  const map = new Map<string, AffaireIntakeBriefSource[]>();
  for (const src of sources) {
    const key = `${src.blockKey}:${src.entryIndex}`;
    const existing = map.get(key);
    if (existing) {
      existing.push(src);
    } else {
      map.set(key, [src]);
    }
  }
  return map;
}

function BriefStatusBadge({ status }: { status: "a_confirmer" | "confirme" }) {
  if (status === "confirme") {
    return <Badge variant="success">Confirmé</Badge>;
  }
  return <Badge variant="warning">À confirmer</Badge>;
}

export function BriefDraftCard({
  viewerProfileId,
  projectId,
  briefDraft,
  isReadOnly,
  hideConfirmAction = false,
  hasPlans = false,
  onOpenDocuments,
  onBackToDossier,
}: Readonly<BriefDraftCardProps>) {
  const router = useRouter();
  const toast = useToast();
  type EditableSection = BriefReviewSection | "summary";
  const [editor, setEditor] = useState<{
    section: EditableSection; projectId: string; initial: string[]; revision?: string;
  } | null>(null);
  const activeEditor = editor?.projectId === projectId && !isReadOnly ? editor : null;
  const isEditing = Boolean(activeEditor);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const revision = briefDraft?.updatedAt;
  const reviewCountId = useId();
  const reviewKey = JSON.stringify([viewerProfileId, projectId, revision]);
  const { reviewedSections, toggleReview } = useBriefSectionReview(viewerProfileId, projectId, briefDraft);
  const allReviewed = reviewedSections.length === BRIEF_REVIEW_SECTIONS.length;
  const [dialogRevision, setDialogRevision] = useState<string | null>(null);
  const showConfirmDialog = dialogRevision === reviewKey && allReviewed && briefDraft?.status === "a_confirmer";
  const [checked, setChecked] = useState<string[]>([]);
  const [choices, setChoices] = useState<BriefChoicesRead>({ state: "pending" });
  const [editedObjectives, setEditedObjectives] = useState<BriefTakeoffChoice | null>();
  const [objectivesApproved, setObjectivesApproved] = useState(false);
  const [preview, setPreview] = useState<{ plans: BriefPlanSelection; choice: BriefTakeoffChoice; result: BriefFramingPreview }>();
  const selectedPlans = useMemo(() => choices.state === "ready"
    ? choices.plans.filter(({ id }) => checked.includes(id)).map(({ id, version }) => ({ id, version })) : [], [choices, checked]);
  const savedObjectives = choices.state === "ready" ? choices.savedObjectives : null;
  const proposedObjectives = useMemo((): BriefTakeoffChoice | null => savedObjectives && selectedPlans.length
    && selectedPlans.every(({ id }) => savedObjectives.planIds.includes(id))
    ? { objective: savedObjectives.objective, unit: savedObjectives.unit ?? undefined } : null, [savedObjectives, selectedPlans]);
  const objectiveChoice = editedObjectives === undefined ? proposedObjectives : editedObjectives;
  const framingPreview = preview && preview.plans === selectedPlans && preview.choice === objectiveChoice ? preview.result : null;
  useEffect(() => {
    if (!showConfirmDialog || !selectedPlans.length || !objectiveChoice) return;
    let active = true;
    const timer = setTimeout(() => {
      void previewAffaireBriefTakeoff({ projectId, plans: selectedPlans, choice: objectiveChoice }).then(
        (result) => { if (active) setPreview({ plans: selectedPlans, choice: objectiveChoice, result }); },
        () => { if (active) setPreview({ plans: selectedPlans, choice: objectiveChoice,
          result: { ready: false, messages: ["Impossible de vérifier les objectifs. Modifiez le cadrage ou confirmez sans analyser."] } }); },
      );
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [objectiveChoice, projectId, selectedPlans, showConfirmDialog]);
  const [paymentStale, setPaymentStale] = useState(false);
  const [shown, setShown] = useState<{ choice: TakeoffPaymentChoice; notice: BriefChoices["notice"]; error?: string }>();
  const showPayment = showConfirmDialog && choices.state === "ready" && Boolean(choices.notice);
  const payment = useTakeoffPaymentSettings(projectId, showPayment ? "brief" : null);
  const reloadPayment = payment.reload;
  const paymentChoice = showPayment && checked.length > 0 ? payment.choice : undefined;
  const paymentPreview = paymentChoice && shown?.choice === paymentChoice ? shown : null;
  const paymentCurrent = !paymentChoice || Boolean(paymentPreview?.notice);
  const paymentNotice = paymentChoice ? paymentPreview?.notice : choices.state === "ready" ? choices.notice : null;
  useEffect(() => {
    if (!paymentChoice) return;
    let current = true;
    const fail = (message: string) => { if (current) setShown({ choice: paymentChoice, notice: null, error: message }); };
    void readAffaireBriefChoices({ projectId, paymentChoice }).then((result) => {
      if (!current) return;
      if ("plans" in result && result.notice) setShown({ choice: paymentChoice, notice: result.notice });
      else fail("message" in result ? result.message : "La mention de paiement a changé. Rechargez les réglages avant de confirmer.");
    }, () => fail("Impossible de lire la mention de paiement. Rechargez les réglages avant de confirmer."));
    return () => { current = false; };
  }, [paymentChoice, projectId]);
  // Each opening and each new try reads again; an answer meant for an earlier one is never shown.
  const choicesRead = useRef(0);
  const loadChoices = useCallback((keepSelection = false) => {
    const read = ++choicesRead.current;
    if (!keepSelection) {
      setChecked([]);
      setEditedObjectives(undefined);
    }
    setObjectivesApproved(false);
    setChoices({ state: "pending" });
    readAffaireBriefChoices({ projectId }).then(
      (result) => {
        if (choicesRead.current !== read) return;
        setChoices("plans" in result ? { state: "ready", ...result } : { state: "failed" });
        if (keepSelection && "plans" in result) setChecked((ids) => ids.filter((id) => result.plans.some((plan) => plan.id === id && plan.state !== "analysed" && plan.state !== "in_progress")));
      },
      () => { if (choicesRead.current === read) setChoices({ state: "failed" }); },
    );
  }, [projectId]);
  const openConfirmDialog = useCallback(() => {
    if (!allReviewed || isReadOnly || briefDraft?.status !== "a_confirmer") return;
    setError(null);
    setPaymentStale(false);
    reloadPayment();
    setDialogRevision(reviewKey);
    loadChoices();
  }, [allReviewed, isReadOnly, briefDraft?.status, loadChoices, reloadPayment, reviewKey]);
  const closeConfirmDialog = useCallback(() => {
    choicesRead.current += 1;
    setDialogRevision(null);
  }, []);
  const sectionRef = useRef<HTMLElement>(null);
  const sourceLookup = briefDraft ? buildSourceLookup(briefDraft.sources) : new Map<string, AffaireIntakeBriefSource[]>();

  useEffect(() => {
    const handleOpenSurface = (event: Event) => {
      const detail = (event as CustomEvent<CockpitOpenSurfaceEventDetail>).detail;
      if (
        !detail ||
        detail.projectId !== projectId ||
        detail.surfaceId !== "brief-confirm" ||
        !briefDraft ||
        briefDraft.status !== "a_confirmer" ||
        isReadOnly || isEditing
      ) {
        return;
      }

      openConfirmDialog();
      setError(null);
    };

    document.addEventListener(COCKPIT_OPEN_SURFACE_EVENT, handleOpenSurface);
    return () =>
      document.removeEventListener(COCKPIT_OPEN_SURFACE_EVENT, handleOpenSurface);
  }, [briefDraft, isReadOnly, isEditing, openConfirmDialog, projectId]);

  function startEdit(section: EditableSection) {
    if (!briefDraft || isReadOnly || isPending || activeEditor) return;
    closeConfirmDialog();
    setError(null);
    const initial = section === "summary" ? [briefDraft.summary] : briefDraft[BRIEF_REVIEW_FIELDS[section]];
    setEditor({ section, initial, projectId, revision: briefDraft.updatedAt });
  }

  function closeEditor(section: EditableSection) {
    setEditor(null);
    requestAnimationFrame(() => sectionRef.current?.querySelector<HTMLButtonElement>(`[data-edit-section="${section}"]`)?.focus());
  }

  function saveSection(items: string[]) {
    if (!activeEditor || isPending) return;
    const { section, initial, revision: expectedUpdatedAt } = activeEditor;
    const values = section === "summary" ? [items[0].trim()]
      : normalizeAffaireIntakeTextList(items, { maxItems: 12, maxLength: 280 });
    if (JSON.stringify(values) === JSON.stringify(initial)) {
      closeEditor(section);
      return;
    }
    startTransition(async () => {
      try {
        const changes = section === "summary" ? { summary: values[0] } : { [BRIEF_REVIEW_FIELDS[section]]: values };
        await updateAffaireBrief({ projectId, expectedUpdatedAt, ...changes });
        closeEditor(section);
        setError(null);
        setAnnouncement("Modification enregistrée.");
        router.refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Impossible d’enregistrer la modification.");
      }
    });
  }

  // `payerNoticeDigest`: the notice this dialog showed, read at its opening; none engages nobody.
  const handleConfirm = useCallback((withAnalysis: boolean) => {
    if (!showConfirmDialog || isReadOnly) return;
    const plans = withAnalysis ? selectedPlans : [];
    if (withAnalysis && (!plans.length || !objectiveChoice || !framingPreview?.ready || !objectivesApproved || !paymentCurrent
      || (showPayment && (!payment.ready || paymentStale)))) return;
    const framing = withAnalysis && objectiveChoice && framingPreview?.ready
      ? { choice: objectiveChoice, preparationRevision: framingPreview.preparationRevision } : undefined;
    const payerNoticeDigest = plans.length ? paymentNotice?.digest ?? null : null;
    setError(null);
    if (!briefDraft?.updatedAt) {
      toast.error({ title: "Impossible de confirmer le brief", description: "Actualisez le dossier et réessayez." });
      return;
    }
    startTransition(async () => {
      try {
        const result = await confirmAffaireBrief({ projectId, reviewedSections, expectedUpdatedAt: briefDraft.updatedAt!, plans, payerNotice: payerNoticeDigest, ...(framing && { framing }),
          ...(payerNoticeDigest && paymentChoice && { paymentChoice }) });
        // What the confirmation did with the affaire's takeoff: why it waits, and the gesture it now offers this member.
        if (result?.ok === false) {
          setError(result.message);
          if ("reloadSettings" in result && result.reloadSettings) setPaymentStale(true);
          else if (!("code" in result) || result.code !== "TAKEOFF_BRIEF_IDENTICAL_COPIES") loadChoices();
          toast.error({ title: "Confirmation en attente", description: result.message });
          return;
        }
        closeConfirmDialog();
        wakeAnalysisProgress();
        const takeoff = result?.takeoff;
        const takeoffNotice = takeoff?.message
          ? [takeoff.message, takeoff.actionLabel ? `Action possible dans les options du métré : « ${takeoff.actionLabel} ».` : null]
            .filter(Boolean).join(" ")
          : null;
        setAnnouncement(takeoffNotice ? `Brief confirmé. ${takeoffNotice}` : "Brief confirmé.");
        toast.success({ title: "Brief confirmé.", ...(takeoffNotice ? { description: takeoffNotice } : {}) });
        router.refresh();
      } catch (err) {
        toast.error({
          title: "Erreur",
          description: err instanceof Error ? err.message : "Impossible de confirmer le brief.",
        });
      }
    });
  }, [briefDraft, projectId, router, toast, selectedPlans, objectiveChoice, objectivesApproved, framingPreview, closeConfirmDialog, loadChoices,
    paymentChoice, paymentCurrent, paymentNotice, payment.ready, paymentStale, showPayment, showConfirmDialog, isReadOnly, reviewedSections]);

  const handleResolvePlanGap = useCallback((entryIndex: number) => {
    if (!briefDraft?.updatedAt) return;
    startTransition(async () => {
      try {
        await resolveAffaireBriefPlanGap({ projectId, entryIndex, expectedUpdatedAt: briefDraft.updatedAt! });
        toast.success({ title: "Plans marqués comme reçus. Vérifiez le brief avant confirmation." });
        router.refresh();
      } catch (err) {
        toast.error({ title: "Impossible de mettre à jour le brief", description: err instanceof Error ? err.message : "Actualisez le dossier et réessayez." });
      }
    });
  }, [briefDraft, projectId, router, toast]);

  const unresolvedMissingCount = briefDraft?.missingElements.filter((item, index) =>
    !(hasPlans && item === "Plans manquants" && briefDraft.resolvedPlanGapIndexes?.includes(index))
  ).length ?? 0;

  const generationDate = briefDraft?.lastGeneratedAt
    ? new Date(briefDraft.lastGeneratedAt).toLocaleDateString("fr-FR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;
  const confirmationDate = briefDraft?.confirmedAt
    ? new Date(briefDraft.confirmedAt).toLocaleDateString("fr-FR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      })
    : null;
  const isConfirmedBrief = briefDraft?.status === "confirme";
  const requiresConfirmation = briefDraft?.status === "a_confirmer";
  return (
    <section ref={sectionRef} className="brief-review" aria-label="Brief affaire">
      <header className="brief-review-header">
        <div className="brief-review-heading">
          <h2>Revoir le brief</h2>
          {briefDraft && <BriefStatusBadge status={briefDraft.status} />}
          {generationDate && (
            <p className="brief-generation-date">Généré le {generationDate}</p>
          )}
        </div>
      </header>

      {briefDraft && isConfirmedBrief && !isEditing && !showConfirmDialog && (
        <div className="brief-reference-status">
          <strong>Brief de référence</strong>
          {confirmationDate ? <span>Confirmé le {confirmationDate}</span> : null}
          <span>Une modification nécessitera une nouvelle confirmation.</span>
        </div>
      )}
      {!briefDraft && (
        <div className="mt-4">
          <EmptyState
            variant="plain"
            icon={<FileIcon aria-hidden="true" />}
            title="Aucun brief généré"
            description="Validez les pièces du dossier, puis préparez le brief."
          />
        </div>
      )}

      {briefDraft && (
        <BriefReviewPanel projectId={projectId} briefDraft={briefDraft} sourceLookup={sourceLookup}
          reviewedSections={reviewedSections} onToggleReview={!isReadOnly && requiresConfirmation ? toggleReview : undefined}
          reviewPending={isPending || isEditing} hasPlans={hasPlans} onOpenDocuments={onOpenDocuments}
          onEdit={!isReadOnly ? startEdit : undefined} editingSection={activeEditor?.section}
          editor={activeEditor && <BriefSectionEditor key={activeEditor.section} section={activeEditor.section}
            initial={activeEditor.initial} pending={isPending} onSave={saveSection}
            onCancel={() => { setError(null); closeEditor(activeEditor.section); }} error={error} />}
          onResolvePlanGap={!isReadOnly && !isPending && !isEditing && briefDraft.updatedAt ? handleResolvePlanGap : undefined} />
      )}

      {briefDraft ? <footer className="brief-review-footer">
        <p className="brief-confirmation-note"><InfoIcon size={19} aria-hidden="true" /><span>Le brief confirmé sert de référence au chiffrage. Les réserves restent à traiter.</span></p>
        <div className="brief-review-actions">
          {onBackToDossier ? <button type="button" className="brief-text-action" onClick={onBackToDossier}>Retour au dossier</button> : null}
          {requiresConfirmation && !isReadOnly && !hideConfirmAction ? <div className="brief-confirm-action">
            <span id={reviewCountId} role="status" className="brief-review-count"><span>Rubriques validées</span> <strong>{reviewedSections.length} sur {BRIEF_REVIEW_SECTIONS.length}</strong></span>
            <Button onClick={openConfirmDialog} disabled={!allReviewed || isEditing} aria-describedby={reviewCountId} loading={isPending}>Confirmer le brief<ArrowRightIcon size={17} aria-hidden="true" /></Button>
          </div> : null}
        </div>
      </footer> : null}

      <AffaireConfirmDialog open={showConfirmDialog && Boolean(briefDraft) && !isReadOnly && !isEditing}
        title="Confirmer ce brief ?"
        message="Il deviendra la référence de travail pour la suite du chiffrage."
        confirmLabel={`Confirmer et analyser ${checked.length} plan${checked.length > 1 ? "s" : ""}`}
        confirmDisabled={isPending || !checked.length || !objectivesApproved || !framingPreview?.ready || !paymentCurrent
          || (showPayment && (!payment.ready || paymentStale))}
        cancelDisabled={isPending} errorMessage={error}
        secondaryAction={<Button size="lg" variant="outline" disabled={isPending} onClick={() => handleConfirm(false)}>Confirmer sans analyser</Button>}
        onConfirm={() => handleConfirm(true)} onCancel={closeConfirmDialog}>
        <div className="space-y-4 text-sm text-foreground-secondary">
          <ul className="divide-y divide-border rounded-control border border-border">
            {[
              ["Hypothèses ouvertes", briefDraft?.assumptions.length ?? 0],
              ["Éléments manquants", unresolvedMissingCount],
              ["Points de vigilance", briefDraft?.vigilancePoints.length ?? 0],
            ].map(([label, count]) => (
              <li key={label} className="flex items-center justify-between gap-4 px-4 py-2">
                <span>{label}</span><strong className="tabular-nums text-foreground">{count}</strong>
              </li>
            ))}
          </ul>
          <p>Confirmer ne transforme pas une inférence en preuve et ne résout pas les manques.</p>
        </div>
        {choices.state === "ready" && (
          <fieldset disabled={isPending} className="space-y-2">
            <legend className="text-sm font-medium">Plans à analyser</legend>
            {choices.plans.length === 0 && <p className="text-sm">Aucun plan disponible pour une analyse.</p>}
            {choices.plans.map((plan) => (
              <label key={plan.id} className="flex items-start gap-4 rounded-control border px-4 py-2 text-sm">
                <input className="mt-1" type="checkbox" checked={checked.includes(plan.id)}
                  disabled={plan.state === "analysed" || plan.state === "in_progress" || (checked.length >= 20 && !checked.includes(plan.id))}
                  onChange={(event) => {
                    setChecked(event.target.checked ? [...checked, plan.id] : checked.filter((id) => id !== plan.id));
                    setObjectivesApproved(false);
                  }} />
                <span className="min-w-0 break-words">{plan.name}<small className="block text-foreground-secondary">{PLAN_READING_LABELS[plan.state]}</small></span>
              </label>
            ))}
            {checked.length > 1 && <p className="text-sm">Si deux plans ont le même contenu, choisissez une seule copie.</p>}
            {checked.length > 0 && (paymentChoice
              ? paymentPreview?.error ? <p role="alert" className="text-sm">{paymentPreview.error}</p>
                : paymentNotice ? <p className="text-sm">{paymentNotice.message}</p> : <p role="status" className="text-sm">Lecture de la mention de paiement…</p>
              : <p className="text-sm">{paymentNotice?.message ?? "Une personne habilitée pourra lancer les plans cochés avec son forfait."}</p>)}
          </fieldset>
        )}
        {selectedPlans.length > 0 && <fieldset disabled={isPending}>
          <BriefTakeoffObjectiveFields choice={objectiveChoice} onChange={(value) => {
            setEditedObjectives(value);
            setObjectivesApproved(false);
          }} approval={objectivesApproved} onApproval={setObjectivesApproved} status={framingPreview} />
        </fieldset>}
        {showPayment && <TakeoffPaymentFields settings={payment} disabled={isPending} stale={paymentStale || Boolean(paymentPreview?.error)} onReload={() => {
          setError(null);
          setPaymentStale(false);
          payment.reload({ live: true });
          loadChoices(true);
        }} />}
        {choices.state === "pending" && <p role="status">Lecture des plans du dossier…</p>}
        {choices.state === "failed" && <Alert variant="warning" role="alert"><AlertDescription>
          <p>Impossible de charger les plans et le forfait. Vous pouvez confirmer sans analyser.</p>
          <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => loadChoices()}>Réessayer</Button>
        </AlertDescription></Alert>}
      </AffaireConfirmDialog>

      {error && !isEditing && (
        <p className="mt-2 text-xs font-medium text-danger" role="alert">{error}</p>
      )}

      {/* Accessibility: live region for announcements */}
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>
    </section>
  );
}
