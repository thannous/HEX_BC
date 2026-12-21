"use client";

import {
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  LoaderCircleIcon,
  LockIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";

import { FreePlanReviews } from "@/components/takeoff/review/FreePlanReviews";
import type { SendBlockerNavigation } from "@/components/estimates/EstimateSendBlockerActions";
import { EstimateSendBlockers } from "@/components/estimates/EstimateSendBlockers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type {
  EstimateChecklistCriterion,
  EstimateChecklistStatus,
} from "@/lib/estimates/checklist";
import { editorSendAlertFlags, type EstimateDeliveryState } from "@/lib/estimates/send-blockers";
import type { EstimateChecklistProps } from "@/hooks/estimate-editor-view-props";

const STATUS_BADGE_VARIANT: Record<
  EstimateChecklistStatus,
  "success" | "warning" | "danger"
> = {
  complete: "success",
  warning: "warning",
  blocking: "danger",
};

/** The state is read from the icon: its name is only spoken. */
const STATUS_ICON: Record<EstimateChecklistStatus, { Icon: LucideIcon; className: string; name: string }> = {
  complete: { Icon: CircleCheckIcon, className: "text-success", name: "validé" },
  warning: { Icon: TriangleAlertIcon, className: "text-warning", name: "à vérifier" },
  blocking: { Icon: CircleAlertIcon, className: "text-danger", name: "à corriger" },
};

const SECTION_TITLE_CLASS = "text-xs font-semibold uppercase tracking-widest text-muted-foreground";
/** As wide as a row that opens: the icons and the counts of both kinds of row stand in one column. */
const ROW_CLASS = "flex min-h-11 w-full items-center gap-2 border border-transparent px-2";
/** A row that opens what it names: the whole row is the target, a finger's height on a tablet. */
const ROW_ACTION_CLASS = "h-auto min-h-11 w-full justify-start px-2 text-left font-normal";

/** What is in order out of the lines read; a criterion of the settings has no count, its icon answers. */
function getCriterionCounterLabel(criterion: EstimateChecklistCriterion) {
  if (!criterion.qualityFlag) return null;
  return `${Math.max(criterion.totalCount - criterion.missingCount, 0)}/${criterion.totalCount}`;
}

function CriterionRow({ criterion, blocksSend, onSelect }: {
  criterion: EstimateChecklistCriterion;
  /** The send control names this criterion's flag among its blockers: the row says so, whatever its own severity. */
  blocksSend: boolean;
  onSelect: (criterion: EstimateChecklistCriterion) => void;
}) {
  const status = blocksSend ? "blocking" : criterion.status;
  const { Icon, className, name } = STATUS_ICON[status];
  const counter = getCriterionCounterLabel(criterion);
  const content = (
    <>
      <Icon aria-hidden="true" className={cn("size-4 shrink-0", className)} />
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{criterion.label}</span>
      {counter ? <span className="text-xs tabular-nums text-muted-foreground">{counter}</span> : null}
    </>
  );
  if (criterion.isComplete) {
    return (
      <li className={ROW_CLASS} title={criterion.description} data-criterion={criterion.key} data-status={criterion.status}>
        {content}
        <span aria-hidden="true" className="size-4 shrink-0" />
        <span className="sr-only">{name}</span>
      </li>
    );
  }
  return (
    <li data-criterion={criterion.key} data-status={status}>
      <Button type="button" variant="ghost" className={ROW_ACTION_CLASS} title={criterion.description}
        aria-label={`${criterion.label}, ${name} : ${criterion.description}`} onClick={() => onSelect(criterion)}
        rightIcon={<ChevronRightIcon aria-hidden="true" />}>
        {content}
      </Button>
    </li>
  );
}

/** Under the title « Envoi », one word is the state. */
function DeliveryBadge({ delivery, onRecheck }: { delivery: EstimateDeliveryState; onRecheck?: () => void }) {
  switch (delivery.kind) {
    case "ready":
      return <Badge variant="success" size="sm"><CircleCheckIcon aria-hidden="true" />Prêt</Badge>;
    case "blocked":
      return <Badge variant="danger" size="sm"><CircleAlertIcon aria-hidden="true" />Bloqué</Badge>;
    case "checking":
      return (
        <Badge variant="neutral" size="sm">
          <LoaderCircleIcon aria-hidden="true" className="animate-spin motion-reduce:animate-none" />Vérification
        </Badge>
      );
    case "unsaved":
      // The save comes first (the editor's own status says when): nothing to press here.
      return <Badge variant="outline" size="sm" title="Vérifié après l’enregistrement">Non enregistré</Badge>;
    case "unknown":
      // The control could not be read: nothing is claimed, and the read is one tap away.
      return (
        <span className="flex items-center gap-1">
          <Badge variant="outline" size="sm">Non vérifié</Badge>
          {onRecheck ? (
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Vérifier l’envoi à nouveau"
              title="Vérifier à nouveau" onClick={onRecheck} data-testid="estimate-checklist-recheck">
              <RefreshCwIcon aria-hidden="true" />
            </Button>
          ) : null}
        </span>
      );
    case "issued":
      return <Badge variant="neutral" size="sm">Devis émis</Badge>;
  }
}

/**
 * The finalisation panel (TI-855): what the calculations lack, then where the send stands, each read from its own
 * source. Every cause is named once, beside what lifts it: a criterion that is unmet carries its lines, so the send's
 * own list leaves that blocker out and the criterion's row takes the blocking mark.
 */
export function EstimateChecklist({
  checklist,
  anomalyCount,
  delivery,
  readOnly,
  versionId,
  projectId,
  viewer,
  sendBlockerLines,
  onCriterionClick,
  onShowAnomalies,
  onShowLine,
  onOpenSettings,
  onOpenVersionZero,
  onBeforeGeneratePdf,
  onPdfPrepared,
  onRecheckSend,
}: EstimateChecklistProps & SendBlockerNavigation & { viewer?: string; onShowLine?: (itemId: string) => boolean }) {
  // An empty draft is not asked for its PDF before its first line: the alert's own rule.
  const sendFlags = delivery.kind === "blocked" ? editorSendAlertFlags(delivery.flags, sendBlockerLines.length) : [];
  const blocking = new Set(sendFlags.map((flag) => flag.key));
  const carried = new Set(checklist.criteria.flatMap((criterion) =>
    !criterion.isComplete && criterion.qualityFlag ? [criterion.qualityFlag as string] : []));
  const blockers = sendFlags.filter((flag) => !carried.has(flag.key));

  return (
    <aside
      data-slot="card" className="h-fit w-full space-y-4 rounded-card border border-border bg-surface p-card shadow-card xl:sticky xl:top-[calc(var(--shell-top-offset)+var(--space-4))]"
      data-testid="estimate-checklist"
      aria-labelledby="estimate-finalization-title"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="estimate-finalization-title" className="text-base font-semibold text-foreground">
          Finalisation
        </h2>
        {readOnly ? (
          <Badge variant="outline" size="sm" data-testid="estimate-checklist-read-only">
            <LockIcon aria-hidden="true" />Lecture seule
          </Badge>
        ) : null}
      </div>

      {projectId && versionId && viewer && <FreePlanReviews projectId={projectId} versionId={versionId} viewer={viewer} />}
      {/* Above the grid, on a tablet, the two states stand side by side and leave the lines their height. */}
      <div className="grid gap-4 md:grid-cols-2 md:gap-6 xl:grid-cols-1 xl:gap-4">
      <section aria-labelledby="estimate-finalization-calculations" data-testid="estimate-checklist-calculations"
        data-status={checklist.status}>
        <div className="flex items-center justify-between gap-2">
          <h3 id="estimate-finalization-calculations" className={SECTION_TITLE_CLASS}>Calculs</h3>
          <Badge variant={STATUS_BADGE_VARIANT[checklist.status]} size="sm" className="tabular-nums"
            data-testid="estimate-checklist-criteria-count">
            {checklist.completedCount}/{checklist.totalCount}
            <span className="sr-only"> critères validés</span>
          </Badge>
        </div>
        <ul className="mt-2">
          {checklist.criteria.map((criterion) => (
            <CriterionRow key={criterion.key} criterion={criterion} onSelect={onCriterionClick}
              blocksSend={!criterion.isComplete && criterion.qualityFlag !== null && blocking.has(criterion.qualityFlag)} />
          ))}
          {anomalyCount > 0 ? (
            <li className="mt-1 border-t border-border pt-1">
              <Button type="button" variant="ghost" className={ROW_ACTION_CLASS} onClick={onShowAnomalies}
                aria-label={`Afficher les lignes en anomalie (${anomalyCount})`} data-testid="estimate-checklist-anomalies"
                rightIcon={<ChevronRightIcon aria-hidden="true" />}>
                <TriangleAlertIcon aria-hidden="true" className="size-4 shrink-0 text-warning" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">Anomalies</span>
                <span className="text-xs tabular-nums text-muted-foreground">{anomalyCount}</span>
              </Button>
            </li>
          ) : null}
        </ul>
      </section>

      {/* The criteria never answer for the send: all met, the PDF may still be missing. */}
      <section aria-labelledby="estimate-finalization-delivery"
        className="border-t border-border pt-4 md:border-t-0 md:border-l md:pt-0 md:pl-6 xl:border-t xl:border-l-0 xl:pt-4 xl:pl-0"
        data-testid="estimate-checklist-delivery" data-state={delivery.kind}>
        <div className="flex items-center justify-between gap-2">
          <h3 id="estimate-finalization-delivery" className={SECTION_TITLE_CLASS}>Envoi</h3>
          <DeliveryBadge delivery={delivery} onRecheck={onRecheckSend} />
        </div>
        {blockers.length > 0 ? (
          <div className="mt-2">
            <EstimateSendBlockers
              dense
              readOnly={readOnly}
              flags={blockers}
              lines={sendBlockerLines}
              versionId={versionId}
              versionStatus="draft"
              projectId={projectId}
              onShowLine={onShowLine}
              onOpenSettings={onOpenSettings}
              onOpenVersionZero={onOpenVersionZero}
              onBeforeGeneratePdf={onBeforeGeneratePdf}
              onPdfPrepared={onPdfPrepared}
              onPdfReady={onRecheckSend}
            />
          </div>
        ) : null}
      </section>
      </div>
    </aside>
  );
}
