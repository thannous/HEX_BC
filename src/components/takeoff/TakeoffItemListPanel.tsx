import Link from "next/link";

import { DossierItemProposalForm } from "@/components/takeoff/DossierItemProposalForm";
import { ApplyItemTemplateDialog, ItemTemplatesUnavailable } from "@/components/takeoff/ApplyItemTemplateDialog";
import { JourneyPanel } from "@/components/journey/JourneyPage";
import { TakeoffItemListAddForm, TakeoffItemListProposalForm } from "@/components/takeoff/TakeoffItemListActions";
import {
  loadAffaireItemList,
  loadAffaireItemListSummary,
  type AffaireItemListView,
  type ItemListRevisionOmissions,
  type ItemListViewPoste as Poste,
} from "@/lib/takeoff/item-list-server";
import { itemListChangedFacts } from "@/lib/takeoff/item-list-change-facts";
import type { ItemListPrepareReason } from "@/lib/takeoff/item-list-sources-server";
import { workbookRowLabel } from "@/lib/imports/row-location";
import { PARIS_DATE_TIME_FORMAT as dateFormat } from "@/lib/format/fr";

const PAGE_SIZE = 25;
const ISSUE_LABELS = {
  missing_mapping: "Correspondance manquante",
  multiple_mappings: "Plusieurs correspondances",
  unattested_mapping: "Ligne source non retrouvée",
  invalid_quantity: "Quantité de référence à vérifier",
  ambiguous: "Nature de la ligne à préciser",
  section: "Section",
  footer: "Total ou pied de tableau",
  empty: "Sans désignation",
  header: "En-tête répété",
  unreadable_designation: "Désignation illisible",
  ignored: "Ignorée à la confirmation de l’import",
  parameters: "Paramètres du classeur",
};
/** The first changes shown at once; the others open below them, before the gesture. */
const CHANGES_SHOWN = 20;
const PREPARE_LABELS: Record<ItemListPrepareReason, string> = {
  document_without_import: "DPGF à préparer : la pièce du dossier n’est pas encore importée.",
  import_in_progress: "DPGF à préparer : l’import est en cours.",
  import_failed: "DPGF à préparer : l’import a échoué, importez de nouveau la DPGF.",
  mapping_missing: "DPGF à préparer : choisissez les colonnes de l’import.",
  mapping_draft: "DPGF à préparer : la correspondance des colonnes n’est pas validée.",
  rows_incomplete: "DPGF à préparer : les lignes de l’import sont incomplètes.",
  rows_unattested: "DPGF à préparer : des lignes de l’import n’ont pas de correspondance.",
  document_mismatch: "DPGF à préparer : l’import ne correspond plus à la pièce du dossier.",
};
const CAUSE_LABELS = { initial: "Première liste", proposal: "Révision acceptée", item_added: "Poste ajouté" };
const referenceFormat = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 6 });
type Query = Record<string, string | string[] | undefined>;

/**
 * Where to find a row in its source. A workbook imported since the sheet's own row is stored gives the row of the
 * worksheet, as Excel numbers it, then the row of the table; an older import gives the row of the table only.
 */
function sourceLocation(origin: {
  rowIndex: number | null;
  sourceRowNumber?: number | null;
  sheetRowNumber?: number | null;
  sourcePage?: number | null;
  sheetName?: string | null;
  reference?: string | null;
}, sourceFormat: string | undefined) {
  const csv = sourceFormat === "csv";
  const line = !csv && origin.sourceRowNumber
    ? sourceFormat === "xlsx"
      ? workbookRowLabel(origin.sourceRowNumber, origin.sheetRowNumber)
      : `Ligne ${origin.sourceRowNumber}`
    : origin.rowIndex === null ? "Ligne mappée"
      : `${csv ? "Enregistrement importé" : "Ligne importée"} ${origin.rowIndex + 1}`;
  return [origin.sheetName, origin.sourcePage ? `Page ${origin.sourcePage}` : null, line, origin.reference]
    .filter(Boolean).join(" · ");
}

function originText(item: Poste, list: AffaireItemListView, sourceFormat: string | undefined) {
  const { origin } = item;
  if (origin.kind === "dpgf") return sourceLocation(origin, sourceFormat);
  if (origin.kind === "dossier") return origin.evidence.map(({ name, page, indication }) => `${name} · page ${page} · ${indication}`).join(" / ");
  if (origin.kind === "template") return `Gabarit, version ${origin.version}`;
  const author = list.names[origin.addedBy];
  return `Ajouté${author ? ` par ${author}` : ""} le ${dateFormat.format(new Date(origin.addedAt))}`;
}

function sectionPath(item: Poste) {
  return item.sections.map(({ title }) => title).join(" / ");
}

/** What tells two items of the same designation apart: their section, then where they come from. */
function itemFacts(item: Poste | undefined, list: AffaireItemListView, sourceFormat: string | undefined) {
  if (!item) return "";
  return [sectionPath(item) || "Sans section", originText(item, list, sourceFormat)].filter(Boolean).join(" · ");
}

function ChangeLine({ change, sourceFormat }: { change: { kind: "added" | "removed"; item: Poste } | {
  kind: "changed"; previous: Poste; current: Poste; moved: boolean; notesChanged: boolean;
}; sourceFormat: string | undefined }) {
  if (change.kind !== "changed") {
    const where = sectionPath(change.item);
    return <li>{change.kind === "added" ? "Ajouté" : "Retiré"} : {change.item.label}{where ? ` (${where})` : ""}</li>;
  }
  const { previous, current } = change;
  const facts = itemListChangedFacts(change, { sourceFormat });
  return (
    <li>
      <span>Modifié : {previous.label === current.label ? current.label : `${previous.label} → ${current.label}`}</span>
      {facts.length > 0 && (
        <ul className="list-[circle] space-y-1 pl-6">
          {facts.map((fact) => <li key={fact}>{fact}</li>)}
        </ul>
      )}
    </li>
  );
}

function SourceLine({ list }: { list: AffaireItemListView }) {
  const { sources } = list;
  if (sources.kind === "template") {
    const { template } = sources;
    const by = template.publishedBy ? list.names[template.publishedBy] : null;
    return (
      <p className="text-sm">
        Gabarit {template.title} · version {template.version}
        {template.publishedAt
          ? ` publiée le ${dateFormat.format(new Date(template.publishedAt))}${by ? ` par ${by}` : ""}`
          : " livrée avec l’application"}
      </p>
    );
  }
  if (sources.kind === "dpgf") {
    const decisions = sources.decisions.status === "applied"
      ? "Choix de structure de la confirmation de l’import appliqués."
      : sources.decisions.status === "stale"
        ? "Les choix de structure enregistrés ne correspondent plus à l’import : confirmez de nouveau l’import pour les reprendre."
        : sources.decisions.status === "superseded"
          ? "Un chiffrage a été créé depuis l’import après sa confirmation sans enregistrer de choix de structure : les "
            + "choix enregistrés ne sont plus établis et les titres sont lus tels quels. Confirmez de nouveau l’import "
            + "pour les reprendre."
          : "Import confirmé avant l’enregistrement des choix de structure : les titres sont lus tels quels.";
    return <><p className="text-sm">DPGF · {sources.filename}</p><p className="text-sm">{decisions}</p></>;
  }
  const affaireHref = `/dashboard/affaires/${list.projectId}`;
  return (
    <p className="text-sm">
      {sources.kind === "choose"
        ? "Plusieurs DPGF dans cette affaire : gardez-en une seule pour que la liste en soit tirée."
        : PREPARE_LABELS[sources.reason]}{" "}
      <Link href={affaireHref} className="underline">Ouvrir le dossier de l’affaire</Link>
    </p>
  );
}

/** The rows a revision left out of its DPGF, from its own facts: still there once the import or its mapping is gone. */
function Omissions({ omissions, sourceFormat, label }: {
  omissions: ItemListRevisionOmissions | null; sourceFormat: string | undefined; label: string;
}) {
  if (!omissions || (!omissions.exclusions.length && !omissions.decisions)) return null;
  return (
    <details>
      <summary className="cursor-pointer text-sm">
        {label} : {omissions.exclusions.length} ligne{omissions.exclusions.length > 1 ? "s" : ""} écartée
        {omissions.exclusions.length > 1 ? "s" : ""}, {omissions.decisions} choix de structure appliqué
        {omissions.decisions > 1 ? "s" : ""}
      </summary>
      <ul className="list-disc space-y-1 pl-6 pt-2 text-sm">
        {omissions.exclusions.map((exclusion) => (
          <li key={exclusion.rowIndex}>
            {sourceLocation(exclusion, omissions.sourceFormat ?? sourceFormat)} · {ISSUE_LABELS[exclusion.reason as keyof typeof ISSUE_LABELS]
              ?? "Écartée"}
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * The affaire's item list, for any of its readers: where it comes from, the revision stored, the revision the sources
 * propose (accepted by an operator, never applied on its own) and the items. `compact` keeps one line on the takeoff
 * page of an affaire that already has an estimate, with a link to the whole list.
 */
export async function TakeoffItemListPanel({ projectId, query, planSets = [], dossierOrder = false, compact = false, pathname = `/dashboard/affaires/${projectId}/takeoff` }: {
  projectId: string; query: Query; planSets?: { id: string; name: string }[]; dossierOrder?: boolean; compact?: boolean; pathname?: string;
}) {
  if (compact && query.postes !== "liste") {
    // One line from the stored revision: the sources and the proposal are read when the whole list is opened.
    const summary = await loadAffaireItemListSummary(projectId).catch(() => null);
    return (
      <p className="text-sm">
        {summary?.originLine && <span>{summary.originLine} </span>}
        Liste des postes · {summary?.revision ? `révision ${summary.revision} · ${summary.itemCount} postes` : "non enregistrée"}{" "}
        <Link href={{ pathname, query: { ...query, postes: "liste" }, hash: "postes-a-mesurer" }} className="underline">
          Voir la liste des postes
        </Link>
      </p>
    );
  }
  const list = await loadAffaireItemList(projectId, { includePersonalTemplates: true }).catch(() => null);
  if (!list) {
    return (
      <JourneyPanel headingId="postes-a-mesurer" title="Postes à mesurer">
        <div className="journey-panel-body">
          <p className="text-sm">La liste des postes est indisponible.</p>
          <ItemTemplatesUnavailable reason="La liste des postes est indisponible : aucun gabarit ne peut être appliqué." />
        </div>
      </JourneyPanel>
    );
  }
  const prepareFromDossier = dossierOrder && list.canProposeFromPlans && list.canWrite;
  const proposal = prepareFromDossier && !list.current && list.sources.kind === "template" ? null : list.proposal;
  const items = list.current?.items ?? proposal?.items ?? [];

  const sourceFormat = list.sources.kind === "dpgf" || list.sources.kind === "prepare"
    ? list.sources.sourceFormat ?? undefined : undefined;
  const projection = list.sources.kind === "dpgf" || list.sources.kind === "prepare" ? list.sources.projection : null;
  const issueCount = projection?.issues.length ?? 0;
  const pageCount = Math.max(1, Math.ceil((items.length + issueCount) / PAGE_SIZE));
  const requestedPage = Number(query.postesPage);
  const page = Number.isSafeInteger(requestedPage) ? Math.min(pageCount, Math.max(1, requestedPage)) : 1;
  const start = (page - 1) * PAGE_SIZE;
  const end = start + PAGE_SIZE;
  const pageHref = (target: number) => ({ pathname, query: { ...query, postesPage: target }, hash: "postes-a-mesurer" });
  const expectedRevision = list.current?.revision ?? 0;
  const byId = new Map([...(list.current?.items ?? []), ...(proposal?.items ?? [])].map((item) => [item.id, item]));
  const currentById = new Map((list.current?.items ?? []).map((item) => [item.id, item]));
  const proposedById = new Map((proposal?.items ?? []).map((item) => [item.id, item]));
  // Every change of the proposal, in one list the member can open whole before accepting.
  const changes = proposal ? [
    ...proposal.added.map((item) => ({ key: `a-${item.id}`, kind: "added" as const, item })),
    ...proposal.removed.map((item) => ({ key: `r-${item.id}`, kind: "removed" as const, item })),
    ...proposal.changes.map((change) => ({ key: `c-${change.current.id}`, kind: "changed" as const, ...change })),
  ] : [];
  const sectionChoices = [...new Map((list.current?.items ?? []).filter(({ sections }) => sections.length)
    .map((item) => [sectionPath(item), { itemId: item.id, label: sectionPath(item) }])).values()];
  const preferred = planSets.find(({ id }) => id === query.dossierPlans)?.id;
  const author = list.current ? list.names[list.current.created_by] : null;

  return (
    <JourneyPanel headingId="postes-a-mesurer" title="Postes à mesurer">
      <div className="journey-panel-body space-y-4">
        {list.originLine && <p className="text-sm">{list.originLine}</p>}
        {(!list.current?.items.some(({ origin }) => origin.kind === "dossier") || !list.canProposeFromPlans)
          && (!list.current?.templateApplication || list.sources.kind !== "template") && <SourceLine list={list} />}
        {list.templateOptions !== undefined ? (
          <ApplyItemTemplateDialog projectId={projectId} options={list.templateOptions} unavailable={list.templateOptionsUnavailable}
            uiAgent={process.env.MERGEONE_UI_AGENT !== "0"} />
        ) : (
          // An agent's request to preview a template (TI-741) says why none applies here.
          <ItemTemplatesUnavailable reason={!list.canWrite
            ? "Un membre qui peut modifier la liste des postes de l’affaire peut appliquer un gabarit."
            : "Une DPGF exploitable fournit la liste des postes de cette affaire : aucun gabarit ne s’applique."} />
        )}
        {prepareFromDossier && planSets.length > 0 && (
          <DossierItemProposalForm key={`${expectedRevision}:${preferred ?? ""}`} projectId={projectId}
            planSets={planSets} initialPlanSetId={preferred} revision={expectedRevision} />
        )}
        {list.current ? (
          <p className="text-sm">
            Liste enregistrée · révision {list.current.revision} · {list.current.items.length} postes · le{" "}
            {dateFormat.format(new Date(list.current.created_at))}{author ? ` par ${author}` : ""}
          </p>
        ) : proposal ? (
          <p className="text-sm">
            {list.sources.kind === "template" ? "Gabarit indicatif de plomberie" : "Liste proposée"} · {proposal.items.length} postes,
            non enregistrée
          </p>
        ) : null}
        {list.current && (
          <Omissions omissions={list.current.omissions} sourceFormat={sourceFormat}
            label={`Révision ${list.current.revision}`} />
        )}
        {proposal && list.current && (
          <section aria-label="Révision proposée" className="space-y-2 rounded-control border p-4">
            <p className="text-sm font-medium">
              Révision proposée : {proposal.added.length} ajouté{proposal.added.length > 1 ? "s" : ""},{" "}
              {proposal.removed.length} retiré{proposal.removed.length > 1 ? "s" : ""}, {proposal.changes.length} modifié
              {proposal.changes.length > 1 ? "s" : ""}
            </p>
            <ul className="list-disc space-y-1 pl-6 text-sm">
              {changes.slice(0, CHANGES_SHOWN).map((change) => <ChangeLine key={change.key} change={change} sourceFormat={sourceFormat} />)}
            </ul>
            {changes.length > CHANGES_SHOWN && (
              <details>
                <summary className="cursor-pointer text-sm">
                  Voir les {changes.length - CHANGES_SHOWN} autres changements avant d’accepter
                </summary>
                <ul className="list-disc space-y-1 pl-6 pt-2 text-sm">
                  {changes.slice(CHANGES_SHOWN).map((change) => <ChangeLine key={change.key} change={change} sourceFormat={sourceFormat} />)}
                </ul>
              </details>
            )}
            {list.canWrite ? (
              <TakeoffItemListProposalForm
                projectId={projectId} expectedRevision={expectedRevision} digest={proposal.digest} cause="proposal"
                continuities={proposal.continuities.map((continuity) => ({ ...continuity,
                  previousLabel: byId.get(continuity.previousItemId)?.label ?? "Poste",
                  previousFacts: itemFacts(currentById.get(continuity.previousItemId), list, sourceFormat),
                  nextLabel: byId.get(continuity.nextItemId)?.label ?? "Poste",
                  nextFacts: itemFacts(proposedById.get(continuity.nextItemId), list, sourceFormat) }))}
              />
            ) : (
              <p className="text-sm text-muted-foreground">Un opérateur du métré de l’affaire peut l’accepter.</p>
            )}
          </section>
        )}
        {proposal && !list.current && list.canWrite && (
          <TakeoffItemListProposalForm projectId={projectId} expectedRevision={0} digest={proposal.digest} cause="initial"
            continuities={[]} />
        )}
        {projection && (
          <p className="text-sm text-muted-foreground">
            {projection.counts.source} lignes sources · {projection.counts.useful} postes ·{" "}
            {projection.counts.ambiguous} ambiguës · {projection.counts.missing} sans correspondance ·{" "}
            {projection.counts.omitted} hors liste
            {projection.counts.orphaned > 0 && ` · ${projection.counts.orphaned} sans ligne source`}
          </p>
        )}
        {start < items.length && (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm" aria-label="Postes à mesurer">
              <thead>
                <tr className="border-b">
                  <th scope="col" className="px-cell-x py-cell-y">Poste</th>
                  <th scope="col" className="px-cell-x py-cell-y">Section</th>
                  <th scope="col" className="px-cell-x py-cell-y">Unité</th>
                  <th scope="col" className="px-cell-x py-cell-y">Référence quantitative</th>
                  <th scope="col" className="px-cell-x py-cell-y">Origine</th>
                </tr>
              </thead>
              <tbody>
                {items.slice(start, end).map((item) => (
                  <tr key={item.id} id={`poste-${item.id}`} className="border-b align-top">
                    <th scope="row" className="px-cell-x py-cell-y font-medium">{item.label}</th>
                    <td className="px-cell-x py-cell-y">{sectionPath(item) || "—"}</td>
                    <td className="px-cell-x py-cell-y">{item.expectedUnit ?? "À préciser"}</td>
                    <td className="px-cell-x py-cell-y">
                      {item.referenceQuantity === null ? "—" : referenceFormat.format(item.referenceQuantity)}
                    </td>
                    <td className="px-cell-x py-cell-y">{originText(item, list, sourceFormat)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {projection && issueCount > 0 && end > items.length && (
          <details>
            <summary className="cursor-pointer text-sm font-medium">Détail de la lecture des lignes sources</summary>
            <ul className="list-disc space-y-1 pl-6 pt-2 text-sm">
              {projection.issues.slice(Math.max(0, start - items.length), end - items.length).map((issue) => (
                <li key={`${issue.rawRowId}:${issue.mappedRowId}:${issue.reason}`}>
                  {issue.title || sourceLocation(issue, sourceFormat)}{" · "}{ISSUE_LABELS[issue.reason]}
                </li>
              ))}
            </ul>
          </details>
        )}
        {pageCount > 1 && (
          <nav aria-label="Pagination de la liste des postes" className="flex flex-wrap items-center gap-4 text-sm">
            <span>Page {page} sur {pageCount}</span>
            {page > 1 && <Link href={pageHref(page - 1)} prefetch={false} className="underline">Page précédente</Link>}
            {page < pageCount && <Link href={pageHref(page + 1)} prefetch={false} className="underline">Page suivante</Link>}
          </nav>
        )}
        {list.canWrite && (
          <details>
            <summary className="cursor-pointer text-sm font-medium">Ajouter un poste</summary>
            <div className="pt-4">
              <TakeoffItemListAddForm projectId={projectId} expectedRevision={expectedRevision} sections={sectionChoices} />
            </div>
          </details>
        )}
        {(list.history.length > 0 || list.continuities.length > 0) && (
          <details>
            <summary className="cursor-pointer text-sm font-medium">Historique de la liste</summary>
            <ul className="list-disc space-y-1 pl-6 pt-2 text-sm">
              {list.history.map((revision) => (
                <li key={revision.id}>
                  Révision {revision.revision} · {CAUSE_LABELS[revision.cause]} · {revision.item_count} postes · le{" "}
                  {dateFormat.format(new Date(revision.created_at))}
                  {list.names[revision.created_by] ? ` par ${list.names[revision.created_by]}` : ""}
                  {revision.templateApplication && <p>
                    {revision.templateApplication.kind === "personal" ? "Gabarit personnel" : "Gabarit de l’entreprise"}
                    {" · "}{revision.templateApplication.title} · version {revision.templateApplication.version}
                  </p>}
                  <Omissions omissions={revision.omissions} sourceFormat={sourceFormat}
                    label={`Ce que la révision ${revision.revision} a écarté`} />
                </li>
              ))}
              {list.continuities.map((continuity) => (
                <li key={continuity.source_key}>
                  Rapprochement confirmé en révision {continuity.accepted_in_revision} :{" "}
                  {byId.get(continuity.item_id)?.label ?? "poste retiré depuis"}
                  {list.names[continuity.accepted_by] ? ` par ${list.names[continuity.accepted_by]}` : ""}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </JourneyPanel>
  );
}
