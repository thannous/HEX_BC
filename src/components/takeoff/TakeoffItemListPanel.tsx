import Link from "next/link";
import type { ReactNode } from "react";

import { ApplyItemTemplateDialog, ItemTemplatesUnavailable } from "@/components/takeoff/ApplyItemTemplateDialog";
import { TakeoffItemListProposalForm } from "@/components/takeoff/TakeoffItemListActions";
import { ItemListToolButtons, ItemListTools, ItemListToolSections } from "@/components/takeoff/TakeoffItemListPanelTools";
import { ClaimTakeoffPageStep } from "@/components/takeoff/TakeoffActivityCenterStep";
import { UiText } from "@/components/i18n/ui-copy";
import { Disclosure } from "@/components/ui/disclosure";
import { OneLine } from "@/components/ui/one-line";
import { registerColumnTells } from "@/components/ui/register-columns";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { RevealOnHash } from "@/components/ui/reveal-on-hash";
import { affaireSectionHref } from "@/lib/affaires/sections";
import { StateSign } from "@/components/ui/state-sign";
import {
  loadAffaireItemList,
  type AffaireItemListView,
  type ItemListRevisionOmissions,
  type ItemListViewPoste as Poste,
} from "@/lib/takeoff/item-list-server";
import { itemListChangedFacts, itemListTemplateReferenceChange } from "@/lib/takeoff/item-list-change-facts";
import type { ItemListPrepareReason } from "@/lib/takeoff/item-list-sources-server";
import { formatItemCount } from "@/lib/takeoff/item-table-labels";
import { workbookRowLabel } from "@/lib/imports/row-location";
import { PARIS_DATE_TIME_FORMAT as dateFormat } from "@/lib/format/fr";

import "./takeoff-item-list-panel.css";

/** The card's anchor: links to the list (« Voir la liste des postes », the analysis's « Préparer la liste des postes »). */
const CARD_ID = "postes-a-mesurer";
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

const plural = (count: number, one: string, many: string) => `${count} ${count > 1 ? many : one}`;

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
  // A template line's code in the costing bible follows its version, as a DPGF row's reference follows its row.
  if (origin.kind === "template") return [`Gabarit, version ${origin.version}`, origin.reference].filter(Boolean).join(" · ");
  const author = list.names[origin.addedBy];
  return `Ajouté${author ? ` par ${author}` : ""} le ${dateFormat.format(new Date(origin.addedAt))}`;
}

/**
 * The origin cell, in the words of the list (originText). An item added by hand has no source: the kit's manual sign
 * stands beside its « Ajouté … ». The others only say where the item comes from, muted.
 */
function OriginCell({ item, list, sourceFormat }: { item: Poste; list: AffaireItemListView; sourceFormat: string | undefined }) {
  const text = originText(item, list, sourceFormat);
  if (item.origin.kind === "manual") {
    return (
      <span className="flex min-w-0 items-center gap-2">
        <StateSign kind="manual" /><OneLine className="takeoff-item-list-origin">{text}</OneLine>
      </span>
    );
  }
  return <OneLine className="takeoff-item-list-origin text-muted-foreground">{text}</OneLine>;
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
  const bible = itemListTemplateReferenceChange(change);
  return (
    <li>
      <span>Modifié : {previous.label === current.label ? current.label : `${previous.label} → ${current.label}`}</span>
      {(facts.length > 0 || bible) && (
        <ul className="list-[circle] space-y-1 pl-6">
          {facts.map((fact) => <li key={fact}>{fact}</li>)}
          {bible && <li>
            <UiText values={{ before: bible.before ?? "", after: bible.after ?? "" }} value={bible.before && bible.after
              ? "Référence : {before} → {after}" : bible.after ? "Référence ajoutée : {after}" : "Référence retirée : {before}"} />
          </li>}
        </ul>
      )}
    </li>
  );
}

/** Where the list comes from, as its parts: each a sentence of its own, read on one muted line. */
function sourceParts(list: AffaireItemListView): ReactNode[] {
  const { sources } = list;
  if (sources.kind === "template") {
    const { template } = sources;
    const by = template.publishedBy ? list.names[template.publishedBy] : null;
    return [`Gabarit ${template.title} · version ${template.version}${template.publishedAt
      ? ` publiée le ${dateFormat.format(new Date(template.publishedAt))}${by ? ` par ${by}` : ""}`
      : " livrée avec l’application"}`];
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
    return [`DPGF · ${sources.filename}`, decisions];
  }
  return [
    <>
      {sources.kind === "choose"
        ? "Plusieurs DPGF dans cette affaire : gardez-en une seule pour que la liste en soit tirée."
        : PREPARE_LABELS[sources.reason]}{" "}
      <Link href={affaireSectionHref(list.projectId, "dossier")} className="text-foreground underline underline-offset-2">
        Ouvrir le dossier de l’affaire
      </Link>
    </>,
  ];
}

/** The rows a revision left out of its DPGF, from its own facts: still there once the import or its mapping is gone. */
function Omissions({ omissions, sourceFormat, label }: {
  omissions: ItemListRevisionOmissions | null; sourceFormat: string | undefined; label: string;
}) {
  if (!omissions || (!omissions.exclusions.length && !omissions.decisions)) return null;
  return (
    <Disclosure
      label={`${label} : ${plural(omissions.exclusions.length, "ligne écartée", "lignes écartées")}, ${plural(omissions.decisions,
        "choix de structure appliqué", "choix de structure appliqués")}`}>
      <ul className="list-disc space-y-1 pl-6 text-sm">
        {omissions.exclusions.map((exclusion) => (
          <li key={exclusion.rowIndex}>
            {sourceLocation(exclusion, omissions.sourceFormat ?? sourceFormat)} · {ISSUE_LABELS[exclusion.reason as keyof typeof ISSUE_LABELS]
              ?? "Écartée"}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

/**
 * The affaire's item list, for any of its readers, as a card of the synthèse register: its revision and count beside
 * the title, where it comes from and who saved it, the list's actions at the title's end (their forms open in place),
 * the revision the sources propose (accepted by an operator, never applied on its own) and the items. On the takeoff
 * page of an affaire that already has an estimate, the table of items says where the list comes from and opens this card
 * on demand, brought into view by its address.
 *
 * The ink is the page's next step. With a saved list, every action here is in outline: the next step is the reading's.
 * Without one, the action that creates it is: proposing the items from the plans, open in place, whenever the plans can
 * propose (no usable DPGF: the list comes from the plans, and a template applies beside it in outline), else recording
 * the list the sources propose — one of them, never both. A form's own confirm (« Ajouter le poste ») stays in outline.
 * The card then tells the page that the list holds its ink (ClaimTakeoffPageStep), so the reading's review steps back.
 */
export async function TakeoffItemListPanel({ projectId, query, planSets = [], dossierOrder = false, pathname = `/dashboard/affaires/${projectId}/takeoff` }: {
  projectId: string; query: Query; planSets?: { id: string; name: string }[]; dossierOrder?: boolean; pathname?: string;
}) {
  const list = await loadAffaireItemList(projectId, { includePersonalTemplates: true }).catch(() => null);
  if (!list) {
    return (
      <RegisterCard id={CARD_ID} tabIndex={-1} title="Postes à mesurer" className="outline-none">
        <RevealOnHash targetId={CARD_ID} focusId={CARD_ID} />
        <p className="text-sm text-muted-foreground">La liste des postes est indisponible.</p>
        <ItemTemplatesUnavailable reason="La liste des postes est indisponible : aucun gabarit ne peut être appliqué." />
      </RegisterCard>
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
  const pageHref = (target: number) => ({ pathname, query: { ...query, postesPage: target }, hash: CARD_ID });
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

  // The page's next step (see above), only without a saved list: proposing from the plans whenever they can propose
  // (without a usable DPGF the list comes from the plans, the template is the fallback), else recording the proposed list.
  const proposeFromPlans = prepareFromDossier && planSets.length > 0;
  const proposeIsStep = !list.current && proposeFromPlans;
  const recordIsStep = !list.current && Boolean(proposal) && list.canWrite && !proposeFromPlans;
  // An address that names the dossier's plans (« Préparer la liste des postes » after a launch the list blocked) opens
  // their form, a saved list or not.
  const namesPlans = typeof query.dossierPlans === "string" && query.dossierPlans !== "";
  const showSource = (!list.current?.items.some(({ origin }) => origin.kind === "dossier") || !list.canProposeFromPlans)
    && (!list.current?.templateApplication || list.sources.kind !== "template");
  const sourceLine = [list.originLine, ...(showSource ? sourceParts(list) : [])].filter(Boolean);
  // The register's rule for columns, over the whole list (registerColumnTells): no column of dashes where no item carries
  // a quantitative reference, and no « Origine » that would say on every row the template version the line above names.
  const said = sourceLine.filter((part): part is string => typeof part === "string").join(" ");
  const showReference = registerColumnTells(items.map(({ referenceQuantity }) => referenceQuantity));
  const showOrigin = registerColumnTells(items.map((item) => originText(item, list, sourceFormat)), () => {
    const version = items[0]?.origin.kind === "template" ? items[0].origin.version : null;
    return version !== null && items.every(({ origin }) => origin.kind === "template" && origin.version === version)
      // A version is said when the line names that very number: « version 2 » is not said by « version 20 ».
      && /gabarit/i.test(said) && [...said.matchAll(/version (\d+)/g)].some(([, named]) => Number(named) === version);
  });
  const history = list.history.length + list.continuities.length;

  return (
    <ItemListTools key={namesPlans ? String(query.dossierPlans) : ""}
      defaultOpen={proposeFromPlans && (proposeIsStep || namesPlans) ? "propose" : null}>
      {/* The list holds the page's one ink: the reading's review steps back (TakeoffActivityCenter). */}
      {proposeIsStep || recordIsStep ? <ClaimTakeoffPageStep /> : null}
      <RegisterCard
        id={CARD_ID}
        tabIndex={-1}
        title="Postes à mesurer"
        className="outline-none"
        fact={list.current ? `${formatItemCount(list.current.items.length, "poste", "postes")} · révision ${list.current.revision}` : null}
        actions={(
          <ItemListToolButtons
            apply={list.templateOptions !== undefined ? (
              <ApplyItemTemplateDialog projectId={projectId} options={list.templateOptions} unavailable={list.templateOptionsUnavailable}
                uiAgent={process.env.MERGEONE_UI_AGENT !== "0"} />
            ) : (
              // An agent's request to preview a template (TI-741) says why none applies here.
              <ItemTemplatesUnavailable reason={!list.canWrite
                ? "Un membre qui peut modifier la liste des postes de l’affaire peut appliquer un gabarit."
                : "Une DPGF exploitable fournit la liste des postes de cette affaire : aucun gabarit ne s’applique."} />
            )}
            propose={proposeFromPlans}
            add={list.canWrite}
          />
        )}
        footer={pageCount > 1 ? (
          <nav aria-label="Pagination de la liste des postes" className="flex flex-wrap items-center gap-4 text-sm">
            <span className="typo-data text-muted-foreground">Page {page} sur {pageCount}</span>
            {page > 1 && <Link href={pageHref(page - 1)} prefetch={false} className="underline underline-offset-2">Page précédente</Link>}
            {page < pageCount && <Link href={pageHref(page + 1)} prefetch={false} className="underline underline-offset-2">Page suivante</Link>}
          </nav>
        ) : undefined}
      >
        <RevealOnHash targetId={CARD_ID} focusId={CARD_ID} />
        <div className="flex min-w-0 flex-col gap-1 pb-4">
          {sourceLine.length > 0 && (
            <p className="m-0 text-sm text-muted-foreground">
              {sourceLine.map((part, index) => <span key={index}>{index > 0 ? " · " : null}<span>{part}</span></span>)}
            </p>
          )}
          {list.current ? (
            <OneLine as="p" className="typo-data m-0 text-muted-foreground">
              {`Enregistrée le ${dateFormat.format(new Date(list.current.created_at))}${author ? ` par ${author}` : ""}`}
            </OneLine>
          ) : proposal ? (
            <p className="m-0 text-sm text-muted-foreground">
              {list.sources.kind === "template" ? "Gabarit indicatif de plomberie" : "Liste proposée"} · {proposal.items.length} postes,
              non enregistrée
            </p>
          ) : null}
        </div>
        <ItemListToolSections
          propose={proposeFromPlans ? { formKey: `${expectedRevision}:${preferred ?? ""}`, projectId, planSets, initialPlanSetId: preferred,
            revision: expectedRevision, ink: proposeIsStep } : null}
          add={list.canWrite ? { projectId, expectedRevision, sections: sectionChoices } : null}
        />
        {list.current && (
          <Omissions omissions={list.current.omissions} sourceFormat={sourceFormat} label={`Révision ${list.current.revision}`} />
        )}
        {proposal && list.current && (
          <section aria-label="Révision proposée" className="space-y-2 border-t border-border-subtle py-4">
            <p className="m-0 text-sm font-semibold">
              Révision proposée : {proposal.added.length} ajouté{proposal.added.length > 1 ? "s" : ""},{" "}
              {proposal.removed.length} retiré{proposal.removed.length > 1 ? "s" : ""}, {proposal.changes.length} modifié
              {proposal.changes.length > 1 ? "s" : ""}
            </p>
            <ul className="list-disc space-y-1 pl-6 text-sm">
              {changes.slice(0, CHANGES_SHOWN).map((change) => <ChangeLine key={change.key} change={change} sourceFormat={sourceFormat} />)}
            </ul>
            {changes.length > CHANGES_SHOWN && (
              <Disclosure label="Autres changements avant d’accepter" count={changes.length - CHANGES_SHOWN}>
                <ul className="list-disc space-y-1 pl-6 text-sm">
                  {changes.slice(CHANGES_SHOWN).map((change) => <ChangeLine key={change.key} change={change} sourceFormat={sourceFormat} />)}
                </ul>
              </Disclosure>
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
              <p className="m-0 text-sm text-muted-foreground">Un opérateur du métré de l’affaire peut l’accepter.</p>
            )}
          </section>
        )}
        {proposal && !list.current && list.canWrite && (
          <div className="border-t border-border-subtle py-4">
            <TakeoffItemListProposalForm projectId={projectId} expectedRevision={0} digest={proposal.digest} cause="initial"
              continuities={[]} ink={recordIsStep} />
          </div>
        )}
        {projection && (
          <p className="typo-data m-0 border-t border-border-subtle py-2 text-muted-foreground">
            {projection.counts.source} lignes sources · {projection.counts.useful} postes ·{" "}
            {projection.counts.ambiguous} ambiguës · {projection.counts.missing} sans correspondance ·{" "}
            {projection.counts.omitted} hors liste
            {projection.counts.orphaned > 0 && ` · ${projection.counts.orphaned} sans ligne source`}
          </p>
        )}
        {start < items.length && (
          <RegisterTableScroll label="Liste des postes à mesurer" className="register-table-frame takeoff-item-list-scroll">
            <table className="register-table takeoff-item-list-table" data-register="synthese" aria-label="Postes à mesurer">
              <thead>
                <tr>
                  <th scope="col" data-sticky="start" className="takeoff-item-list-label">Poste</th>
                  <th scope="col" data-fold-below="48">Section</th>
                  <th scope="col" className="takeoff-item-list-unit">Unité</th>
                  {showReference ? <th scope="col" data-figure>Référence quantitative</th> : null}
                  {showOrigin ? <th scope="col" data-fold-below="60">Origine</th> : null}
                </tr>
              </thead>
              <tbody>
                {items.slice(start, end).map((item) => (
                  <tr key={item.id} id={`poste-${item.id}`}>
                    <th scope="row" data-sticky="start" className="takeoff-item-list-label font-medium"
                      aria-labelledby={`poste-designation-${item.id}`}>
                      <span id={`poste-designation-${item.id}`}>{item.label}</span>
                      {/* Where the item comes from stays said when its column folds: under the designation, which
                          alone names the row's header. */}
                      {showOrigin ? (
                        <div data-unfold-below="60" className="pb-1 text-xs font-normal">
                          <OriginCell item={item} list={list} sourceFormat={sourceFormat} />
                        </div>
                      ) : null}
                    </th>
                    <td data-fold-below="48" className="text-muted-foreground">
                      {sectionPath(item) ? <OneLine className="takeoff-item-list-section">{sectionPath(item)}</OneLine> : "—"}
                    </td>
                    <td className={item.expectedUnit ? "typo-data" : "text-muted-foreground"}>{item.expectedUnit ?? "À préciser"}</td>
                    {showReference ? (
                      <td data-figure>{item.referenceQuantity === null ? "—" : referenceFormat.format(item.referenceQuantity)}</td>
                    ) : null}
                    {showOrigin ? (
                      <td data-fold-below="60">
                        <OriginCell item={item} list={list} sourceFormat={sourceFormat} />
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </RegisterTableScroll>
        )}
        {(projection && issueCount > 0 && end > items.length) || history > 0 ? (
          <div className="flex min-w-0 flex-col border-t border-border-subtle pt-2">
            {projection && issueCount > 0 && end > items.length && (
              <Disclosure label="Détail de la lecture des lignes sources"
                count={Math.min(end - items.length, issueCount) - Math.max(0, start - items.length)}>
                <ul className="list-disc space-y-1 pl-6 text-sm">
                  {projection.issues.slice(Math.max(0, start - items.length), end - items.length).map((issue) => (
                    <li key={`${issue.rawRowId}:${issue.mappedRowId}:${issue.reason}`}>
                      {issue.title || sourceLocation(issue, sourceFormat)}{" · "}{ISSUE_LABELS[issue.reason]}
                    </li>
                  ))}
                </ul>
              </Disclosure>
            )}
            {history > 0 && (
              <Disclosure label="Historique de la liste" count={plural(list.history.length, "révision", "révisions")}>
                <ul className="list-disc space-y-1 pl-6 text-sm">
                  {list.history.map((revision) => (
                    <li key={revision.id}>
                      Révision {revision.revision} · {CAUSE_LABELS[revision.cause]} · {revision.item_count} postes · le{" "}
                      {dateFormat.format(new Date(revision.created_at))}
                      {list.names[revision.created_by] ? ` par ${list.names[revision.created_by]}` : ""}
                      {revision.templateApplication && <p className="m-0">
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
              </Disclosure>
            )}
          </div>
        ) : null}
      </RegisterCard>
    </ItemListTools>
  );
}
