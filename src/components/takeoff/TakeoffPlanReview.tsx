"use client";

import { useState } from "react";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronLeft, ChevronRight, ClipboardCheck, Eye, EyeOff, Layers, Maximize2, MessageSquare, Minimize2, Pencil, Plus, Ruler, Scan } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { MAX_TAKEOFF_PLAN_AREAS, type TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import { setTakeoffSourcePageRetained } from "@/lib/takeoff/page-triage";
import { changePlanAreas, type PlanScopeChoice } from "@/lib/takeoff/plan-scope";
import { canOutlinePage, measurementPages, planReviewCount } from "@/lib/takeoff/scope-restrictions";
import { scaleBook } from "@/lib/takeoff/sheet-zones";
import { withConfirmedSheetScale } from "@/lib/takeoff/sheet-scale-retained";
import { plural } from "@/lib/text/plural";
import { ControlStatus, PlanChecks, PlanReading } from "./PlanReading";
import { RemovePlanArea } from "./TakeoffPlanAreas";
import { TakeoffScaleDialog } from "./TakeoffScaleDialog";
import { changePreparationSource } from "./TakeoffPreparationFields";
import { TakeoffPreparationQuestionInput } from "./TakeoffPreparationQuestionInput";
import { viewKey } from "./TakeoffViewReview";
import { planScale, type PlanRow, type ReviewTool, type SourcesProps } from "./preparation-plan-list";
import type { ScaleReading } from "./TakeoffCalibrationReferencePicker";

export type ReviewPosition = { id: string; page: number; tool: ReviewTool; draw?: boolean; area?: TakeoffPlanArea };
type Props = {
  props: SourcesProps;
  row: PlanRow;
  position: ReviewPosition;
  queue: PlanRow[];
  issuesOnly: boolean;
  canFilter: boolean;
  onFilter: (issuesOnly: boolean) => void;
  onMove: (position: ReviewPosition | null) => void;
  onSelect: (scope: PlanScopeChoice) => void;
  onVerify: () => void;
};
const sections = [
  ["scope", Scan, "Périmètre"], ["scale", Ruler, "Échelle"], ["views", Layers, "Vues"],
  ["checks", ClipboardCheck, "Vérification"], ["notes", MessageSquare, "Consignes"],
] as const;
export function reviewPosition(row: PlanRow, focus = false): ReviewPosition {
  const attention = focus ? row.issue : null;
  return { id: row.id, page: attention?.page ?? row.contours[0]?.page ?? row.pages[0],
    tool: attention?.tool ?? "scope" };
}

export function TakeoffPlanReview({ props, row, position, queue, issuesOnly, canFilter, onMove, onFilter, onSelect, onVerify }: Props) {
  const { id, plan, contours, pages, source, checked } = row;
  const { draft, onChange, calibration, target } = props;
  const { page } = position;
  const [tool, open] = useState<ReviewTool>(position.tool);
  const [hidden, hide] = useState(false);
  const [full, expand] = useState(false);
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const [dirty, setDirty] = useState(false);
  const [inspected, inspect] = useState<ScaleReading>();
  const [editing, edit] = useState<{ area: TakeoffPlanArea | null } | null>(position.draw ? { area: position.area ?? null } : null);
  const [label, setLabel] = useState(position.area?.label ?? "");
  const [reset, restart] = useState(0);
  const [mode, setMode] = useState<TakeoffPlanArea["mode"]>(position.area?.mode ?? "include");
  const [discard, ask] = useState<(() => void) | null>(null);
  const [message, setMessage] = useState("");
  const index = queue.findIndex(r => r.id === id);
  const next = queue[index + 1];
  const knownCount = inspected?.pageCount ?? planReviewCount(plan);
  const count = knownCount ?? Math.max(...pages);
  const selected = !plan.pages.length || pages.includes(page);
  const stale = inspected && plan.content_hash && plan.content_hash !== inspected.hash;
  const canEditPlan = checked && row.editable && !row.disabled && !stale;
  const editable = canEditPlan && selected;
  // Empty pages means the entire PDF. Ignoring the last page must be an explicit plan decision.
  const lastPage = selected && plan.pages.length === 1;
  const canPickPage = canEditPlan && !editing && !dirty && !lastPage && count <= 2000 &&
    !props.pageEntries?.[id] && !source.pages_before_deduplication && plan.pages.every(p => p > 0 && p <= count) &&
    (!source.page_triage || source.page_triage.page_count === count) &&
    (!source.sealed_page_count || source.sealed_page_count === count);
  const measurable = editable && row.canDraw && canOutlinePage(plan, page);
  const areas = draft.scope.plan_areas ?? [];
  const issue = row.pending.find(entry => entry.page === page);
  const frames = scaleBook(plan)?.sheets.find(sheet => sheet.page === page);
  const other = contours.some(area => area.page === page && area.id !== editing?.area?.id && area.mode === "include");
  const scale = planScale(plan, page, props);
  const saved = props.savedAreas.filter(area => area.document_id === id);
  const notes = draft.unknowns.filter(q => q.source_document_id === id && (!q.page || q.page === page));
  const title = [row.level && !row.title.includes(row.level) && row.level, row.title].filter(Boolean).join(" · ");
  const summary = { scope: row.scope === "zone" ? plural(contours.length, "zone", "zones") : "",
    scale: scale || (measurable ? "À confirmer" : "Sans mesure"),
    views: issue ? "À préciser" : frames ? plural(frames.zones.length, "cadre", "cadres") : "Vue unique",
    checks: row.issue?.tool === "checks" ? row.issue.label : plan.revision ? "Indice " + plan.revision : "",
    notes: notes.length ? plural(notes.length, "point", "points") : draft.scope.instruction ? "Brief" : "" };

  // Once a view has been retained the same PDF stays open. Never silently leave an unfinished tool.
  function guard(action: () => void) {
    if (dirty) { expand(false); ask(() => action); }
    else action();
  }
  function section(key: ReviewTool) {
    if (tool === key) return;
    guard(() => { edit(null); open(key); setDirty(false); setMessage(""); });
  }
  function move(destination?: PlanRow) {
    guard(() => onMove(destination ? reviewPosition(destination, issuesOnly) : null));
  }
  function start(area: TakeoffPlanArea | null) {
    if (area && area.page !== page) {
      onMove({ id, page: area.page, tool: "scope", draw: true, area });
      return;
    }
    setLabel(area?.label ?? "");
    setMode(area?.mode ?? "include");
    edit({ area });
    hide(false);
    setMessage("");
  }
  function finish(text: string) {
    edit(null);
    setDirty(false);
    setMessage(text);
    open("scope");
  }
  function validate() {
    if (dirty) { setMessage("Retenez ou annulez les modifications en cours."); return; }
    if (row.issue) {
      if (row.issue.page !== page) onMove(reviewPosition(row, true));
      else { section(row.issue.tool); setMessage(row.issue.label + " avant de valider le plan."); }
      return;
    }
    onVerify();
    move(next);
  }
  const progress = queue.filter(r => r.verified).length;
  return <Dialog open onOpenChange={value => { if (!value) move(); }}>
    <DialogContent size="full" showCloseButton={false}
      className="plan-review h-dvh max-h-dvh max-w-none gap-2 overflow-hidden rounded-none border-0 bg-background p-2 sm:max-w-none sm:p-2">
      <header className="plan-review-bar">
        <Button type="button" variant="ghost" aria-label="Liste des plans" onClick={() => move()}>
          <ArrowLeft /><span className="hidden sm:inline">Liste des plans</span>
        </Button>
        <div className="min-w-0 flex-1">
          <DialogDescription className="truncate text-xs" title={plan.document_name}>{plan.document_name} · page {page}</DialogDescription>
          <DialogTitle className="sr-only">Préparation du plan</DialogTitle>
          <NativeSelect aria-label="Plan" value={id} size="sm" className="border-0 bg-transparent pl-0 font-semibold shadow-none"
            onChange={event => move(queue.find(r => r.id === event.target.value))}>
            {queue.map(item => <option key={item.id} value={item.id}>{item.id === id ? title : item.title}</option>)}
          </NativeSelect>
        </div>
        <NativeSelect size="sm" wrapperClassName="w-auto" aria-label="Parcours de revue" value={issuesOnly ? "issues" : "all"}
          onChange={event => { const only = event.target.value === "issues"; guard(() => onFilter(only)); }}>
          <option value="all">Plans retenus</option><option value="issues" disabled={!canFilter}>À vérifier uniquement</option>
        </NativeSelect>
        <div className="flex items-center gap-1">
          <Button type="button" size="icon-sm" variant="ghost" aria-label="Plan précédent" disabled={!index} onClick={() => move(queue[index - 1])}><ChevronLeft /></Button>
          <span className="whitespace-nowrap text-xs tabular-nums">{index + 1} / {queue.length}</span>
          <Button type="button" size="icon-sm" variant="ghost" aria-label="Plan suivant" disabled={!next} onClick={() => move(next)}><ChevronRight /></Button>
        </div>
      </header>
      <div className="plan-review-body" data-full={full}>
        <div className="plan-review-stage">
          <div className="plan-review-actions">
            <NativeSelect aria-label="Page du plan" size="sm" wrapperClassName="w-auto" value={page}
              onChange={event => { const value = Number(event.target.value); guard(() => onMove({ id, page: value, tool })); }}>
              {Array.from({ length: Math.min(count, 2000) }, (_, i) =>
                <option key={i} value={i + 1}>Page {i + 1} / {count}{plan.pages.length && !pages.includes(i + 1) ? " · hors sélection" : ""}</option>)}
            </NativeSelect>
            {knownCount && knownCount > 1 && checked && <label className="inline-flex min-h-8 items-center gap-2 text-xs">
              <input type="checkbox" className="size-4" checked={selected} disabled={!canPickPage}
                onChange={event => {
                  const picked = setTakeoffSourcePageRetained({ ...source, page_count: count }, page, event.target.checked);
                  if (picked.active) onChange(changePreparationSource(draft, id, { pages: picked.pages }));
                }} />
              Retenir cette page
              {lastPage && <span className="text-muted-foreground">Dernière page retenue. Pour retirer le plan, choisissez « Ignorer ».</span>}
            </label>}
            {scale && <span className="mr-auto text-xs">{scale}</span>}
            <Button className="ml-auto" type="button" size="icon-sm" variant="outline" aria-label={hidden ? "Afficher les tracés" : "Masquer les tracés"}
              disabled={!!editing} onClick={() => hide(!hidden)}>{hidden ? <EyeOff /> : <Eye />}</Button>
            <Button type="button" size="icon-sm" variant="outline" aria-label={full ? "Afficher les réglages" : "Agrandir l’aperçu"}
              onClick={() => expand(!full)}>{full ? <Minimize2 /> : <Maximize2 />}</Button>
          </div>
          <TakeoffScaleDialog key={reset} projectId={props.projectId} source={plan}
            workspace={{ panel, tool: measurable ? tool : "scope", hidden, onDirty: setDirty,
              drawing: measurable && editing ? {
                projectId: props.projectId, documentId: id, page, existing: editing.area, areas, label, mode, otherInclusions: other,
                onDirty: setDirty, onMode: setMode, onCancel: () => finish(""), onSave: (area, again) => {
                  onChange(changePlanAreas(draft, [...areas.filter(a => a.id !== area.id), area]));
                  if (again) { setLabel(""); setDirty(false); } else finish("Tracé retenu");
                },
              } : undefined }}
            target={{ documentId: id, name: plan.document_name, page, requireSinglePagePdf: !!target?.requireSinglePagePdf }}
            areas={contours.filter(area => area.page === page)}
            calibration={calibration?.documentId === id && calibration.page === page ? calibration : undefined}
            replacesCalibration={props.replacesCalibration(id, page)}
            onInspect={info => {
              inspect(info);
              props.onPreview(viewKey(plan, page), { kind: info.viewKind, count: info.pageCount,
                multiple: info.multiple || info.candidates.length > 1 });
            }}
            onApply={target?.documentId === id && target.page === page ? props.onApply : undefined}
            onRetain={value => props.onScales(new Map([[id, withConfirmedSheetScale(source.sheet_scales, value)]]))}
            onRetainZones={(hash, sheet) => props.onReview(id, hash, sheet)}
            onRemoveZones={() => props.onRemoveViews(id, page)}
            close={() => finish(tool === "scale" ? "Échelle retenue" : "Vues mises à jour")} />
        </div>
        <aside hidden={full}>
          <div className="plan-review-tools">
            <div className="plan-review-heading">
              <h3>Préparation du plan</h3><ControlStatus row={row} />
              {row.number && <small>{row.number}</small>}
            </div>
            {!selected && <p className="p-4 text-warning">Page hors sélection</p>}
            {stale && <p role="alert" className="p-4 text-warning">La version a changé. Rouvrez la préparation.</p>}
            {sections.map(([key, Icon, text]) => <section key={key} data-active={tool === key}>
              <Button variant="ghost" size="sm" type="button" aria-label={text} aria-expanded={tool === key} onClick={() => section(key)}>
                <Icon />{text}<small>{summary[key]}</small><ChevronDown />
              </Button>
              {tool === key && <fieldset disabled={!!stale} className="plan-review-content min-w-0">
                {key === "scope" && <>
                  {!editing && selected && <PlanReading row={row} count={areas.length} onSelect={scope => {
                    onSelect(scope);
                    if (scope === "zone" && !contours.length && !source.saved_plan_areas?.length) {
                      const allowed = measurementPages({ ...plan, plan_scope: "zone" });
                      if (allowed.includes(page)) start(null);
                      else if (allowed.length) onMove({ id, page: allowed[0], tool: "scope", draw: true });
                    }
                  }} />}
                  {editing && <>
                    {draft.scope.instruction && <p>{draft.scope.instruction.text}</p>}
                    <label>Nom de la zone<Input value={label} maxLength={80}
                      onChange={event => { setLabel(event.target.value); setDirty(true); }} /></label>
                  </>}
                  {!editing && <>
                    {contours.map(area => <div key={area.id} className="plan-review-area" data-mode={area.mode}>
                      <Button variant="ghost" size="sm" type="button" onClick={() => onMove({ id, page: area.page, tool })}>
                        {area.label} · p. {area.page}<small>{area.mode === "include" ? "Inclure" : "Exclure"}</small>
                      </Button>
                      <Button type="button" variant="ghost" size="icon-sm" disabled={!editable} aria-label={"Modifier " + area.label}
                        onClick={() => start(area)}><Pencil /></Button>
                      <RemovePlanArea area={area} areas={contours} disabled={!editable}
                        onRemove={() => onChange(changePlanAreas(draft, areas.filter(a => a.id !== area.id)))} />
                    </div>)}
                    {!!contours.length && <small>{JSON.stringify(contours) === JSON.stringify(saved)
                      ? contours.length === 1 ? "Tracé enregistré" : "Tracés enregistrés"
                      : props.saveState === "error" ? "Tracés non enregistrés" : "Enregistrement en cours…"}</small>}
                    {source.saved_plan_areas?.length ? <p>Tracés conservés. Choisissez « Par zone » pour les réactiver.</p> : measurable &&
                      <Button type="button" variant="outline" disabled={areas.length >= MAX_TAKEOFF_PLAN_AREAS}
                        onClick={() => start(null)}><Plus />Ajouter une zone</Button>}
                  </>}
                </>}
                {key === "checks" && selected && <PlanChecks row={row} page={page} props={props} count={inspected?.pageCount} onDirty={setDirty} />}
                {key === "views" && issue && <p className="text-warning">{issue.reason}</p>}
                {(key === "views" || key === "scale") && !measurable && <p>Retenez une page de mesure pour utiliser cet outil.</p>}
                {key === "notes" && <>
                  <p>{draft.scope.instruction?.text || "Aucune consigne du brief."}</p>
                  {notes.map(note => <p key={note.id}>{note.question}{note.answer && " · " + note.answer}</p>)}
                  {editable && <TakeoffPreparationQuestionInput draft={draft} onChange={onChange} target={{ id, page }} onDirty={setDirty} />}
                </>}
                <div ref={setPanel} className="plan-review-panel" />
              </fieldset>}
            </section>)}
          </div>
          <footer>
            {discard ? <div role="alert" className="space-y-2">
              <p>Quitter sans retenir les modifications de cet outil ?</p>
              <Button type="button" variant="outline" onClick={() => ask(null)}>Rester</Button>
              <Button type="button" variant="ghost" onClick={() => { ask(null); setDirty(false); restart(value => value + 1); discard(); }}>Abandonner</Button>
            </div> : <>
              {message && <p role="status">{message}</p>}
              {props.saveState === "error" && <p role="alert" className="text-danger">Préparation non enregistrée. Revenez à la liste pour réessayer.</p>}
              <div className="flex items-center justify-between">
                <span>{plural(progress, "plan vérifié", "plans vérifiés")} sur {queue.length}</span>
                <Button type="button" variant="ghost" size="sm" onClick={() => move(next)}>Passer <ChevronRight /></Button>
              </div>
              <progress max={queue.length} value={progress} aria-label="Plans vérifiés" />
              {checked && row.editable && !row.disabled ? <Button type="button" className="w-full" disabled={!inspected || !!stale || !selected || !!editing}
                onClick={validate}>{row.issue ? row.issue.label : next ? "Valider et passer au suivant" : "Valider et terminer"} <ArrowRight /></Button>
                : <Button type="button" className="w-full" variant="outline" onClick={() => move(next)}>{next ? "Plan suivant" : "Retour à la liste"}</Button>}
            </>}
          </footer>
        </aside>
      </div>
    </DialogContent>
  </Dialog>;
}
