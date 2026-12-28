"use client";

import { ArrowRight, Check, ChevronRight, Layers, ScanLine } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { HAND_ANALYSIS_REFUSALS } from "@/lib/takeoff/hand-analysis-contracts";
import { formatPageSelection } from "@/lib/takeoff/page-selection";
import { canDrawPlan, changePlanScope, planScopeChoice } from "@/lib/takeoff/plan-scope";
import { measurementPages } from "@/lib/takeoff/scope-restrictions";
import { plural } from "@/lib/text/plural";
import { planLabel } from "./preparation-plan-list";
import { DirectItemList, DirectReading } from "./DirectPreparationSheets";
import { DirectPlanPreview } from "./DirectPlanPreview";
import type { TakeoffPageTarget, TakeoffPreparationPageProps } from "./TakeoffPreparationPage";
import styles from "./DirectPreparation.module.css";

type Props = Pick<TakeoffPreparationPageProps, "draft" | "itemList" | "projectId" | "onChange" | "locked" | "saveState" | "pageEntries"> & {
  access: NonNullable<TakeoffPreparationPageProps["direct"]>;
  details: (target: TakeoffPageTarget, id?: string) => void; issueTarget: TakeoffPageTarget;
  draw: (page: number) => void;
  replacesCalibration: (id: string, page: number) => boolean;
  filterLabel: string; readingLabel: string; points: number; scales: number;
};

export function DirectPreparation({ projectId, draft, access, itemList, onChange, locked, details, draw, replacesCalibration,
  saveState, pageEntries, issueTarget, filterLabel, readingLabel, points, scales }: Props) {
  const { choices, selected, resume, confirm, busy, error, issue, unavailable } = access;
  const { scope } = draft;
  const router = useRouter();
  const id = selected.document_id;
  const areas = scope.plan_areas?.filter(area => area.document_id === id) ?? [];
  const pages = measurementPages(selected);
  const page = pages.includes(access.page) ? access.page : areas.find(area => pages.includes(area.page))?.page ?? pages[0];
  const scopeChoice = planScopeChoice(selected, scope);
  const scopeId = useId();
  const [sheet, show] = useState<"items" | "ai" | null>(null);
  const close = () => show(null);
  const current = itemList?.current;
  const noList = !resume && ((itemList && !current?.revision) || unavailable === HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NO_LIST);
  const refused = Object.keys(pageEntries)[0];
  const pending = saveState === "saving" || (saveState === "pending" && !confirm) || (!resume && access.itemListReading);
  const stop = refused || saveState === "error" || issue || unavailable || noList;
  const hold = error ?? (refused ? "Corrigez les pages avant de continuer." : noList ? "Enregistrez une liste commune pour mesurer à la main."
    : unavailable ?? issue?.message);
  const go = (target: TakeoffPageTarget, documentId?: string) => { close(); details(target, documentId); };
  const labels = choices.map(planLabel);
  const name = planLabel(selected);
  const canDraw = canDrawPlan(selected);
  const pageSummary = selected.pages.length > 1 ? `Pages retenues · ${formatPageSelection(selected.pages)}` : "";
  const context = [scope.instruction?.text, filterLabel, pageSummary,
    ...areas.map(area => `${area.mode === "exclude" ? "Exclure" : "Mesurer"} ${area.label} (p. ${area.page})`)].filter(Boolean);
  return <>
    <div className={styles.row}>
      <Button type="button" variant="link" size="sm" className="min-h-11" disabled={busy} onClick={() => go("plans")}>
        Plans et pièces du dossier <ChevronRight aria-hidden />
      </Button>
      <Button type="button" variant="outline" className={styles.shortcut} disabled={busy} onClick={() => show("items")}>
        <Layers aria-hidden size={20} />
        <span>{current ? `${plural(current.itemCount, "poste", "postes")} de l’affaire` : "Postes de l’affaire"}
          <small>{current ? `${current.origin}${!current.revision ? " · À enregistrer" : ""}` : "Choisir ou préparer la liste"}</small>
        </span><ChevronRight aria-hidden size={16} />
      </Button>
    </div>
    <div className={styles.board}>
      <DirectPlanPreview page={page} select={access.selectPage} key={`${id}:${selected.source_version}`} projectId={projectId} plan={selected} areas={areas}
        replacesCalibration={replacesCalibration} details={() => go("scale")} />
      <section className={styles.sidebar} aria-label="Préparation par plan">
        <fieldset disabled={locked} className="min-w-0">
          <legend className={styles.title}>Plan à mesurer</legend>
          <div className={styles.cards}>
            {choices.map((plan, index) => {
              const { level, title, number } = labels[index];
              const code = level && labels.filter(other => other.level === level).length === 1 ? level : number || title;
              const status = access.offeredById.get(plan.document_id);
              return <label key={plan.document_id} title={plan.document_name}>
                <input type="radio" name={scopeId} checked={id === plan.document_id} aria-label={plan.document_name}
                  onChange={() => access.pick(plan.document_id)} className="sr-only" />
                <span>{code}</span>
                <i aria-hidden>{id === plan.document_id && <Check size={14} />}</i>
                <small>{status?.state === "analysed" ? "À reprendre" : status?.state === "open" ? "Confirmé" : "À commencer"}</small>
              </label>;
            })}
          </div>
        </fieldset>
        <div className={styles.scope}>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={scopeId} className="font-semibold">Périmètre</label>
            <Button type="button" variant="link" size="sm" className="min-h-10" disabled={busy} onClick={() => go("scope")}>
              Filtres et exclusions
            </Button>
          </div>
          <NativeSelect id={scopeId} size="lg" disabled={locked || resume || !canDraw} value={scopeChoice} onChange={event => {
            const zone = event.target.value === "zone";
            if (zone && !selected.saved_plan_areas?.length) draw(page);
            else onChange(changePlanScope(draft, id, zone ? "zone" : "whole"));
          }}>
            <option value="whole">{selected.pages.length ? selected.pages.length === 1 ? `Page ${selected.pages[0]} en entier` : "Pages retenues en entier" : "Plan entier"}</option>
            {canDraw && <option value="zone">{areas.length ? "Zones et exclusions" : selected.saved_plan_areas?.length
              ? "Rétablir les tracés" : "Délimiter une zone sur le plan"}</option>}
          </NativeSelect>
          {context.length > 0 && <p className="mt-2 text-sm text-muted-foreground wrap-anywhere">{context.join(" · ")}</p>}
          {resume && <p className="mt-2 text-sm text-muted-foreground">La reprise conserve le périmètre du relevé existant.</p>}
          {!!scales && <Button type="button" variant="link" size="sm" onClick={() => go("plans", id)}>{plural(scales, "page à vérifier", "pages à vérifier")}</Button>}
          {!!points && <Button type="button" variant="link" size="sm" onClick={() => go("questions")}>{plural(points, "point à préciser", "points à préciser")}</Button>}
        </div>
        <div className={styles.entry}>
          {hold && <p role="alert" className="mb-2 text-sm text-warning wrap-anywhere">{hold}</p>}
          {refused || noList || issue ? <Button type="button" variant="outline" className="w-full" disabled={locked}
            onClick={() => refused ? go("pages", refused) : noList ? show("items") : go(issueTarget, issue?.source_document_id ?? undefined)}>
            {noList && !refused ? "Choisir la liste des postes" : "Vérifier la préparation"} <ArrowRight aria-hidden />
          </Button> : <Button type="button" disabled={locked || pending || Boolean(stop)} loading={busy} size="xl"
            onClick={() => { access.setReviewedLaunch(false); void access.enter(page, href => router.push(href)); }} className={`${styles.primary} h-auto min-h-12 w-full whitespace-normal py-2`}>
            {busy ? "Ouverture de l’atelier…" : resume ? "Reprendre dans l’atelier" : confirm ? "Confirmer et ouvrir l’atelier" : "Ouvrir l’atelier"}
            {!busy && <ArrowRight aria-hidden />}
          </Button>}
          <small>{resume ? "Retrouvez vos pointages sans modifier les mesures." : "Tous les outils manuels sont disponibles sans IA. Choisissez vos postes dans l’atelier."}</small>
        </div>
        <Button type="button" variant="ghost" className={styles.ai} onClick={() => show("ai")} disabled={locked}>
          <ScanLine aria-hidden size={21} />
          <span>Lecture IA <em>Facultative</em><small>Définir les éléments à rechercher.</small></span><ChevronRight size={16} aria-hidden />
        </Button>
      </section>
    </div>
    <Sheet open={sheet !== null} onOpenChange={open => { if (!open) close(); }}>
      <SheetContent className={styles.drawer}>
        {sheet === "items" ? <DirectItemList projectId={projectId} state={itemList} manage={() => go("postes")} />
          : sheet === "ai" && <DirectReading draft={draft} itemList={itemList} disabled={locked || access.itemListReading}
            scope={readingLabel || name.title} close={close} apply={(next, advanced) => {
              if (next !== draft) onChange(next);
              access.setReviewedLaunch(false);
              go(advanced ? "quantities" : "launch");
            }} />}
      </SheetContent>
    </Sheet>
  </>;
}
