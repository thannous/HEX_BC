"use client";

import { useId, useState, type ReactNode } from "react";
import {
  changePreparationSource, getUnresolvedPlanRevisionIds, isPreparationSourceOutOfDossier, removePreparationSource, RevisionReadingChoice,
  SourceOutOfDossier, sourceRole, type PreparationSourceOption,
} from "@/components/takeoff/TakeoffPreparationFields";
import { TakeoffPreparationSourcePreview } from "@/components/takeoff/TakeoffPreparationSourcePreview";
import { BookOpen, Check, File, Scan, CircleMinus, TriangleAlert } from "lucide-react";
import { RemovePlanArea } from "./TakeoffPlanAreas";
import { canDrawPlan, changePlanAreas, changePlanScope, measurablePlan, planScopeChoice, planScopeLabels, type PlanScopeChoice } from "@/lib/takeoff/plan-scope";
import { MAX_TAKEOFF_PLAN_AREAS, type TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import { measurementPages, planReviewCount } from "@/lib/takeoff/scope-restrictions";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { PlanTypeChoice, PreviewViewTools, viewKey, type ViewIssue, type ReportHint, type PageHint } from "./TakeoffViewReview";
import { TakeoffScaleDialog } from "./TakeoffScaleDialog";
import type { BriefTakeoffCalibration } from "@/lib/takeoff/brief-takeoff-framing";
import type { ZoneSheet } from "@/lib/takeoff/sheet-zones";
import { Disclosure } from "@/components/ui/disclosure";
import { readPlanFilenameRevision } from "@/lib/takeoff/plan-revision-identity";
import { categoryFromName } from "@/lib/affaires/document-triage";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import type { BriefPlanOption } from "@/lib/takeoff/brief-plan-choice";
import type { RelaunchPlanState } from "@/lib/takeoff/relaunch-plan-choice-server";
import { describePlanPages } from "@/lib/takeoff/plan-inventory";
import { complementaryViewsHelp, describePlanRole, planViews } from "./preparation-scope";
import { drawingMethod } from "@/lib/takeoff/drawing-view";
import { formatPageSelection } from "@/lib/takeoff/page-selection";
import { getUnresolvedRevisionReading, type TakeoffPreparation } from "@/lib/takeoff/preparation";

type Source = TakeoffPreparation["sources"][number];

const SCOPE_CARDS = [
  { value: "whole", Icon: File, label: planScopeLabels.whole, detail: "Mesurer toute la surface." },
  { value: "zone", Icon: Scan, label: "Par zone", detail: "Inclure ou exclure des zones." },
  { value: "reference", Icon: BookOpen, label: "Référence", detail: "Consulter sans compter." },
  { value: "excluded", Icon: CircleMinus, label: "Ignorer", detail: "Retirer de cette lecture." },
] as const;
const KIND_LABELS: Record<Source["kind"], string> = { plan: "Plan", dpgf: "DPGF", cctp: "CCTP", other: "Autre pièce" };
const BRIEF_READING: Record<BriefPlanOption["state"], { label: string; sign: StateSignKind }> = {
  analysed: { label: "Déjà analysé", sign: "validated" },
  in_progress: { label: "Analyse en cours", sign: "proposed" },
  not_analysed: { label: "Non analysé", sign: "manual" },
  unverified: { label: "Comparé aux lectures précédentes au lancement", sign: "proposed" },
};

export type PreparationPlanChoice = {
  relaunch: boolean;
  states?: Readonly<Record<string, RelaunchPlanState>>;
  planIds: readonly string[];
  chosen: readonly string[];
  describe: (id: string) => string | null;
  unavailable: (id: string) => boolean;
  onChoose: (id: string, checked: boolean) => void;
};

type ReviewViews = (id: string, hash: string, sheet: ZoneSheet) => string | void;

function ViewWarning({ plan, pending, disabled, review }: {
  plan: Source;
  pending: readonly ViewIssue[];
  disabled: boolean;
  review: (page: number, close: () => void) => ReactNode;
}) {
  const [selected, select] = useState(pending[0].page);
  const [open, setOpen] = useState(false);
  const { page, reason } = pending.find(item => item.page === selected) ?? pending[0];
  return <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
    <TriangleAlert className="size-4 text-warning" aria-hidden="true" />
    {pending.length > 1 && <NativeSelect size="sm" wrapperClassName="w-auto" disabled={disabled}
      aria-label={"Page à vérifier de " + plan.document_name} value={page} onChange={event => select(Number(event.target.value))}>
      {pending.map(({ page: number }) => <option key={number} value={number}>Page {number}</option>)}
    </NativeSelect>}
    <span className="font-medium text-warning">{pending.length === 1 && "Page " + page + " · "}{reason}</span>
    <Button type="button" size="sm" variant="link" disabled={disabled} onClick={() => setOpen(true)}>
      Vérifier sur le plan
    </Button>
    {open && !disabled && review(page, () => setOpen(false))}
  </div>;
}

/** One entry per source keeps its scope, reading method and evidence together at all widths. */
export function TakeoffPreparationSourcesTable({ projectId, draft, onChange, availableSources, retainedIds, retainedSources, areas, savedAreas, saveState, locked, planChoice, briefPlans, labelledBy, onDraw, onEditArea, pageField, reviewPages, onReview, onRemoveViews, calibration, replacesCalibration, hints, onPreview }: Readonly<{
  projectId: string;
  draft: TakeoffPreparation;
  onChange: (draft: TakeoffPreparation) => void;
  availableSources: PreparationSourceOption[];
  retainedIds: ReadonlySet<string>;
  retainedSources: Source[];
  areas: readonly TakeoffPlanArea[];
  savedAreas: readonly TakeoffPlanArea[];
  saveState: string;
  onDraw: (documentId: string, page: number, mode: TakeoffPlanArea["mode"]) => void;
  onEditArea: (area: TakeoffPlanArea) => void;
  reviewPages: ReadonlyMap<string, ViewIssue[]>;
  hints: ReadonlyMap<string, PageHint>;
  onPreview: ReportHint;
  onReview: ReviewViews;
  onRemoveViews: (documentId: string, page: number) => void;
  calibration?: BriefTakeoffCalibration;
  replacesCalibration: (documentId: string, page: number) => boolean;
  pageField: (source: Source) => ReactNode;
  locked: boolean;
  planChoice?: PreparationPlanChoice;
  briefPlans?: BriefPlanOption[];
  labelledBy: string;
}>) {
  const groupId = useId();
  const [previewCheck, setPreviewCheck] = useState<string>();
  const [opened, setOpened] = useState<Record<string, { page: number | null; count: number | null }>>({});
  const [selectedPages, setSelectedPages] = useState<Record<string, number>>({});
  const availableIds = new Set(availableSources.map((source) => source.document_id));
  const unresolved = getUnresolvedPlanRevisionIds(draft);
  const changeSource = (documentId: string, patch: Partial<Source>) =>
    onChange(changePreparationSource(draft, documentId, patch, { dropAlternate: true }));

  function reading(source: Source, checked: boolean): { label: string; sign: StateSignKind } {
    if (planChoice?.planIds.includes(source.document_id)) {
      const label = planChoice.describe(source.document_id);
      const state = planChoice.states?.[source.document_id] ?? "not_analysed";
      if (label) return { label, sign: state === "failed" ? "blocking" : BRIEF_READING[state].sign };
    }
    const brief = briefPlans?.find(({ id }) => id === source.document_id);
    if (brief) return BRIEF_READING[brief.state];
    if (briefPlans && source.kind === "plan") return { label: "Indisponible pour un lancement avec le brief", sign: "manual" };
    return checked ? { label: "Retenu", sign: "validated" } : { label: "Écarté", sign: "manual" };
  }

  return (
    <ul className="takeoff-source-list" aria-labelledby={labelledBy}>
      {draft.sources.map((source) => {
        const choice = planChoice?.planIds.includes(source.document_id) ? planChoice : null;
        const brief = briefPlans?.find(({ id }) => id === source.document_id);
        const briefUnavailable = Boolean(briefPlans && source.kind === "plan" && (!brief || brief.state === "analysed" || brief.state === "in_progress"));
        const checked = choice ? choice.chosen.includes(source.document_id)
          : !briefUnavailable && (source.active || (source.alternate_of !== undefined && retainedIds.has(source.document_id)));
        const disabled = locked || (choice ? choice.unavailable(source.document_id) : briefUnavailable || unresolved.has(source.document_id));
        const outOfDossier = isPreparationSourceOutOfDossier(draft, source, availableIds);
        const revisionReading = Boolean(draft.provenance && getUnresolvedRevisionReading(source));
        // A filename alone is not authoritative. Only the reader can accept this suggestion.
        const suggestedRevision = source.kind === "plan" && !source.revision && !outOfDossier
          ? source.plan_identity?.revision || readPlanFilenameRevision(source.document_name)
            || /[-_ ]([A-Z])\.pdf$/i.exec(source.document_name)?.[1]?.toUpperCase() : null;
        const rules = source.kind === "other" && categoryFromName(source.document_name) === "reglement";
        const retained = retainedSources.find(plan => plan.document_id === source.document_id);
        const plan = retained ?? source;
        const pending = reviewPages.get(plan.document_id);
        const pageRoles = !pending && checked && plan.kind === "plan" && plan.plan_scope !== "reference" ? describePlanPages(plan) : null;
        const views = plan.kind === "plan" ? planViews(plan) : [];
        const role = rules ? "Règlement à vérifier pour les échéances et les livrables, hors lecture du plan."
          : !checked ? null : source.kind === "plan" ? (retained ? describePlanRole(retained, draft.scope) : "Sélection à vérifier")
          : sourceRole(source.kind);
        const state = reading(source, checked);
        // The pages kept (« p. 2, 3 ») or, when all are read, how many there are (« 4 p. »).
        const pages = source.pages.length ? `p. ${formatPageSelection(source.pages)}` : source.page_count ? `${source.page_count} p.` : null;
        const editable = plan.kind === "plan" && !outOfDossier && !briefUnavailable && (!checked || Boolean(retained)) && !source.alternate_of;
        const scopeChoice = checked ? planScopeChoice(plan, draft.scope) : "excluded";
        const version = viewKey(plan, 0);
        const firstPage = plan.pages[0] ?? 1;
        const visible = opened[version]?.page;
        const count = opened[version]?.count ?? planReviewCount(plan) ?? Math.max(1,
          ...[...plan.reviewed_views ?? [], ...plan.drawing_view?.suggestions ?? [], ...plan.drawing_view?.pages ?? []].map(v => v.page));
        const targets = plan.pages.length ? plan.pages : Array.from({ length: Math.min(count, 2000) }, (_, i) => i + 1);
        const currentPage = visible ?? (targets.includes(selectedPages[version]) ? selectedPages[version] : firstPage);
        const canReview = checked && editable && !plan.document_id.startsWith("upload:");
        const canMeasure = editable && measurablePlan(plan);
        const canDraw = editable && canDrawPlan(plan);
        const maxAreas = (draft.scope.plan_areas?.length ?? 0) + (source.saved_plan_areas?.length || 1) > MAX_TAKEOFF_PLAN_AREAS;
        const selectScope = (value: PlanScopeChoice) => {
          if (value === "excluded" && choice) return choice.onChoose(source.document_id, false);
          const next = changePlanScope(draft, source.document_id, value);
          if (next === draft) return;
          onChange(next);
          if (planChoice && !checked && value !== "excluded") planChoice.onChoose(source.document_id, true);
          if (value === "zone" && !next.scope.plan_areas?.some(area => area.document_id === source.document_id)) {
            const [page] = measurementPages({ ...plan, plan_scope: "zone" });
            if (page) onDraw(source.document_id, page, "include");
          }
        };
        const contours = scopeChoice === "zone" && retained && !outOfDossier
          ? areas.filter(area => area.document_id === source.document_id) : [];
        const review = (page: number, close: () => void) =>
          <TakeoffScaleDialog reviewViews projectId={projectId} source={plan}
            target={{ documentId: plan.document_id, name: plan.document_name, page, requireSinglePagePdf: false }}
            areas={contours.filter(area => area.page === page)}
            calibration={calibration?.documentId === plan.document_id && calibration.page === page ? calibration : undefined}
            replacesCalibration={replacesCalibration(plan.document_id, page)}
            onRetainZones={(hash, sheet) => onReview(plan.document_id, hash, sheet)}
            onRemoveZones={() => onRemoveViews(plan.document_id, page)} close={close} />;
        const original = savedAreas.filter(area => area.document_id === source.document_id);
        const saved = contours.length > 0 && JSON.stringify(contours) === JSON.stringify(original);
        const first = contours.find(area => area.mode === "include") ?? contours[0];
        const drawPage = scopeChoice === "zone" && checked && retained && canDraw && !source.saved_plan_areas?.length
          ? first?.page ?? measurementPages(retained)[0] : undefined;
        const view = views.length === 1 ? views[0].label : views.length ? "Vues multiples" : KIND_LABELS[source.kind];
        // The selector already states a simple choice. Keep exceptions (partial pages,
        // exclusions, missing contours and references) visible even with the method folded.
        const hint = (editable && role === planScopeLabels[scopeChoice])
          || (scopeChoice === "zone" && !first && role === planScopeLabels.whole) ? null : role;
        return (
          <li key={source.document_id} className="takeoff-source" data-selected={checked}>
            <div className="takeoff-source-name">
              <input type="checkbox" className="size-4" checked={checked} disabled={disabled}
                aria-label={choice ? [source.document_name, choice.describe(source.document_id)].filter(Boolean).join(" ") : `Utiliser ${source.document_name}`}
                onChange={(event) => {
                  if (choice) choice.onChoose(source.document_id, event.target.checked);
                  else if (editable && !event.target.checked) selectScope("excluded");
                  else if (editable && source.plan_scope) selectScope(source.plan_scope);
                  else {
                    changeSource(source.document_id, { active: event.target.checked });
                    // A plan made active joins the plans to choose: it is chosen by the same click.
                    if (planChoice && source.kind === "plan") planChoice.onChoose(source.document_id, event.target.checked);
                  }
                }} />
              <span>{source.document_name}</span>
            </div>
            <div className="takeoff-source-meta">
              {canReview && (visible && !targets.includes(visible) ? <span>Page {visible} hors sélection</span> : <>
                {visible ? <span>Page {visible}</span> : targets.length > 1 && <NativeSelect size="sm" wrapperClassName="w-auto" disabled={disabled}
                  aria-label={"Page du type de plan de " + plan.document_name} value={currentPage}
                  onChange={event => setSelectedPages({ ...selectedPages, [version]: Number(event.target.value) })}>
                  {targets.map(number => <option key={number} value={number}>Page {number}</option>)}
                </NativeSelect>}
                <PlanTypeChoice key={viewKey(plan, currentPage)} plan={plan} page={currentPage} disabled={disabled}
                  hasMeasurement={Boolean(draft.scope.plan_areas?.some(a => a.document_id === plan.document_id && a.page === currentPage)
                    || plan.view_scales?.sheets.some(s => s.page === currentPage)
                    || (draft.conventions.calibration?.document_id === plan.document_id && draft.conventions.calibration.page === currentPage))}
                  hint={hints.get(viewKey(plan, currentPage))} onAccept={entry => {
                    const reviewed_views = [...(source.reviewed_views ?? []).filter(p => p.page !== entry.page), entry]
                      .sort((a, b) => a.page - b.page);
                    const seen = opened[version]?.count;
                    const patch: Partial<Source> = { reviewed_views, ...(seen && { reviewed_page_count: seen }) };
                    // An empty zone request no longer applies once every selected page is a supporting view.
                    if (plan.plan_scope === "zone" && !measurablePlan({ ...plan, ...patch })) patch.plan_scope = undefined;
                    changeSource(source.document_id, patch);
                  }} />
              </>)}
              {pending ? <ViewWarning key={source.source_version} plan={plan} pending={pending}
                disabled={disabled} review={review} />
              : canReview && pageRoles?.uncertain ? null
              : role && views.length ? (
                <Disclosure className="takeoff-source-method" contentClassName="space-y-1 border-0 pt-1"
                  label={<>{canReview ? "Méthode" : view} <span className="sr-only">· Méthode de lecture de {source.document_name}</span></>}>
                  {pageRoles && (pageRoles.roles.length > 1 || pageRoles.uncertain || plan.drawing_view?.scaleSheets || plan.view_scales) &&
                    pageRoles.roles.map(text => <p key={text}>{text}</p>)}
                  {views.map(({ kind, label, combined }) => <p key={kind}>
                    {views.length > 1 && <strong>{label} · </strong>}
                    {plan.plan_scope === "reference" ? drawingMethod.reference : combined ? complementaryViewsHelp : drawingMethod[kind]}
                  </p>)}
                </Disclosure>
              ) : <span>{view}</span>}
              {!pending && !canReview && pages && <span>{pages}</span>}
              {source.kind === "plan" && !suggestedRevision && ((!pending && !canReview) || source.revision) &&
                <span>{source.revision ? `Indice ${source.revision}` : "Indice à vérifier"}</span>}
              {(!canReview || state.label !== "Retenu") && <span className="inline-flex items-center gap-1">
                {(choice?.relaunch || state.sign !== "manual") && <StateSign kind={state.sign} />}<span>{state.label === "Échec" ? "Dernière lecture en échec" : state.label}</span>
              </span>}
            </div>
            {editable && <div role="radiogroup" aria-label={`Périmètre de ${source.document_name}`} className="takeoff-source-scope">
              {SCOPE_CARDS.map(({ value, Icon, label, detail }) => {
                const unavailable = value === "whole" ? !canMeasure : value === "zone" && (!canDraw || maxAreas);
                return <label key={value} className="takeoff-scope-card">
                  <input type="radio" name={`${groupId}-${source.document_id}`} value={value}
                    className="sr-only" aria-label={label} disabled={disabled || unavailable}
                    checked={scopeChoice === value} onChange={() => selectScope(value)} />
                  <Icon aria-hidden="true" className="size-5" />
                  {scopeChoice === value && <Check aria-hidden="true" className="takeoff-scope-check" />}
                  <span className="font-semibold">{label}</span>
                  <span className="text-xs text-muted-foreground">{detail}</span>
                </label>;
              })}
            </div>}
            {first && <div className="takeoff-source-detail">
              {contours.map(area => <div key={area.id} className="flex flex-wrap items-center gap-x-2">
                <span className={area.mode === "include" ? "font-medium text-primary" : "font-medium text-warning"}>
                  {area.mode === "include" ? "À mesurer" : "À exclure"}
                </span>
                <span className="wrap-anywhere">{area.label} · p. {area.page}</span>
                <Button type="button" variant="link" size="sm" disabled={disabled}
                  aria-label={`Modifier le tracé de ${area.label}, page ${area.page} de ${source.document_name}`}
                  onClick={() => onEditArea(area)}>Modifier</Button>
                <RemovePlanArea area={area} areas={contours} disabled={disabled}
                  onRemove={() => onChange(changePlanAreas(draft, (draft.scope.plan_areas ?? []).filter(entry => entry.id !== area.id)))} />
              </div>)}
              <span className={saved ? "text-muted-foreground" : "text-warning"}>
                {saved ? contours.length > 1 ? "Tracés enregistrés" : "Tracé enregistré"
                  : saveState === "saving" || saveState === "pending" ? "Enregistrement en cours…" : "Tracés non enregistrés"}
              </span>
            </div>}
            {scopeChoice === "zone" && !first && draft.scope.plan_areas?.some(area => area.document_id === source.document_id) &&
              <p className="takeoff-source-hint text-warning">Tracé à vérifier dans « Filtres, zones et exclusions ».</p>}
            {retained && !outOfDossier && <div className="takeoff-source-hint flex flex-wrap items-center gap-x-4">
              {pageField(retained)}
              {drawPage && (maxAreas ? <span>Limite de tracés atteinte.</span> :
                <Button type="button" size="sm" variant="link" className="px-0"
                  aria-label={`Tracer une zone sur ${source.document_name}`} disabled={disabled}
                  onClick={() => onDraw(source.document_id, drawPage, "include")}>Tracer une zone</Button>)}
            </div>}
            {!outOfDossier && <TakeoffPreparationSourcePreview inList projectId={projectId} documentId={source.document_id}
              key={source.source_version} areas={contours} name={source.document_name} page={targets.includes(selectedPages[version]) ? selectedPages[version] : first?.page ?? source.pages[0]} kind={source.kind}
              pageTools={canReview ? (number, reader, pdfKey) => {
                const key = viewKey(plan, number);
                const allowed = !disabled && canDraw && (!plan.pages.length || targets.includes(number))
                  && measurementPages({ ...plan, pages: [number] }).length > 0;
                return <>
                  <PreviewViewTools page={number} reader={reader} pdfKey={pdfKey}
                    showPage={(page, count) => setOpened(previous => ({ ...previous, [version]: { page, count } }))}
                    report={hint => onPreview(key, hint)}
                    onCheck={allowed ? () => setPreviewCheck(key) : undefined} />
                  {allowed && previewCheck === key && review(number, () => setPreviewCheck(undefined))}
                </>;
              } : undefined} />}
            {hint && <p className="takeoff-source-hint">{hint}</p>}
            <div className="takeoff-source-detail">
              {editable && source.saved_plan_areas?.length ? <p className="text-xs text-muted-foreground">
                Tracés conservés. Choisissez « Par zone » pour les réactiver.
              </p> : null}
              {suggestedRevision && <div className="takeoff-source-revision">
                <TriangleAlert className="size-4 shrink-0 text-warning" aria-hidden="true" />
                <span>Indice {suggestedRevision} {source.plan_identity?.revision ? "du cartouche" : "du nom de fichier"} à vérifier sur le plan</span>
                <Button type="button" size="xs" variant="outline" disabled={locked || briefUnavailable}
                  onClick={() => changeSource(source.document_id, { revision: suggestedRevision })}>
                  Confirmer l’indice {suggestedRevision}
                </Button>
              </div>}
              {(revisionReading || outOfDossier) && <fieldset disabled={locked} className="min-w-0 space-y-2">
                {revisionReading && <RevisionReadingChoice source={source} onChange={(patch) => changeSource(source.document_id, patch)} />}
                {outOfDossier && <SourceOutOfDossier source={source} onRemove={() => onChange(removePreparationSource(draft, source.document_id))} />}
              </fieldset>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
