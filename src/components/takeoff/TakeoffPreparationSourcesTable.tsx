"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowDownAZ, ArrowUp, ArrowUpDown, ChevronDown, ChevronRight, CopyCheck, CircleAlert, CircleCheck, FileText, Search, SlidersHorizontal, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { StateSign } from "@/components/ui/state-sign";
import { categoryFromName } from "@/lib/affaires/document-triage";
import { PLAN_SELECTION_LIMIT } from "@/lib/takeoff/plan-selection-limit";
import { changePlanScope, type PlanScopeChoice } from "@/lib/takeoff/plan-scope";
import { measurementPages } from "@/lib/takeoff/scope-restrictions";
import { foldText } from "@/lib/text/fold";
import { plural } from "@/lib/text/plural";
import { changePreparationSource, removePreparationSource, SourceOutOfDossier, sourceRole } from "./TakeoffPreparationFields";
import { TakeoffPreparationSourcePreview } from "./TakeoffPreparationSourcePreview";
import { BriefDocumentFraming } from "./BriefDocumentFraming";
import { ControlStatus, PlanReading, RevisionControl } from "./PlanReading";
import { TakeoffPlanReview, reviewPosition, type ReviewPosition } from "./TakeoffPlanReview";
import { comparePlans, planRows, type PlanOrder, type PlanRow, type SourcesProps } from "./preparation-plan-list";
import "./takeoff-plan-review.css";

export type { PreparationPlanChoice } from "./preparation-plan-list";
const filters = ["Tous les plans", "Retenus", "À vérifier", "Ignorés", "Vérifiés"] as const;
type Filter = typeof filters[number];
type Session = { position: ReviewPosition; ids: string[]; issuesOnly: boolean };

// Reopening confirmations is part of a role change. It must not invalidate Undo, nor may Undo confirm a launch.
function undoKey(draft: SourcesProps["draft"], chosen?: readonly string[]) {
  return JSON.stringify([draft, chosen?.slice().sort()], (key, value) => key === "confirmed" ? false : value);
}

export function TakeoffPreparationSourcesTable(props: SourcesProps) {
  const { projectId, draft, onChange, planChoice, locked } = props;
  const [query, search] = useState("");
  const [filtersOpen, showFilters] = useState(false);
  const [filter, setFilter] = useState<Filter>("Tous les plans");
  const [sort, setSort] = useState<PlanOrder>("ascending");
  const LevelIcon = sort === "ascending" ? ArrowUp : sort === "descending" ? ArrowDown : ArrowUpDown;
  const levelAction = sort === "ascending" ? "Niveau - Trier du toit au sous-sol" : "Niveau - Trier du sous-sol au toit";
  const [session, review] = useState<Session | null>(null);
  const [reviewed, verify] = useState(new Map<string, string>());
  const [undo, remember] = useState<{ before: typeof draft; after: string; restore?: () => void; ids: string[] }>();
  const [batch, setBatch] = useState<Set<string> | null>(null);
  const register = useRef<HTMLDivElement>(null);
  const [menu, showMenu] = useState(false);
  const [lastFocus, setLastFocus] = useState(props.focusPlan);
  if (lastFocus !== props.focusPlan) {
    setLastFocus(props.focusPlan);
    search("");
    setFilter("Tous les plans");
    setBatch(null);
  }
  const rows = planRows(props, reviewed);
  const plans = rows.filter(row => row.isPlan).sort(comparePlans(sort));
  const retained = plans.filter(row => row.checked);
  const issues = retained.filter(row => row.issue);
  const verified = retained.filter(row => row.verified);
  const focusIssues = issues.length > 0 && (filter === "À vérifier" ||
    (filter === "Tous les plans" && retained.some(row => row.dossierValidated && row.typeValidated && !row.issue)));
  const candidates = filter === "Vérifiés" ? verified : filter === "Retenus" ? retained
    : filter === "À vérifier" ? issues : filter === "Ignorés" ? plans.filter(row => !row.checked) : plans;
  const visible = candidates.filter(row => foldText([row.source.document_name, row.level, row.number].join(" ")).includes(foldText(query.trim())));
  const selectable = visible.filter(row => row.editable && !row.disabled);
  // Picking rows is local to the toolbar. Nothing reaches the saved draft until a role is applied.
  const checked = selectable.filter(row => batch?.has(row.id));
  const all = !!checked.length && checked.length === selectable.length;
  const queue = session?.ids.flatMap(id => rows.filter(row => row.id === id && row.pdf)) ?? [];
  const current = queue.find(row => row.id === session?.position.id);
  const count = draft.scope.plan_areas?.length ?? 0;
  const target = props.focusPlan;
  useEffect(() => {
    if (!target) return;
    const element = Array.from(register.current?.querySelectorAll<HTMLElement>("[data-plan-row]") ?? [])
      .find(node => node.dataset.planRow === target.id);
    element?.focus({ preventScroll: true });
    element?.scrollIntoView?.({ block: "center" });
  }, [target]);
  function start(issuesOnly: boolean, position?: ReviewPosition) {
    showMenu(false);
    const list = (issuesOnly ? issues : retained).filter(row => row.pdf);
    const ids = list.map(row => row.id);
    if (position && !ids.includes(position.id)) ids.unshift(position.id);
    if (!ids.length) return;
    review({ position: position ?? reviewPosition(list[0], issuesOnly), ids, issuesOnly });
  }

  function apply(targets: PlanRow[], value: PlanScopeChoice | "restore", bulk = false) {
    let next = draft;
    const ids: string[] = [];
    for (const row of targets) {
      if (row.disabled || !row.editable) continue;
      const scope = value === "restore" ? row.source.plan_scope : value;
      if (scope === "whole" && !row.canMeasure) continue;
      if (!(row.choice && (value === "restore" || value === "excluded"))) {
        const updated = scope ? changePlanScope(next, row.id, scope) : changePreparationSource(next, row.id, { active: true });
        if (updated === next) continue;
        next = updated;
      }
      ids.push(row.id);
    }
    if (bulk) setBatch(null);
    if (next !== draft) onChange(next);
    const changed = targets.filter(row => ids.includes(row.id) && row.checked !== (value !== "excluded"));
    if (changed.length) planChoice?.onChoose(changed.map(row => row.id), value !== "excluded");
    const selected = planChoice && new Set(planChoice.chosen);
    for (const row of changed) {
      if (value === "excluded") selected?.delete(row.id);
      else selected?.add(row.id);
    }
    remember(bulk && ids.length ? { before: draft, after: undoKey(next, selected && [...selected]), ids,
      restore: changed.length ? planChoice?.restoreChoices : undefined } : undefined);
  }
  function select(row: PlanRow, value: PlanScopeChoice, inReview = false) {
    apply([row], value);
    if (value === "zone" && !inReview && !row.contours.length && !row.source.saved_plan_areas?.length) {
      const [page] = measurementPages({ ...row.plan, plan_scope: "zone" });
      if (page) start(false, { id: row.id, page, tool: "scope", draw: true });
    }
  }
  function checkbox(row: PlanRow) {
    const { source, checked, choice, id } = row;
    return <input type="checkbox" className="size-4" checked={checked} disabled={row.disabled}
      aria-label={choice ? [source.document_name, choice.describe(id)].filter(Boolean).join(" ") : "Utiliser " + source.document_name}
      onChange={event => {
        if (row.editable) apply([row], event.target.checked ? "restore" : "excluded");
        else if (choice) choice.onChoose([id], event.target.checked);
        else {
          onChange(changePreparationSource(draft, id, { active: event.target.checked }, { dropAlternate: true }));
          if (planChoice && row.isPlan) planChoice.onChoose([id], event.target.checked);
        }
      }} />;
  }
  function batchCheckbox(row: PlanRow) {
    return <input type="checkbox" className="size-4" aria-label={`Sélectionner ${row.source.document_name} pour le lot`}
      checked={batch?.has(row.id) ?? false} disabled={row.disabled || !row.editable}
      onChange={event => {
        const picked = new Set(batch);
        if (event.target.checked) picked.add(row.id);
        else picked.delete(row.id);
        setBatch(picked);
      }} />;
  }
  const quickFilter = (value: Filter) => { setFilter(filter === value ? "Tous les plans" : value); search(""); };
  const displayed = [...visible, ...rows.filter(row => !row.isPlan)];
  function list(proposal?: (id: string) => ReactNode) {
    return <ul className="takeoff-source-list" aria-labelledby={props.labelledBy}>
      {displayed.map(row => {
        const { plan, source, id, choice, history, retained, isPlan } = row;
        const showHistory = history && (choice?.relaunch || row.state !== "not_analysed");
        const label = source.document_name;
        const first = row.contours[0]?.page ?? row.pages[0];
        return <li key={id} className="takeoff-source" data-plan-row={id} tabIndex={-1}
          aria-label={showHistory ? `${label} ${history}` : label} data-selected={row.checked}>
          <div className="plan-register-row">
            {!isPlan || !row.editable ? checkbox(row) : batch ? batchCheckbox(row) : <span />}
            <span className="plan-level" title={row.level}>{row.level || "-"}</span>
            <div className="min-w-0">
              {row.pdf ? <Button variant="ghost" size="sm" className="plan-register-name" type="button" title={label} aria-label={`Voir le plan ${label} - page ${first}`}
                onClick={() => start(false, reviewPosition(row))}><FileText /><span>{row.title}</span></Button> : <strong>{label}</strong>}
              {showHistory && <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <StateSign kind={row.state === "failed" ? "blocking" : row.state === "analysed" ? "validated" : row.state === "not_analysed" ? "manual" : "proposed"} />
                <span>{history === "Échec" ? "Dernière lecture en échec" : history}</span></span>}
            </div>
            <span className="plan-number" title={row.number}>{row.number || "-"}</span>
            {isPlan ? <PlanReading row={row} compact count={count} onSelect={value => select(row, value)} /> : <span>{sourceRole(source)}</span>}
            <Button variant="ghost" size="sm" type="button" className="plan-scale" disabled={!row.pdf || !row.checked || !row.canDraw}
              aria-label={"Échelle de " + label} onClick={() => start(false, { id, page: measurementPages(plan)[0] ?? first, tool: "scale" })}>{row.scale || "-"}</Button>
            {row.pdf ? <>
              <Button variant="ghost" size="sm" type="button" className="plan-control" onClick={() => start(false, row.issue ? reviewPosition(row, true) : { id, page: first, tool: "checks" })}>
                <ControlStatus row={row} />
              </Button>
              <Button variant="ghost" size="sm" type="button" className="plan-forward" aria-label={"Préparer " + label}
                onClick={() => start(false, reviewPosition(row))}><ChevronRight /></Button>
            </> : !row.missing && <TakeoffPreparationSourcePreview inList projectId={projectId} documentId={id} name={label} kind={source.kind} />}
          </div>
          {proposal?.(id)}
          {retained && !row.missing && props.pageField(retained)}
          {row.checked && row.editable && retained && <fieldset disabled={row.disabled} className="min-w-0 empty:hidden">
            {props.pageTriage?.(retained)}
          </fieldset>}
          {source.kind === "other" && categoryFromName(label) === "reglement" && <p>Règlement à vérifier pour les échéances et les livrables, hors lecture du plan.</p>}
          {(row.conflict || !row.pdf) && <RevisionControl row={row} props={props} />}
          {row.missing && <fieldset disabled={locked}><SourceOutOfDossier source={source} onRemove={() => onChange(removePreparationSource(draft, id))} /></fieldset>}
        </li>;
      })}
    </ul>;
  }
  return <div ref={register} className="plan-register">
    {!!plans.length && <>
      <div className="plan-register-toolbar" data-filters={filtersOpen}>
        <strong>{plural(retained.length, "plan retenu", "plans retenus")} <small>/ {PLAN_SELECTION_LIMIT}</small></strong>
        <Button type="button" className="plan-filter-toggle" variant="outline" size="sm" aria-expanded={filtersOpen}
          aria-label="Recherche et filtres des plans" onClick={() => showFilters(!filtersOpen)}>
          <SlidersHorizontal />{query || filter !== "Tous les plans" ? "Filtré" : "Filtres"}
        </Button>
        {(verified.length > 0 || filter === "Vérifiés") && <Button type="button" size="sm" variant="ghost" className="text-success" title="Plans vérifiés pendant cette session" aria-pressed={filter === "Vérifiés"}
          onClick={() => quickFilter("Vérifiés")}><CircleCheck />{plural(verified.length, "vérifié", "vérifiés")}</Button>}
        <Button type="button" size="sm" variant="ghost" className="text-warning" aria-pressed={filter === "À vérifier"}
          onClick={() => quickFilter("À vérifier")}><CircleAlert />{issues.length} à vérifier</Button>
        <label className="relative ml-auto">
          <Search className="absolute left-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" className="pl-8" aria-label="Rechercher un plan" placeholder="Rechercher…" value={query} onChange={e => search(e.target.value)} />
        </label>
        <NativeSelect wrapperClassName="w-auto" aria-label="Filtrer les plans" value={filter} onChange={e => setFilter(e.target.value as Filter)}>
          {filters.map(value => <option key={value}>{value}</option>)}
        </NativeSelect>
        <Button type="button" size="sm" variant="outline" className="plan-batch" aria-pressed={!!batch}
          disabled={!batch && !selectable.length} onClick={() => setBatch(batch ? null : new Set())}>
          <CopyCheck />{batch ? "Fermer le lot" : "En lot"}
        </Button>
        <div className="plan-review-start" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) showMenu(false); }}
          onKeyDown={event => { if (event.key === "Escape") showMenu(false); }}>
          <Button type="button" disabled={!retained.some(r => r.pdf)} onClick={() => start(focusIssues)}>
            {focusIssues ? "Vérifier " + plural(issues.length, "plan", "plans") : "Passer en revue"}
          </Button>
          <Button type="button" aria-label="Choisir le parcours de revue" aria-expanded={menu} onClick={() => showMenu(!menu)}><ChevronDown /></Button>
          {menu && <div>
            <Button type="button" variant="ghost" disabled={!retained.some(r => r.pdf)} onClick={() => start(false)}>Plans retenus</Button>
            <Button type="button" variant="ghost" disabled={!issues.length} onClick={() => start(true)}>À vérifier uniquement</Button>
          </div>}
        </div>
      </div>
      {batch && <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle bg-surface-subtle px-4 py-2 text-sm">
        <span className="min-w-0 flex-1 basis-52">{plural(checked.length, "plan sélectionné", "plans sélectionnés")}</span>
        <NativeSelect size="sm" wrapperClassName="w-auto max-w-full" aria-label="Lecture des plans du lot" value="" disabled={!checked.length}
          onChange={event => apply(checked, event.target.value as PlanScopeChoice | "restore", true)}>
          <option value="" disabled>Appliquer un rôle</option>
          <option value="restore">Retenir avec les réglages existants</option>
          <option value="whole" disabled={checked.some(row => !row.canMeasure)}>Plan entier</option>
          <option value="reference">Référence</option>
          <option value="excluded">Ignorer</option>
        </NativeSelect>
      </div>}
      <div className="plan-register-head">
        {batch ? <input type="checkbox" className="size-4" aria-label="Sélectionner tous les plans affichés" checked={all}
          ref={node => { if (node) node.indeterminate = !!checked.length && !all; }}
          disabled={!selectable.length} onChange={() => setBatch(new Set(all ? [] : selectable.map(row => row.id)))} /> : <span />}
        <div className="plan-sort">
          <Button variant="ghost" size="sm" type="button" title={levelAction} aria-label={levelAction}
            aria-pressed={sort === "ascending" || sort === "descending"} onClick={() => setSort(sort === "ascending" ? "descending" : "ascending")}>
            Niveau <LevelIcon aria-hidden />
          </Button>
          <Button variant="ghost" size="sm" type="button" aria-label="Trier par nom de plan" aria-pressed={sort === "name"}
            onClick={() => setSort(sort === "name" ? "original" : "name")}>Plan <ArrowDownAZ aria-hidden /></Button>
        </div>
        <span className="plan-number">N° de plan</span>
        <span>Lecture</span>
        <span className="plan-scale">Échelle</span><span className="plan-control">Contrôle</span>
      </div>
      {undo && !locked && undo.after === undoKey(draft, planChoice?.chosen) && <div className="flex items-center justify-between bg-surface-subtle px-4 text-sm" role="status">
        {plural(undo.ids.length, "plan modifié", "plans modifiés")}
        <Button type="button" size="sm" variant="link" onClick={() => {
          if (undo.before !== draft) onChange({ ...undo.before, scope: { ...undo.before.scope, confirmed: false },
            sources: undo.before.sources.map(source => ({ ...source, confirmed: false })) });
          undo.restore?.();
          remember(undefined);
        }}><Undo2 />Annuler</Button>
      </div>}
      {!visible.length && <p role="status" className="p-4 text-sm">Aucun plan ne correspond. <Button type="button" variant="link"
        onClick={() => { search(""); setFilter("Tous les plans"); }}>Tout afficher</Button></p>}
    </>}
    {props.framing ? <BriefDocumentFraming options={props.framing} visible={new Set(displayed.map(row => row.id))}>
      {list}
    </BriefDocumentFraming> : list()}
    {session && current && <TakeoffPlanReview key={JSON.stringify([current.id, current.plan.source_version, session.position.page])}
      props={props} row={current} queue={queue} position={session.position} issuesOnly={session.issuesOnly}
      canFilter={!!issues.length} onFilter={only => start(only)} onMove={position => review(position ? { ...session, position } : null)}
      onVerify={() => verify(new Map(reviewed).set(current.id, current.stamp))} onSelect={value => select(current, value, true)} />}
  </div>;
}
