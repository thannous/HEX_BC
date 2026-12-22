"use client";

import { useId } from "react";

import {
  AFFAIRE_REGISTER_REVALIDATION_CAUSE_LABELS,
  AFFAIRE_REGISTER_REVALIDATION_IMPACTED_STAGE_LABELS,
  AFFAIRE_REGISTER_SCOPE_LABELS,
  AFFAIRE_REGISTER_STATUS_LABELS,
  isAffaireRegisterEntryResolved,
  type AffaireRegisterRevalidationCause,
  type AffaireRegisterRevalidationImpactedStage,
} from "@/lib/affaires/register";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { TaskDialogContent, TaskOutcome, TaskReason, TaskSection } from "@/components/ui/task-dialog";
import { Textarea } from "@/components/ui/textarea";

import type { PendingTransition, RegisterRevalidationFormState } from "./registerTypes";
import { resolveTransitionPrompt } from "./registerViewModel";

type RegisterTransitionDialogProps = {
  pendingTransition: PendingTransition | null;
  transitionComment: string;
  revalidationForm: RegisterRevalidationFormState;
  isMutationPending: boolean;
  isConfirmDisabled: boolean;
  onClose: () => void;
  onConfirm: () => void;
  onChangeComment: (value: string) => void;
  onChangeRevalidationCause: (value: AffaireRegisterRevalidationCause) => void;
  onToggleRevalidationStage: (value: AffaireRegisterRevalidationImpactedStage) => void;
  onChangeRevalidationTriggerFileName: (value: string) => void;
};

const FIELD_LABEL = "flex min-w-0 flex-col gap-1 text-xs font-medium text-foreground-secondary";

/**
 * The decision on a point, as a task: what the point becomes first, with the point itself whole, then the comment that
 * traces it (where the dialog opens) and, for a revalidation, the steps it reopens. One ink button confirms; nothing is
 * written before.
 */
export function RegisterTransitionDialog({
  pendingTransition,
  transitionComment,
  revalidationForm,
  isMutationPending,
  isConfirmDisabled,
  onClose,
  onConfirm,
  onChangeComment,
  onChangeRevalidationCause,
  onToggleRevalidationStage,
  onChangeRevalidationTriggerFileName,
}: Readonly<RegisterTransitionDialogProps>) {
  const prompt = pendingTransition ? resolveTransitionPrompt(pendingTransition) : null;
  const ids = useId();
  const noteId = ids + "-note";
  const closing = pendingTransition?.kind === "status" && pendingTransition.entry.scopeType === "project"
    && isAffaireRegisterEntryResolved(pendingTransition.nextStatus);
  const missingReason = closing && !transitionComment.trim();
  const disabled = isConfirmDisabled || missingReason;

  return (
    <Dialog
      closeOnOutsidePress={false}
      open={pendingTransition !== null}
      onOpenChange={(open) => {
        if (!open && !isMutationPending) {
          onClose();
        }
      }}
    >
      {pendingTransition && prompt ? (
        <TaskDialogContent
          title={prompt.title}
          bodyLabel="Décision sur le point"
          // Deciding on a point means saying why: the caret waits in the comment, so « Lever » then typing just works.
          opensInField
          showCloseButton={!isMutationPending}
          footerNoteId={noteId}
          footerNote={missingReason
            ? <TaskReason kind="blocking">Précisez le motif en quelques mots pour la prochaine synthèse du brief.</TaskReason>
            : isConfirmDisabled
            ? <TaskReason kind="blocking">Cochez au moins une étape à relancer.</TaskReason>
            : "Rien n’est enregistré avant votre confirmation."}
          actions={
            <>
              <Button variant="outline" size="lg" disabled={isMutationPending} onClick={onClose}>
                Annuler
              </Button>
              <Button size="lg" loading={isMutationPending} disabled={disabled}
                aria-describedby={disabled ? noteId : undefined} onClick={onConfirm}>
                {prompt.actionLabel}
              </Button>
            </>
          }
        >
          <TaskOutcome
            label={prompt.impactTitle}
            figure={{ label: "Statut après confirmation", value: prompt.outcome.label, note: prompt.outcome.note }}
            details={[
              // The point decided on, whole: it describes the dialog with its outcome. A sentence reads from its start.
              { term: "Point", value: <span className="block text-start [overflow-wrap:anywhere]">{pendingTransition.entry.text}</span>, mono: false },
              { term: "Statut actuel", value: AFFAIRE_REGISTER_STATUS_LABELS[pendingTransition.entry.status], mono: false },
              ...(pendingTransition.entry.scopeLabel.trim()
                ? [{ term: AFFAIRE_REGISTER_SCOPE_LABELS[pendingTransition.entry.scopeType], value: pendingTransition.entry.scopeLabel, mono: false }]
                : []),
            ]}
          >
            <p className="m-0 text-sm text-muted-foreground">{prompt.description}</p>
            <ul className="m-0 flex list-disc flex-col gap-1 ps-4 text-sm text-foreground-secondary">
              {prompt.impactItems.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </TaskOutcome>

          <TaskSection id={ids + "-comment"} title="Commentaire">
            <label className={FIELD_LABEL}>
              {prompt.commentLabel}
              <Textarea
                rows={3}
                className="min-h-20 py-2 text-sm"
                required={closing}
                maxLength={320}
                value={transitionComment}
                onChange={(event) => onChangeComment(event.target.value)}
                placeholder={prompt.commentPlaceholder}
              />
            </label>
            {closing && pendingTransition.nextStatus === "rejected" && !transitionComment.trim() && (
              <Button variant="outline" size="sm" onClick={() => onChangeComment("Doublon")}>Doublon</Button>
            )}
            {closing && <p className="text-sm text-muted-foreground">Le brief relira cette décision à la prochaine synthèse. Vous choisirez ce qui sera repris.</p>}
          </TaskSection>

          {pendingTransition.kind === "request_revalidation" ? (
            <TaskSection id={ids + "-revalidation"} title="Revalidation"
              count={`${revalidationForm.impactedStages.length} étape${revalidationForm.impactedStages.length > 1 ? "s" : ""}`}>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className={FIELD_LABEL}>
                  Cause de revalidation
                  <NativeSelect
                    value={revalidationForm.cause}
                    onChange={(event) => onChangeRevalidationCause(event.target.value as AffaireRegisterRevalidationCause)}
                  >
                    {Object.entries(AFFAIRE_REGISTER_REVALIDATION_CAUSE_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </NativeSelect>
                </label>
                <label className={FIELD_LABEL}>
                  Pièce ou additif déclenchant (facultatif)
                  <Input
                    value={revalidationForm.triggerFileName}
                    onChange={(event) => onChangeRevalidationTriggerFileName(event.target.value)}
                    placeholder="Ex. additif-lot-c.pdf"
                  />
                </label>
              </div>
              <fieldset className="m-0 flex min-w-0 flex-col border-0 p-0">
                <legend className="text-xs font-medium text-foreground-secondary">Étapes impactées à relancer</legend>
                <p className="mt-1 mb-2 text-xs text-muted-foreground">Ciblez uniquement les étapes réellement rouvertes.</p>
                {Object.entries(AFFAIRE_REGISTER_REVALIDATION_IMPACTED_STAGE_LABELS).map(([value, label]) => (
                  <label key={value}
                    className="flex min-h-11 cursor-pointer items-center gap-2 border-t border-border-subtle text-sm text-foreground-secondary">
                    <input
                      type="checkbox"
                      className="accent-primary"
                      checked={revalidationForm.impactedStages.includes(value as AffaireRegisterRevalidationImpactedStage)}
                      onChange={() => onToggleRevalidationStage(value as AffaireRegisterRevalidationImpactedStage)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </fieldset>
            </TaskSection>
          ) : null}
        </TaskDialogContent>
      ) : null}
    </Dialog>
  );
}
