"use client";

import { JourneySectionHeader } from "@/components/journey/JourneyPage";
import { Badge } from "@/components/ui/badge";
import { RegisterCard, RegisterCardNote } from "@/components/ui/register-card";

import { RegisterAddPointButton, RegisterEntryForm } from "./register/RegisterEntryForm";
import { RegisterEntryList } from "./register/RegisterEntryList";
import { RegisterExportActions } from "./register/RegisterExportActions";
import { RegisterFiltersBar } from "./register/RegisterFiltersBar";
import { RegisterPagination } from "./register/RegisterPagination";
import { RegisterSubmissionBlockers } from "./register/RegisterSubmissionBlockers";
import { RegisterSummaryCards } from "./register/RegisterSummaryCards";
import { RegisterTimeline } from "./register/RegisterTimeline";
import { RegisterTransitionDialog } from "./register/RegisterTransitionDialog";
import { getRegisterBlockingCount } from "./register/registerViewModel";
import type { AffaireRegisterCardProps } from "./register/registerTypes";
import { useAffaireRegisterCardController } from "./register/useAffaireRegisterCardController";
import "./register/RegisterList.css";

export type { AffaireRegisterCardProps } from "./register/registerTypes";

const EMPTY_TIMELINE_EVENTS: NonNullable<AffaireRegisterCardProps["timelineEvents"]> = [];

const READ_ONLY_TAG = <Badge variant="neutral">Consultation uniquement</Badge>;

/**
 * The affaire's « Points à traiter » section, in the synthèse register: its heading with the open points as its fact,
 * one card holding the views, the filters, what blocks the remise and the points, with their recent history folded at its
 * end. The hub's title already says « Points à traiter »: the section's own title is read out, not shown.
 */
export function AffaireRegisterCard({
  isReadOnly = false,
  errorMessage,
  versionId,
  timelineEvents = EMPTY_TIMELINE_EVENTS,
  ...props
}: Readonly<AffaireRegisterCardProps>) {
  const controller = useAffaireRegisterCardController({
    ...props,
    versionId,
    timelineEvents,
    isReadOnly,
    errorMessage,
  });

  if (errorMessage) {
    return (
      <section className="affaire-register" aria-label="Points à traiter">
        <JourneySectionHeader title="Points à traiter" titleHidden tag={isReadOnly ? READ_ONLY_TAG : null} />
        <RegisterCard flush>
          <RegisterCardNote role="alert" className="border-t-0">{errorMessage}</RegisterCardNote>
        </RegisterCard>
      </section>
    );
  }

  const page = controller.registerPage;
  const hasPages = Boolean(page?.filters.cursor || page?.nextCursor);
  const canAdd = !isReadOnly && !controller.isFormExpanded;

  return (
    <section className="affaire-register" aria-label="Points à traiter"
      aria-busy={controller.isFilterPending || controller.isMutationPending}>
      <JourneySectionHeader
        title="Points à traiter"
        titleHidden
        tag={isReadOnly ? READ_ONLY_TAG : null}
        context={<RegisterSummaryCards summary={controller.effectiveSummary} />}
        actions={<RegisterExportActions projectId={props.projectId} versionId={versionId} />}
      />
      <RegisterCard
        flush
        footer={canAdd || (page && hasPages) ? (
          <>
            {canAdd ? <RegisterAddPointButton onOpen={() => controller.setIsFormExpanded(true)} /> : null}
            {page && hasPages ? (
              <RegisterPagination
                cursor={page.filters.cursor}
                nextCursor={page.nextCursor}
                isFilterPending={controller.isFilterPending}
                onApplyCursor={(cursor) => controller.applyFilters({ cursor })}
              />
            ) : null}
          </>
        ) : undefined}
      >
        <RegisterFiltersBar
          filterStatus={controller.filterStatus}
          filterSeverity={controller.filterSeverity}
          filterKind={controller.filterKind}
          filterRevalidationRequired={controller.filterRevalidationRequired}
          filterBlockingOnly={controller.filterBlockingOnly}
          blockingCount={getRegisterBlockingCount(controller.effectiveSummary)}
          hasActiveFilters={controller.hasActiveFilters}
          onApplyFilters={controller.applyFilters}
          onResetFilters={controller.resetFilters}
        />
        <RegisterSubmissionBlockers summary={controller.effectiveSummary} />
        <div className="sr-only" aria-live="polite">
          {controller.isFilterPending ? "Mise à jour des filtres…" : controller.items.length + " résultats"}
        </div>
        {controller.isLoading ? (
          <RegisterCardNote aria-live="polite">Chargement du registre…</RegisterCardNote>
        ) : (
          <RegisterEntryList
            projectId={props.projectId}
            briefContext={props.briefContext}
            key={page?.filters.focusEntryId ?? "register"}
            items={controller.items}
            hasActiveFilters={controller.hasActiveFilters}
            isReadOnly={isReadOnly}
            isMutationPending={controller.isMutationPending}
            pendingEntryId={controller.pendingEntryId}
            focusedEntryId={page?.filters.focusEntryId}
            onOpenTransitionDialog={controller.openTransitionDialog}
          />
        )}
        {!isReadOnly && controller.isFormExpanded ? (
          <RegisterEntryForm
            form={controller.form}
            activeScopeOptions={controller.activeScopeOptions}
            versionId={versionId}
            isMutationPending={controller.isMutationPending}
            canCreateEntry={controller.canCreateEntry}
            formHint={controller.formHint}
            formReadinessMessage={controller.formReadinessMessage}
            scopeHelpMessage={controller.scopeHelpMessage}
            onToggleExpanded={controller.setIsFormExpanded}
            onUpdateForm={controller.updateForm}
            onScopeTypeChange={controller.handleScopeTypeChange}
            onCreateEntry={() => void controller.handleCreateEntry()}
          />
        ) : null}
        {controller.inlineFeedback ? (
          <RegisterCardNote role="status" className="text-foreground-secondary">{controller.inlineFeedback.message}</RegisterCardNote>
        ) : null}
        {timelineEvents.length > 0 ? <RegisterTimeline timelineEvents={timelineEvents} /> : null}
      </RegisterCard>
      <RegisterTransitionDialog
        pendingTransition={controller.pendingTransition}
        transitionComment={controller.transitionComment}
        revalidationForm={controller.revalidationForm}
        isMutationPending={controller.isMutationPending}
        isConfirmDisabled={controller.isTransitionConfirmDisabled}
        onClose={controller.closeTransitionDialog}
        onConfirm={() => void controller.handleConfirmTransition()}
        onChangeComment={controller.setTransitionComment}
        onChangeRevalidationCause={controller.setRevalidationCause}
        onToggleRevalidationStage={controller.toggleRevalidationStage}
        onChangeRevalidationTriggerFileName={controller.setRevalidationTriggerFileName}
      />
    </section>
  );
}
