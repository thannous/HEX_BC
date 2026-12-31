import { BookOpen, CircleDashed, CircleAlert, CircleCheck, CircleMinus, File, Scan, TriangleAlert } from "lucide-react";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { MAX_TAKEOFF_PLAN_AREAS } from "@/lib/takeoff/plan-areas";
import { measurablePlan, type PlanScopeChoice } from "@/lib/takeoff/plan-scope";
import { plural } from "@/lib/text/plural";
import { changePreparationSource, RevisionReadingChoice } from "./TakeoffPreparationFields";
import { PlanTypeChoice, viewKey } from "./TakeoffViewReview";
import { complementaryViewsHelp, describePlanRole, planViews } from "./preparation-scope";
import { drawingMethod } from "@/lib/takeoff/drawing-view";
import { describePlanPages } from "@/lib/takeoff/plan-inventory";
import type { PlanRow, SourcesProps } from "./preparation-plan-list";

const choices = {
  whole: { Icon: File, label: "Plan entier" }, zone: { Icon: Scan, label: "Par zone" },
  reference: { Icon: BookOpen, label: "Référence" }, excluded: { Icon: CircleMinus, label: "Ignorer" },
};

export function PlanReading({ row, onSelect, count, compact }: {
  row: PlanRow; onSelect: (scope: PlanScopeChoice) => void; count: number; compact?: boolean;
}) {
  const { scope, plan, contours, disabled } = row;
  const { Icon } = choices[scope];
  const full = !contours.length && count + (plan.saved_plan_areas?.length || 1) > MAX_TAKEOFF_PLAN_AREAS;
  return <div className="plan-reading" data-compact={!!compact} data-zoned={scope === "zone"}>
    {compact && <Icon aria-hidden className="size-4" />}
    <NativeSelect aria-label={"Lecture de " + plan.document_name} disabled={disabled || !row.editable}
      size={compact ? "sm" : "md"} value={scope} onChange={event => onSelect(event.target.value as PlanScopeChoice)}>
      {Object.entries(choices).map(([key, { label }]) =>
        <option key={key} value={key} disabled={key === "whole" ? !row.canMeasure : key === "zone" && (!row.canDraw || full)}>
          {compact && key === "zone" && contours.length ? plural(contours.length, "zone", "zones") : label}
        </option>)}
    </NativeSelect>
  </div>;
}

export function ControlStatus({ row }: { row: PlanRow }) {
  if (!row.checked) return <span className="text-muted-foreground">Ignoré</span>;
  if (row.issue) return <span className="text-warning"><CircleAlert />{row.issue.label}</span>;
  return row.verified ? <span className="text-success"><CircleCheck />Vérifié</span>
    : row.typeValidated ? <span className="text-muted-foreground"><CircleCheck />Type validé</span>
    : <span className="text-muted-foreground"><CircleDashed />Non revu</span>;
}

export function RevisionControl({ row, props }: { row: PlanRow; props: SourcesProps }) {
  const { source, suggested, conflict, id } = row;
  const change = (patch: Partial<typeof source>) => props.onChange(changePreparationSource(props.draft, id, patch));
  return <>
    {suggested && row.editable && <div className="takeoff-source-revision">
      <TriangleAlert className="size-4 shrink-0 text-warning" aria-hidden="true" />
      <span>Indice {suggested} {source.plan_identity?.revision ? "du cartouche" : "du nom de fichier"} à vérifier sur le plan</span>
      <Button type="button" size="xs" variant="outline" disabled={row.disabled}
        onClick={() => change({ revision: suggested })}>Confirmer l&apos;indice {suggested}</Button>
    </div>}
    {conflict && <fieldset disabled={props.locked} className="min-w-0 space-y-2">
      <RevisionReadingChoice source={source} onChange={change} />
    </fieldset>}
  </>;
}

export function PlanChecks({ row, page, props, count, onDirty }: {
  row: PlanRow; page: number; props: SourcesProps; count?: number; onDirty?: (value: boolean) => void;
}) {
  const { draft, onChange } = props;
  const { source, plan, id } = row;
  const roles = describePlanPages(plan);
  const views = planViews(plan);
  return <>
    {row.checked && row.editable && <PlanTypeChoice onDirty={onDirty} key={viewKey(plan, page)} plan={plan} page={page} disabled={row.disabled}
      dossierValidated={row.dossierValidated} extent={count ?? row.extent}
      hasMeasurement={Boolean(draft.scope.plan_areas?.some(a => a.document_id === id && a.page === page)
        || plan.view_scales?.sheets.some(s => s.page === page) || props.replacesCalibration(id, page))}
      hint={props.hints.get(viewKey(plan, page))} onAccept={entry => {
        const reviewed_views = [...(source.reviewed_views ?? []).filter(p => p.page !== entry.page), entry]
          .sort((a, b) => a.page - b.page);
        const patch: Partial<typeof source> = { reviewed_views, ...(count && { reviewed_page_count: count }) };
        if (plan.plan_scope === "zone" && !measurablePlan({ ...plan, ...patch })) patch.plan_scope = undefined;
        onChange(changePreparationSource(draft, id, patch));
      }} />}
    <RevisionControl row={row} props={props} />
    {row.checked && <p className="font-medium">{describePlanRole(plan, draft.scope)}</p>}
    {roles.roles.map(text => <p key={text}>{text}</p>)}
    {views.map(({ kind, label, combined }) => <p key={kind} className="text-muted-foreground">
      <strong>{label} - </strong>{plan.plan_scope === "reference" ? drawingMethod.reference : combined ? complementaryViewsHelp : drawingMethod[kind]}
    </p>)}
  </>;
}
