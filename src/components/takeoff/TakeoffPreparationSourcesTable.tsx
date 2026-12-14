"use client";

import {
  changePreparationSource, getUnresolvedPlanRevisionIds, isPreparationSourceOutOfDossier, removePreparationSource, RevisionReadingChoice,
  SourceOutOfDossier, sourceRole, type PreparationSourceOption,
} from "@/components/takeoff/TakeoffPreparationFields";
import { TakeoffPreparationSourcePreview } from "@/components/takeoff/TakeoffPreparationSourcePreview";
import { OneLine } from "@/components/ui/one-line";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { readPlanFilenameRevision } from "@/lib/takeoff/plan-revision-identity";
import { categoryFromName } from "@/lib/affaires/document-triage";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import type { BriefPlanOption } from "@/lib/takeoff/brief-plan-choice";
import { describePlanPages } from "@/lib/takeoff/plan-inventory";
import { describePlanRole, planViews } from "./preparation-scope";
import { drawingMethod } from "@/lib/takeoff/drawing-view";
import { formatPageSelection } from "@/lib/takeoff/page-selection";
import { getUnresolvedRevisionReading, type TakeoffPreparation } from "@/lib/takeoff/preparation";

type Source = TakeoffPreparation["sources"][number];

const KIND_LABELS: Record<Source["kind"], string> = { plan: "Plan", dpgf: "DPGF", cctp: "CCTP", other: "Autre pièce" };
const BRIEF_READING: Record<BriefPlanOption["state"], { label: string; sign: StateSignKind }> = {
  analysed: { label: "Déjà analysé", sign: "validated" },
  in_progress: { label: "Analyse en cours", sign: "proposed" },
  not_analysed: { label: "Non analysé", sign: "manual" },
  unverified: { label: "Comparé aux lectures précédentes au lancement", sign: "proposed" },
};

export type PreparationPlanChoice = {
  relaunch: boolean;
  planIds: readonly string[];
  chosen: readonly string[];
  describe: (id: string) => string | null;
  unavailable: (id: string) => boolean;
  onChoose: (id: string, checked: boolean) => void;
};

/**
 * The pieces of the preparation as a register table, one 44px row each: whether it is read, its name on one line,
 * its revision or kind, its pages, its reading state, its preview. What a row must still settle (a revision to read,
 * a piece gone from the dossier, the role of a reference) opens as a row under it.
 */
export function TakeoffPreparationSourcesTable({ projectId, draft, onChange, availableSources, retainedIds, retainedSources, locked, planChoice, briefPlans, labelledBy }: Readonly<{
  projectId: string;
  draft: TakeoffPreparation;
  onChange: (draft: TakeoffPreparation) => void;
  availableSources: PreparationSourceOption[];
  retainedIds: ReadonlySet<string>;
  retainedSources: Source[];
  locked: boolean;
  planChoice?: PreparationPlanChoice;
  briefPlans?: BriefPlanOption[];
  labelledBy: string;
}>) {
  const availableIds = new Set(availableSources.map((source) => source.document_id));
  const unresolved = getUnresolvedPlanRevisionIds(draft);
  const changeSource = (documentId: string, patch: Partial<Source>) =>
    onChange(changePreparationSource(draft, documentId, patch, { dropAlternate: true }));

  function reading(source: Source, checked: boolean): { label: string; sign: StateSignKind } {
    if (planChoice?.planIds.includes(source.document_id)) {
      const label = planChoice.describe(source.document_id);
      if (label) return { label, sign: checked ? "validated" : "manual" };
    }
    const brief = briefPlans?.find(({ id }) => id === source.document_id);
    if (brief) return BRIEF_READING[brief.state];
    if (briefPlans && source.kind === "plan") return { label: "Indisponible pour un lancement avec le brief", sign: "manual" };
    return checked ? { label: "Retenu", sign: "validated" } : { label: "Écarté", sign: "manual" };
  }

  return <>
    <div className="takeoff-prep-table table-scroll">
    <table className="register-table" aria-labelledby={labelledBy}>
      <thead>
        <tr>
          <th scope="col"><span className="sr-only">Lire</span></th>
          <th scope="col">Pièce</th>
          <th scope="col" className="takeoff-prep-optional">Indice</th>
          <th scope="col" data-figure className="takeoff-prep-optional">Pages</th>
          <th scope="col">État</th>
          <th scope="col"><span className="sr-only">Aperçu</span></th>
        </tr>
      </thead>
      <tbody>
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
          const pageRoles = checked && plan.kind === "plan" ? describePlanPages(plan) : null;
          const views = plan.kind === "plan" ? planViews(plan) : [];
          const role = rules ? "Règlement à vérifier pour les échéances et les livrables, hors lecture du plan."
            : !checked ? null : source.kind === "plan" ? (retained ? describePlanRole(retained, draft.scope) : "Sélection à vérifier")
            : sourceRole(source.kind);
          const state = reading(source, checked);
          // The pages kept (« p. 2, 3 ») or, when all are read, how many there are (« 4 p. »).
          const pages = source.pages.length ? `p. ${formatPageSelection(source.pages)}` : source.page_count ? `${source.page_count} p.` : "—";
          return [
            <tr key={source.document_id} data-selected={checked ? "" : undefined}>
              <td className="takeoff-prep-check">
                <input type="checkbox" className="size-4" checked={checked} disabled={disabled}
                  aria-label={choice ? [source.document_name, choice.describe(source.document_id)].filter(Boolean).join(" ") : `Utiliser ${source.document_name}`}
                  onChange={(event) => {
                    if (choice) choice.onChoose(source.document_id, event.target.checked);
                    else {
                      changeSource(source.document_id, { active: event.target.checked });
                      // A plan made active joins the plans to choose: it is chosen by the same click.
                      if (planChoice && source.kind === "plan") planChoice.onChoose(source.document_id, event.target.checked);
                    }
                  }} />
              </td>
              <th scope="row" className="takeoff-prep-name"><OneLine>{source.document_name}</OneLine></th>
              <td className="takeoff-prep-optional text-muted-foreground">
                {source.kind === "plan" ? (source.revision ? `Indice ${source.revision}` : "À vérifier") : KIND_LABELS[source.kind]}
              </td>
              <td data-figure className="takeoff-prep-optional">{pages}</td>
              <td><span className="takeoff-prep-state"><StateSign kind={state.sign} /><OneLine>{state.label}</OneLine></span></td>
              <td className="takeoff-prep-actions">
                {outOfDossier ? null : <TakeoffPreparationSourcePreview projectId={projectId} documentId={source.document_id}
                  name={source.document_name} page={source.pages[0]} kind={source.kind} />}
              </td>
            </tr>,
            revisionReading || outOfDossier || role || suggestedRevision ? <tr key={`${source.document_id}-detail`} data-detail="">
              <td />
              <td colSpan={5}>
                {role && views.length ? <Disclosure className="text-xs text-muted-foreground"
                  label={`${views.length === 1 ? views[0].label : "Vues multiples"} · ${role}`}>
                  {pageRoles && (pageRoles.roles.length > 1 || pageRoles.uncertain || plan.drawing_view?.scaleSheets) &&
                    pageRoles.roles.map(text => <p key={text} className="pt-1">{text}</p>)}
                  {views.map(({ kind, label }) => <p key={kind} className="pt-1">
                    {views.length > 1 && <strong>{label} · </strong>}{drawingMethod[kind]}
                  </p>)}
                </Disclosure> : role ? <p className="text-xs text-muted-foreground">{role}</p> : null}
                {pageRoles?.uncertain && <p className="text-xs text-warning">Vérifiez les vues ambiguës et leur échelle dans le dossier avant de mesurer.</p>}
                <fieldset disabled={locked} className="takeoff-prep-detail min-w-0">
                  {suggestedRevision && <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span>{source.plan_identity?.revision ? "Cartouche" : "Nom du fichier"} · vérifiez l’indice sur le plan.</span>
                    <Button type="button" size="xs" variant="outline" disabled={locked || briefUnavailable}
                      onClick={() => changeSource(source.document_id, { revision: suggestedRevision })}>
                      Confirmer l’indice {suggestedRevision}
                    </Button>
                  </div>}
                  {revisionReading ? <RevisionReadingChoice source={source} onChange={(patch) => changeSource(source.document_id, patch)} /> : null}
                  {outOfDossier ? <SourceOutOfDossier source={source} onRemove={() => onChange(removePreparationSource(draft, source.document_id))} /> : null}
                </fieldset>
              </td>
            </tr> : null,
          ];
        })}
      </tbody>
    </table>
  </div></>;
}
