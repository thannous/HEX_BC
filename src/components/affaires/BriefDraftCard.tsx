"use client";

import { BRIEF_POINT_MAX_LENGTH } from "@/lib/affaires/brief-limits";
import { BriefDecisions, ReadBriefInstruction } from "./BriefDecisions";
import { plural } from "@/lib/text/plural";
import { decisionsPending } from "@/lib/affaires/brief-decisions";
import { briefLotLabels } from "@/lib/affaires/brief-lots";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { accepted } from "@/lib/http/action-refusal";
import { useCallback, useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/layout/empty-state";
import { Button } from "@/components/ui/button";
import { BriefReviewPanel, type EditableSection } from "@/components/affaires/BriefReviewPanel";
import { useToast } from "@/components/feedback/toast-provider";
import type {
  AffaireIntakeBriefDraft,
  AffaireIntakeBriefSource,
} from "@/lib/affaires/intake";
import {
  BRIEF_REVIEW_SECTIONS, BRIEF_REVIEW_FIELDS,
  normalizeAffaireIntakeTextList,
} from "@/lib/affaires/intake";
import {
  updateAffaireBrief,
  confirmAffaireBrief,
  resolveAffaireBriefPlanGap,
} from "@/app/dashboard/affaires/_actions/intake";
import {
  COCKPIT_OPEN_SURFACE_EVENT,
  type CockpitOpenSurfaceEventDetail,
} from "@/lib/cockpit/events";
import { ArrowRightIcon, FileIcon, InfoIcon } from "lucide-react";

import "./BriefDraftCard.css";

import type { useBriefSectionReview } from "./useBriefSectionReview";
import { ScopeInstructionEditor } from "./ScopeInstructionEditor";
import { sameInstruction, type ScopeInstruction } from "@/lib/affaires/scope-instruction";
import { BriefSectionEditor } from "./BriefSectionEditor";
import type { DossierDocument } from "@/lib/affaires/document-triage";

import type { BriefRegisterPoint } from "@/lib/affaires/register";
import { userErrorMessage } from "@/lib/http/user-error-message";

type BriefDraftCardProps = {
  briefPoints?: BriefRegisterPoint[];
  projectLot?: string | null;
  documents?: readonly DossierDocument[];
  review: ReturnType<typeof useBriefSectionReview>;
  projectId: string;
  briefDraft: AffaireIntakeBriefDraft | null;
  briefOutdated?: boolean;
  isReadOnly?: boolean;
  hideConfirmAction?: boolean;
  hasPlans?: boolean;
  onPrepareTakeoff?: () => void;
  onOpenDocuments?: () => void;
  onBackToDossier?: () => void;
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

function BriefStatusBadge({ status }: { status: "a_confirmer" | "confirme" | "outdated" }) {
  if (status === "outdated") return <Badge variant="warning">À actualiser</Badge>;
  if (status === "confirme") {
    return <Badge variant="success">Confirmé</Badge>;
  }
  return <Badge variant="warning">À confirmer</Badge>;
}

export function BriefDraftCard({
  projectLot,
  briefPoints,
  documents,
  review,
  projectId,
  briefDraft,
  briefOutdated = false,
  isReadOnly,
  hideConfirmAction = false,
  hasPlans = false,
  onPrepareTakeoff,
  onOpenDocuments,
  onBackToDossier,
}: Readonly<BriefDraftCardProps>) {
  const router = useRouter();
  const toast = useToast();
  const [editor, setEditor] = useState<{
    section: EditableSection; projectId: string; initial: string[]; revision?: string;
  } | null>(null);
  const activeEditor = editor?.projectId === projectId && !isReadOnly ? editor : null;
  const [revising, setRevising] = useState<string | null>(null);
  const [savedRevisions, setSavedRevisions] = useState(0);
  // Only another review, instruction or status starts the selection again. The plan sync that follows a save also moves
  // updatedAt: the open row and the choices not yet applied must outlive it.
  const reviewKey = JSON.stringify([projectId, briefDraft?.status, briefDraft?.decisionReview, briefDraft?.scopeInstruction, savedRevisions]);
  const isEditing = Boolean(activeEditor) || (revising === reviewKey && !briefOutdated);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const reviewCountId = useId();
  const { reviewedSections, setReviewed } = review;
  const assumptions = Boolean(briefDraft?.assumptions.length);
  const issues = Boolean(briefDraft?.vigilancePoints.length || briefDraft?.missingElements.length);
  const simple = !assumptions && !issues;
  const outstanding = [
    !reviewedSections.includes("scope") && "Périmètre",
    assumptions && !reviewedSections.includes("assumptions") && "Hypothèses",
    issues && (!reviewedSections.includes("vigilance_points") || !reviewedSections.includes("missing_elements")) && "Points à vérifier",
  ].filter(Boolean);
  const proposedLot = !isReadOnly && !briefOutdated ? review.proposedLot : undefined;
  const canFinish = !decisionsPending(briefDraft) && !proposedLot && (simple || !outstanding.length);
  const confirmBrief = useCallback((choice: "alone" | "prepare", explicit = false) => {
    // Only the user's explicit final action covers empty sections. Cockpit shortcuts
    // may reuse a complete review but must never grant an approval.
    if (briefOutdated || !canFinish || isReadOnly || isEditing || isPending || briefDraft?.status !== "a_confirmer") return;
    if (!explicit && reviewedSections.length !== BRIEF_REVIEW_SECTIONS.length) return;
    if (!briefDraft.updatedAt || !setReviewed(BRIEF_REVIEW_SECTIONS, true)) {
      setError("Actualisez le dossier avant de valider le brief.");
      return;
    }
    setError(null);
    if (choice === "prepare") {
      onPrepareTakeoff?.();
      return;
    }
    const revision = briefDraft.updatedAt;
    startTransition(async () => {
      try {
        const result = await confirmAffaireBrief({ projectId, reviewedSections: [...BRIEF_REVIEW_SECTIONS], expectedUpdatedAt: revision, plans: [], payerNotice: null });
        if (result?.ok === false) {
          setError(result.message);
          return;
        }
        wakeAnalysisProgress();
        setAnnouncement("Brief confirmé.");
        toast.success({ title: "Brief confirmé." });
        router.refresh();
      } catch {
        setError("Impossible de confirmer le brief. Actualisez le dossier et réessayez.");
      }
    });
  }, [canFinish, setReviewed, isReadOnly, isEditing, isPending, briefDraft, briefOutdated, onPrepareTakeoff, projectId, reviewedSections, router, toast]);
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

      confirmBrief(onPrepareTakeoff ? "prepare" : "alone");
    };

    document.addEventListener(COCKPIT_OPEN_SURFACE_EVENT, handleOpenSurface);
    return () =>
      document.removeEventListener(COCKPIT_OPEN_SURFACE_EVENT, handleOpenSurface);
  }, [briefDraft, isReadOnly, isEditing, confirmBrief, projectId, onPrepareTakeoff]);

  function startEdit(section: EditableSection) {
    if (!briefDraft || isReadOnly || isPending || isEditing) return;
    if (section === "project_object" && !briefDraft.updatedAt) {
      setError("Actualisez le dossier avant de modifier l'objet de l'étude.");
      return;
    }
    setError(null);
    const initial = section === "instruction" ? [] : section === "summary" ? [briefDraft.summary]
      : section === "project_object" ? [briefDraft.projectObject]
      : section === "lots" ? briefLotLabels(briefDraft.lots) : briefDraft[BRIEF_REVIEW_FIELDS[section]];
    setEditor({ section, initial, projectId, revision: briefDraft.updatedAt });
  }

  function closeEditor(section: EditableSection) {
    setEditor(null);
    requestAnimationFrame(() => sectionRef.current?.querySelector<HTMLButtonElement>(`[data-edit-section="${section}"]`)?.focus());
  }

  function saveSection(items: string[], instruction?: ScopeInstruction, teamNote?: string) {
    if (!activeEditor || isPending) return;
    const { section, initial, revision: expectedUpdatedAt } = activeEditor;
    const values = section === "summary" || section === "project_object" ? [items[0].trim()]
      : section === "lots" ? briefLotLabels(items)
      : normalizeAffaireIntakeTextList(items, { maxItems: 12, maxLength: BRIEF_POINT_MAX_LENGTH });
    if (section === "instruction" ? !teamNote && sameInstruction(instruction, briefDraft?.scopeInstruction)
      : !(section === "lots" && proposedLot) && JSON.stringify(values) === JSON.stringify(initial)) {
      closeEditor(section);
      return;
    }
    const changes = teamNote && briefDraft ? {
      vigilancePoints: [...briefDraft.vigilancePoints, teamNote],
      ...(instruction && { scopeInstruction: instruction }),
    }
      : section === "instruction" ? { scopeInstruction: instruction ?? null }
      : section === "project_object" ? { projectObject: values[0] }
      : section === "lots" ? { lots: values }
      : section === "summary" ? { summary: values[0] } : { [BRIEF_REVIEW_FIELDS[section]]: values };
    saveChanges(section, { projectId, expectedUpdatedAt, ...changes });
  }

  function saveChanges(section: EditableSection, changes: Parameters<typeof updateAffaireBrief>[0]) {
    startTransition(async () => {
      try {
        accepted(await updateAffaireBrief(changes));
        // Applying the same selection again leaves the review as it was: the revision still has to end.
        if (changes.decisionSelection && briefDraft?.decisionReview?.accepted) setSavedRevisions(count => count + 1);
        closeEditor(section);
        setError(null);
        setAnnouncement("Modification enregistrée.");
        router.refresh();
      } catch (err) {
        setError(userErrorMessage(err, "Impossible d'enregistrer la modification."));
      }
    });
  }

  const handleResolvePlanGap = useCallback((entryIndex: number) => {
    if (!briefDraft?.updatedAt) return;
    startTransition(async () => {
      try {
        accepted(await resolveAffaireBriefPlanGap({ projectId, entryIndex, expectedUpdatedAt: briefDraft.updatedAt! }));
        toast.success({ title: "Plans marqués comme reçus. Vérifiez le brief avant confirmation." });
        router.refresh();
      } catch (err) {
        toast.error({ title: "Impossible de mettre à jour le brief", description: userErrorMessage(err, "Actualisez le dossier et réessayez.") });
      }
    });
  }, [briefDraft, projectId, router, toast]);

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
  const isConfirmedBrief = !briefOutdated && briefDraft?.status === "confirme";
  const requiresConfirmation = !briefOutdated && briefDraft?.status === "a_confirmer";
  const decisions = !briefOutdated ? briefDraft?.decisionReview : undefined;
  const analysis = decisions?.method === "ai" && !decisions.accepted
    ? plural(decisions.items.length, "décision analysée par l'IA", "décisions analysées par l'IA") : null;
  return (
    <section ref={sectionRef} className="brief-review" aria-label="Brief affaire">
      <header className="brief-review-header">
        <div className="brief-review-heading">
          <h2>Revoir le brief</h2>
          {briefDraft && <BriefStatusBadge status={briefOutdated ? "outdated" : briefDraft.status} />}
          {analysis ? (
            <p className="basis-full text-sm text-muted-foreground">
              {analysis}{generationDate && <> - <span className="whitespace-nowrap">{generationDate}</span></>}
            </p>
          ) : generationDate && <p className="brief-generation-date">Généré le {generationDate}</p>}
        </div>
        {decisions && briefDraft?.scopeInstruction?.text && <ReadBriefInstruction text={briefDraft.scopeInstruction.text} />}
      </header>

      {briefOutdated && (briefDraft?.decisionReview || briefPoints?.some(point => point.forBrief)) && (
        <p className="brief-section-explanation">Vos décisions du registre seront relues à la prochaine synthèse.</p>
      )}
      {briefDraft && decisions && (
        <BriefDecisions key={reviewKey} review={decisions}
          onEditingChange={active => setRevising(active ? reviewKey : null)}
          remaining={briefPoints?.filter(point => !point.covered && (point.status === "open" || point.status === "clarify_with_client"))}
          current={briefDraft.scopeInstruction} projectId={projectId} pending={isPending || Boolean(activeEditor)}
          readOnly={isReadOnly || Boolean(proposedLot) || isConfirmedBrief}
          onSave={(decisionSelection, instruction) => saveChanges("instruction", {
            projectId, expectedUpdatedAt: briefDraft.updatedAt, decisionSelection,
            ...(instruction && { scopeInstruction: instruction }),
          })} />
      )}
      {briefDraft && isConfirmedBrief && !isEditing && (
        <div className="brief-reference-status">
          <strong>Brief de référence</strong>
          {confirmationDate ? <span>depuis le {confirmationDate}</span> : null}
          <span>Une modification nécessitera une nouvelle confirmation.</span>
        </div>
      )}
      {!briefDraft && (
        <div className="mt-4">
          <EmptyState
            variant="plain"
            icon={<FileIcon aria-hidden="true" />}
            title="Aucun brief généré"
          />
        </div>
      )}

      {briefDraft && (
        <BriefReviewPanel briefPoints={briefPoints} projectId={projectId} briefOutdated={briefOutdated} briefDraft={briefDraft} sourceLookup={sourceLookup}
          documents={documents} onOpenDocuments={onOpenDocuments}
          lotProposal={proposedLot ? {
            name: proposedLot,
            apply: () => saveChanges("lots", { projectId, expectedUpdatedAt: briefDraft.updatedAt, lots: [proposedLot] }),
          } : undefined}
          reviewedSections={reviewedSections} onToggleReview={!isReadOnly && requiresConfirmation && !simple ? (keys, approved) => {
            const ok = setReviewed(keys, approved);
            setError(ok ? null : "Actualisez le dossier avant de valider le brief.");
            return ok;
          } : undefined}
          reviewPending={isPending || isEditing} hasPlans={hasPlans} canPrepare={Boolean(onPrepareTakeoff && !isReadOnly && !briefOutdated)}
          onEdit={!isReadOnly ? startEdit : undefined} editingSection={activeEditor?.section}
          editor={activeEditor?.section === "instruction"
            ? <ScopeInstructionEditor draft={briefDraft} briefOutdated={briefOutdated} pending={isPending} error={error}
              onSave={(instruction, note) => saveSection([], instruction, note)}
              onSaveNote={note => saveSection([], undefined, note)}
              onCancel={() => { setError(null); closeEditor("instruction"); }} />
            : activeEditor && <BriefSectionEditor key={activeEditor.section} section={activeEditor.section}
            projectLot={projectLot}
            initial={activeEditor.initial} pending={isPending} onSave={saveSection}
            onCancel={() => { setError(null); closeEditor(activeEditor.section); }} error={error} />}
          onResolvePlanGap={!isReadOnly && !isPending && !isEditing && briefDraft.updatedAt ? handleResolvePlanGap : undefined} />
      )}

      {briefDraft ? <footer className="brief-review-footer">
        {isConfirmedBrief ? null : <p className="brief-confirmation-note"><InfoIcon size={19} aria-hidden="true" /><span>
          {briefOutdated ? "Le dossier a changé depuis ce brief."
            : "Le brief confirmé sert de référence au chiffrage."}
        </span></p>}
        <div className="brief-review-actions">
          {onBackToDossier ? <button type="button" className="brief-text-action" onClick={onBackToDossier}>Retour au dossier</button> : null}
          {requiresConfirmation && !isReadOnly && !hideConfirmAction ? <div className="brief-confirm-action">
            <span id={reviewCountId} role="status" className="brief-review-count">
              {proposedLot ? "Appliquez ou modifiez le lot en tête du brief." : revising === reviewKey ? "Appliquez ou annulez la sélection en cours." : decisionsPending(briefDraft) ? "Relisez les décisions du registre en tête du brief." : simple ? "Vous validez le périmètre en continuant." : outstanding.length
                ? <>À relire - {outstanding.join(" - ")}</> : "Brief relu"}
            </span>
            {onPrepareTakeoff && (
              <Button onClick={() => confirmBrief("prepare", true)}
                disabled={!canFinish || isEditing || isPending} aria-describedby={reviewCountId}>
                Préparer le métré<ArrowRightIcon size={17} aria-hidden="true" />
              </Button>
            )}
            <Button variant={onPrepareTakeoff ? "outline" : "primary"} onClick={() => confirmBrief("alone", true)} disabled={!canFinish || isEditing}
              aria-describedby={reviewCountId} loading={isPending}>
              {onPrepareTakeoff ? "Confirmer sans métré" : "Confirmer le brief"}
            </Button>
          </div> : null}
        </div>
      </footer> : null}

      {error && !activeEditor && (
        <p className="mt-2 text-xs font-medium text-danger" role="alert">{error}</p>
      )}

      {/* Accessibility: live region for announcements */}
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>
    </section>
  );
}
