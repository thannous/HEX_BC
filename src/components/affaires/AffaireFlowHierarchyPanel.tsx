"use client";

import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import type { CockpitSuggestion } from "@/lib/cockpit/suggestions";
import { cn } from "@/lib/utils";
import {
  buildAffaireFlowPanelModel, buildManualEstimateHref, ensureDocumentPriorities, isDpgfSourceImported,
  type AffaireFlowHierarchyPanelProps, type AffaireFlowPanelAction as PanelAction,
} from "./AffaireFlowHierarchyPanel.model";
import { AffaireEmptyDossierStep } from "./AffaireEmptyDossierStep";
import { IntakeCategoryCard } from "./IntakeCategoryCard";

function getActionClassName(variant: PanelAction["variant"]) {
  if (variant === "primary") {
    return buttonVariants({ variant: "primary", size: "md" });
  }

  if (variant === "secondary") {
    return cn(buttonVariants({ variant: "outline", size: "md" }));
  }

  return buttonVariants({ variant: "ghost", size: "md" });
}

function ActionButton({
  action,
  onExecuteSuggestion,
}: {
  action: PanelAction;
  onExecuteSuggestion?: (suggestion: CockpitSuggestion) => void;
}) {
  if (action.kind === "href") {
    return (
      <Link href={action.href} className={getActionClassName(action.variant)}>
        {action.label}
      </Link>
    );
  }

  return (
    <Button
      type="button"
      variant={action.variant === "primary" ? "primary" : action.variant === "secondary" ? "outline" : "ghost"}
      onClick={() => onExecuteSuggestion?.(action.suggestion)}
    >
      {action.label}
    </Button>
  );
}

/** The pieces table owns the file list and its preview links. Keep only the
 * choices that change the estimate's basis here. Sending checks live in Remise. */
export function AffaireFlowHierarchyPanel(props: Readonly<AffaireFlowHierarchyPanelProps>) {
  const model = buildAffaireFlowPanelModel(props);
  const documents = ensureDocumentPriorities(props.intakeWorkspace?.documents ?? [])
    .filter(document => !document.isBeingDeleted && document.classificationStatus === "classified");
  const imported = isDpgfSourceImported(props.dpgfSource) || (props.structureMode?.importedLineCount ?? 0) > 0;
  const canChoose = Boolean(props.onImportDpgf);
  const groups = (["dpgf", "cctp"] as const).map(category => ({
    category, documents: documents.filter(document => document.detectedCategory === category),
  })).filter(group => group.documents.length > 1);
  const actions = [model.primaryAction, ...model.aides]
    .filter((action): action is PanelAction => Boolean(action))
    .filter(action => action.kind !== "suggestion" || (props.onExecuteSuggestion &&
      !(props.hidePreparationAction && action.suggestion.intent === "analyze_plans")))
    .filter((action, index, list) => list.findIndex(other => other.key === action.key || other.label === action.label) === index);

  if (model.showEmptyUploadCard && canChoose) return (
    <AffaireEmptyDossierStep projectId={props.projectId}
      manualEstimateHref={buildManualEstimateHref({ projectId: props.projectId, currentVersion: props.currentVersion })} />
  );

  return (
    <section className="my-2 grid min-w-0 gap-2 text-sm" aria-label="Base du devis">
      {groups.length > 0 && canChoose && (
        <div className="grid min-w-0 gap-2">
          <h3 className="font-semibold">Choisir les pièces principales</h3>
          {groups.map(group => <IntakeCategoryCard key={group.category} category={group.category}
            documents={group.documents} projectId={props.projectId} onReclassified={() => undefined}
            dpgfAlreadyImported={group.category === "dpgf" ? imported : undefined} />)}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {imported && <span className="text-success">DPGF importée</span>}
        {!imported && canChoose && documents.some(document => document.detectedCategory === "dpgf") && (
          <Button type="button" variant="outline" size="md"
            onClick={props.onImportDpgf}>Choisir la DPGF à importer</Button>
        )}
        {actions.map(action => <ActionButton key={action.key} action={action} onExecuteSuggestion={props.onExecuteSuggestion} />)}
        {!actions.length && !imported && !documents.length && <span>Vérifiez le classement des pièces dans le dossier.</span>}
      </div>
      {model.blockers.length > 0 && <ul className="list-disc space-y-1 pl-4 text-foreground-secondary">
        {model.blockers.map(reason => <li key={reason}>{reason}</li>)}
      </ul>}
    </section>
  );
}
