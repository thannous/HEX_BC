"use client";

import { useEffect, useId, useMemo, useState, type ReactNode } from "react";

import Link from "next/link";
import { CircleMinusIcon, DownloadIcon, ExternalLinkIcon } from "lucide-react";

import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  COSTING_WORKBOOK_COLUMN_LABELS,
  inspectCostingWorkbookColumns,
  readCostingWorkbookRows,
  type CostingWorkbookArticle,
  type CostingWorkbookColumn,
  type CostingWorkbookSupplyKind,
} from "@/lib/catalogue/costing-workbook";
import type { CostingWorkbookImportReport } from "@/lib/catalogue/costing-workbook-contract";
import type { CostingWorkbookRows } from "@/lib/catalogue/costing-workbook-file";
import {
  ARTICLE_FINDINGS,
  articleFindings,
  missingColumnWarnings,
  type ArticleFinding,
} from "@/lib/catalogue/costing-workbook-review";
import { workbookCellText } from "@/lib/catalogue/costing-workbook-edits";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";
import { exportToExcelWithSheets } from "@/lib/export";
import { formatEUR } from "@/lib/money";
import { foldText } from "@/lib/text/fold";

import { ArticleDuplicates, type DuplicateSearch } from "./ArticleDuplicates";
import { ColumnsPanel } from "./ColumnsPanel";
import { SupplyTypeGroups } from "./SupplyTypeGroups";
import {
  useWorkbookPreviewColumns, WorkbookPreviewColumnPicker, WorkbookPreviewDropdownHeader, WorkbookPreviewSourceCell,
  WorkbookPreviewSourceHeader, workbookFilterMatches, workbookFilterOptions, type WorkbookCategory, type WorkbookColumnPreferences,
  type WorkbookStandardColumnId,
} from "./WorkbookPreviewColumns";
import {
  boundedPage,
  DECISIONS_PER_PAGE,
  EditableValue,
  formatCount,
  plural,
  ReviewPager,
  reviewPageLength,
  useWorkbookEditor,
  WorkbookReviewLayout,
  type ReviewChoice,
  type ReviewPageSize,
  type WorkbookReview,
} from "./shared";

/**
 * The preview of the draft import (TI-690, TI-711): the articles to create with what the office checks on each
 * (price, unit, material, supply type), the supply type each proposed code gets, the columns the reader found,
 * the gaps with articles the catalogue already holds, and every remark of the reading.
 */

export type SupplyTypeChoices = ReadonlyMap<string, string>;

export const SUPPLY_KIND_LABELS: Record<CostingWorkbookSupplyKind, string> = {
  tube: "Tube",
  raccord: "Raccord",
  vanne: "Vanne",
  robinetterie: "Robinetterie",
  support: "Support",
  calorifuge: "Calorifuge",
  divers: "Divers",
};

type ProposedArticle = { row: number; article: CostingWorkbookArticle; findings: ArticleFinding[] };

/** A group of drafts by what the sheet says of their family: its family, else the kind the reader proposes, else nothing. */
const familyLabel = (family: string | null, kind: CostingWorkbookSupplyKind | null | undefined) =>
  family ?? (kind ? SUPPLY_KIND_LABELS[kind] : "Sans famille dans le fichier");

/**
 * What the preview knows beyond the server's counts, for the recap shown before the import: the proposed drafts
 * with a remark, the possible duplicates found (null before any search) and, while a filter or a search narrows
 * the table, how many proposed articles it shows. The import itself takes every proposed article.
 */
export type ArticlePreviewSummary = {
  toExamine: number;
  duplicates: { found: number; searched: number } | null;
  /** Proposed drafts a search flagged as possible duplicates and still flagged, the search being dropped since. */
  flaggedDuplicates: number;
  /** A search ran on this sheet and a correction dropped it: it is to run again. */
  duplicatesDropped?: boolean;
  shown: number | null;
};

function ExportButton({ label, onExport }: Readonly<{ label: string; onExport: () => Promise<void> }>) {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        loading={state === "busy"}
        leftIcon={<DownloadIcon aria-hidden="true" />}
        onClick={() => {
          setState("busy");
          onExport().then(() => setState("idle"), () => setState("failed"));
        }}
      >
        {label}
      </Button>
      {state === "failed" ? <span role="alert" className="text-xs text-danger">Le fichier Excel n’a pas pu être téléchargé.</span> : null}
    </span>
  );
}

const ONE_LINE = "whitespace-nowrap";

/** « les 3 articles affichés », or « 2 des 3 articles affichés » when some shown are not selected. */
function shownArticles(selected: number, shown: number) {
  if (selected < shown) return `${formatCount(selected)} des ${formatCount(shown)} articles affichés`;
  return selected === 1 ? "l’article affiché" : `les ${formatCount(selected)} articles affichés`;
}

/** Said while a filter or a search narrows the table: the main import still takes every proposed article. */
export function filterNotice(shown: number, total: number) {
  return `${formatCount(shown)} ${shown > 1 ? "articles affichés" : "article affiché"} sur ${formatCount(total)}. `
    + `« ${importArticlesLabel(total)} » importe tous les articles proposés, filtres ou non. `
    + "Pour en laisser de côté, écartez leurs lignes.";
}

/** The main import's button and its confirmation (« 0 article », as French counts nothing in the singular). */
export function importArticlesLabel(count: number) {
  return `Importer ${formatCount(count)} ${count > 1 ? "articles" : "article"} en brouillon`;
}

export function ArticlePreview({
  report, rows, review, onReviewChange, supplyTypeChoices, onSupplyTypeChoice, supplyTypeRows, onSupplyTypeRows,
  duplicateSearch, knownDuplicateRows, onDuplicateSearch, duplicateSearchDropped = false, onShowSupplierReferences, onValidate,
  onExcludeRow, editorDirty, columnPreferences, onColumnPreferencesChange, canValidate = false, onSummaryChange,
}: Readonly<{
  report: CostingWorkbookImportReport;
  rows: CostingWorkbookRows;
  review: WorkbookReview;
  onReviewChange: (review: WorkbookReview) => void;
  supplyTypeChoices: SupplyTypeChoices;
  onSupplyTypeChoice: (family: string, supplyTypeId: string | null) => void;
  /** The supply type the office gave to the drafts of given rows: it comes before the family's. */
  supplyTypeRows: Readonly<Record<number, string>>;
  onSupplyTypeRows: (choices: ReadonlyArray<{ rows: readonly number[]; supplyTypeId: string | null }>) => void;
  duplicateSearch: DuplicateSearch | null;
  knownDuplicateRows: ReadonlySet<number>;
  onDuplicateSearch: (search: DuplicateSearch | null) => void;
  /** A search ran and a correction dropped it since. */
  duplicateSearchDropped?: boolean;
  onShowSupplierReferences: () => void;
  /** Leaves one row of the sheet out of the import. */
  onExcludeRow?: (row: number) => void;
  onValidate?: (rows: readonly number[]) => void;
  editorDirty: boolean;
  columnPreferences: WorkbookColumnPreferences;
  onColumnPreferencesChange: (preferences: WorkbookColumnPreferences) => void;
  /** The member may validate drafts (an administrator): the articles without remark are « prêts à valider ». */
  canValidate?: boolean;
  onSummaryChange?: (summary: ArticlePreviewSummary | null) => void;
}>) {
  const { busy, applyEdits, revision, isCurrentRevision } = useWorkbookEditor();
  const [family, setFamily] = useState("");
  const [sourceUnit, setSourceUnit] = useState("");
  const [newUnit, setNewUnit] = useState("");
  const [excluded, setExcluded] = useState<ReadonlySet<number>>(new Set());
  const [pending, setPending] = useState<{ rows: number[]; revision: number } | null>(null);
  const supplyTypeSelectId = useId();
  const { new_articles: newArticles, already_in_catalogue: already, supplier_references_not_imported: notImported } = report;
  const { read, inspection } = useMemo(
    () => ({ read: readCostingWorkbookRows(rows), inspection: inspectCostingWorkbookColumns(rows) }),
    [rows],
  );
  const articleByRow = useMemo(() => new Map(read.articles.map((article) => [article.row, article])), [read]);
  const workbookColumns = useWorkbookPreviewColumns(rows, inspection, columnPreferences, onColumnPreferencesChange);
  const [proposedPageSize, setProposedPageSize] = useState<ReviewPageSize>(DECISIONS_PER_PAGE);
  const [categoryFilters, setCategoryFilters] = useState<Partial<Record<WorkbookCategory, string>>>({});
  const resetPage = () => onReviewChange({ ...review, page: 0 });
  function changeCategory(field: WorkbookCategory, value: string) {
    setCategoryFilters((previous) => ({ ...previous, [field]: value }));
    resetPage();
  }
  function changeColumns(id?: string) {
    if (id === "material" || id === "unit" || id === "supplyType") changeCategory(id, "");
    else resetPage();
  }
  const columnOf = useMemo(() => new Map(inspection.found.map(({ column, index }) => [column, index])), [inspection]);
  const column = (name: CostingWorkbookColumn) => columnOf.get(name);

  const companyTypes = report.supply_types ?? [];
  const typeById = new Map(companyTypes.map((type) => [type.id, type]));
  const typeByCode = new Map(companyTypes.map((type) => [type.code, type]));
  const typeOfArticle = ({ row, family_code: family, supply_type_code: kind }: CostingWorkbookArticle) => {
    const chosen = supplyTypeRows[row] ?? supplyTypeChoices.get(family ?? "");
    return (chosen ? typeById.get(chosen) : undefined) ?? (kind ? typeByCode.get(kind) : undefined);
  };

  const proposedAll: ProposedArticle[] = (report.proposed_articles ?? []).flatMap((proposal) => {
    const article = articleByRow.get(proposal.row);
    if (!article) return [];
    const findings = articleFindings(article, proposal.without_supply_type, {
      typeChosen: Boolean(supplyTypeRows[article.row] ?? supplyTypeChoices.get(article.family_code ?? "")),
      referenceRepeated: read.repeatedRows.has(article.row),
      possibleDuplicate: knownDuplicateRows.has(article.row),
      materialExpected: columnOf.has("Matériau"),
    });
    return [{ row: proposal.row, article, findings }];
  });

  const familyGroups = new Map<string, { family: string | null; kinds: Set<CostingWorkbookSupplyKind | null>; rows: number[]; ready: number }>();
  for (const { row, findings, article: { family_code: family, supply_type_code: kind } } of proposedAll) {
    const key = family ? `family:${family}` : `kind:${kind}`;
    const group = familyGroups.get(key) ?? { family, kinds: new Set(), rows: [], ready: 0 };
    group.rows.push(row);
    group.kinds.add(kind);
    if (!findings.length) group.ready += 1;
    familyGroups.set(key, group);
  }
  const families = [...familyGroups.entries()].sort(([, left], [, right]) => right.rows.length - left.rows.length);
  // What the reader could not classify, or what has no supply type: the office classifies it by type of article.
  const toClassify = proposedAll.filter(({ findings }) => findings.includes("without_supply_type") || findings.includes("supply_type_defaulted"));
  const unclassified = toClassify.filter(({ row, findings }) => findings.includes("without_supply_type") || !supplyTypeRows[row]).length;
  // The search holds rows of an earlier preview: a row corrected since is no longer a draft to compare.
  const proposedRows = new Map(proposedAll.map(({ row, article }) => [row, article]));
  const duplicates = duplicateSearch
    ? { ...duplicateSearch, found: duplicateSearch.found.filter(({ row, article }) => proposedRows.get(row) === article) } : null;

  const columnWarnings = missingColumnWarnings(inspection);
  // A list's columns in plain words, the costing workbook's by their headers, as in « Colonnes du classeur ».
  const columnName = (name: CostingWorkbookColumn) => (inspection.layout === "costing" ? name : COSTING_WORKBOOK_COLUMN_LABELS[name]);
  const differences = (report.catalogue_differences ?? []).flatMap((difference) => {
    const article = articleByRow.get(difference.row);
    return article ? [{ ...difference, article }] : [];
  });
  // The sheet is read here as the server reads it: the screen lists every remark, the report only the first ones.
  const issues = read.issues.length === report.issue_count ? read.issues : report.issues;

  const familyRows = family ? familyGroups.get(family)?.rows ?? [] : null;
  const familyRowSet = familyRows ? new Set(familyRows) : null;
  const familyArticles = familyRowSet ? proposedAll.filter(({ row }) => familyRowSet.has(row)) : proposedAll;
  const query = foldText(review.search.trim());
  const categoryOptions = {
    material: workbookFilterOptions(familyArticles.map(({ article }) => article.material)),
    unit: workbookFilterOptions(familyArticles.map(({ article }) => article.unit)),
    supplyType: workbookFilterOptions(familyArticles.map(({ article }) => typeOfArticle(article)?.name ?? "À choisir")),
  };
  const matching = workbookColumns.applyView(familyArticles.filter(({ article }) =>
    (!query || [article.reference, article.designation, article.material ?? "", article.dimensions ?? ""].some((text) => foldText(text).includes(query)))
    && workbookFilterMatches(article.material, categoryFilters.material)
    && workbookFilterMatches(article.unit, categoryFilters.unit)
    && workbookFilterMatches(typeOfArticle(article)?.name ?? "À choisir", categoryFilters.supplyType)));
  const findingCounts = new Map<ArticleFinding, number>();
  for (const { findings } of matching) {
    for (const finding of findings) findingCounts.set(finding, (findingCounts.get(finding) ?? 0) + 1);
  }
  const availableFindings = (Object.keys(ARTICLE_FINDINGS) as ArticleFinding[])
    .filter((finding) => findingCounts.has(finding) || finding === review.filter);
  const activeFinding = availableFindings.find((finding) => finding === review.filter) ?? null;
  const toCheck = matching.filter(({ findings }) => findings.length > 0).length;
  const ready = matching.length - toCheck;
  const filtered = matching.filter(({ findings }) => {
    if (review.filter === "ready") return findings.length === 0;
    if (review.filter === "exceptions") return findings.length > 0;
    return !activeFinding || findings.includes(activeFinding);
  });
  const unitColumn = column("Unité");
  const sourceOf = (row: number) => unitColumn === undefined ? "" : workbookCellText(rows, row, unitColumn);
  const units = new Map<string, number>();
  if (unitColumn !== undefined) {
    for (const { row } of filtered) {
      const source = sourceOf(row);
      units.set(source, (units.get(source) ?? 0) + 1);
    }
  }
  const unitSourceActive = sourceUnit.startsWith(":");
  const proposed = unitSourceActive ? filtered.filter(({ row }) => sourceOf(row) === sourceUnit.slice(1)) : filtered;
  const selectedRows = proposed.filter(({ row, findings }) => !findings.length && !excluded.has(row)).map(({ row }) => row);
  // Any filter or search of the table: it narrows what is shown, never what « Importer » sends.
  const filterActive = Boolean(family || query || review.filter || unitSourceActive
    || Object.values(categoryFilters).some(Boolean) || workbookColumns.activeFilterIds.size > 0);
  const normalizedUnit = normalizeMeasurementUnit(newUnit).unitCode;
  const canCorrectUnits = unitColumn !== undefined && proposed.length > 0 && unitSourceActive && normalizedUnit && normalizedUnit !== sourceUnit.slice(1);
  const locked = busy || editorDirty;
  const pendingValid = pending && isCurrentRevision(pending.revision)
    && pending.rows.length === selectedRows.length && pending.rows.every((row, index) => row === selectedRows[index]);

  function filterBy(filter?: string) {
    setSourceUnit("");
    onReviewChange({ ...review, page: 0, filter });
  }

  function applyUnitCorrection() {
    if (locked || !canCorrectUnits || !normalizedUnit || unitColumn === undefined) return;
    applyEdits(proposed.map(({ row }) => ({ row, column: unitColumn, value: normalizedUnit })));
    setSourceUnit("");
    setNewUnit("");
    filterBy(undefined);
  }

  const toExamineAll = proposedAll.filter(({ findings }) => findings.length > 0).length;
  const shownCount = filterActive ? proposed.length : null;
  const duplicatesFound = duplicates ? duplicates.found.length : null;
  const duplicatesSearched = duplicates ? duplicates.searched : null;
  const flaggedDuplicates = proposedAll.filter(({ row }) => knownDuplicateRows.has(row)).length;
  useEffect(() => {
    onSummaryChange?.({
      toExamine: toExamineAll,
      duplicates: duplicatesFound === null || duplicatesSearched === null ? null : { found: duplicatesFound, searched: duplicatesSearched },
      flaggedDuplicates,
      duplicatesDropped: duplicateSearchDropped,
      shown: shownCount,
    });
  }, [onSummaryChange, toExamineAll, duplicatesFound, duplicatesSearched, flaggedDuplicates, duplicateSearchDropped, shownCount]);
  useEffect(() => () => onSummaryChange?.(null), [onSummaryChange]);

  const mainViews: ReviewChoice[] = [{ id: "proposed", label: "Articles proposés", count: newArticles }];
  if (families.length > 0) mainViews.push({ id: "supply-types", label: "Familles", count: unclassified, tone: "warning" });
  mainViews.push({ id: "columns", label: "Colonnes du classeur", count: columnWarnings.length, tone: "warning" });
  const checkViews: ReviewChoice[] = [];
  if (proposedAll.length > 0) checkViews.push({
    id: "duplicates", label: "Doublons possibles", count: duplicates?.found.length, tone: "warning",
    pending: flaggedDuplicates > 0 ? `${formatCount(flaggedDuplicates)} ${plural(flaggedDuplicates, "signalé", "signalés")}`
      : duplicateSearchDropped ? "recherche à relancer" : "non cherchés",
  });
  if (differences.length > 0) checkViews.push({ id: "differences", label: "Écarts avec le catalogue", count: differences.length });
  if (report.issue_count > 0) checkViews.push({ id: "issues", label: "Remarques sur le classeur", count: report.issue_count });
  const active = [...mainViews, ...checkViews].some(({ id }) => id === review.view) ? review.view : "proposed";

  const listed = active === "differences" ? differences.length : active === "issues" ? issues.length : proposed.length;
  const pageSize = active === "proposed" ? proposedPageSize : DECISIONS_PER_PAGE;
  const pageLength = reviewPageLength(listed, pageSize);
  const page = boundedPage(review.page, listed, pageSize);
  const start = page * pageLength;
  const pager = <ReviewPager page={page} total={listed} pageSize={pageSize} disabled={active === "proposed" && editorDirty}
    onSelect={(nextPage) => onReviewChange({ ...review, page: nextPage })}
    onPageSizeChange={active === "proposed" ? (size) => { setProposedPageSize(size); resetPage(); } : undefined} />;

  const exportIssues = () => exportToExcelWithSheets([{
    name: "Remarques",
    data: issues.map((issue) => ({ row: issue.row, reference: issue.reference ?? "", message: issue.message })),
    columns: [{ key: "row", header: "Ligne Excel" }, { key: "reference", header: "Référence", numberFormat: "@" }, { key: "message", header: "Remarque" }],
  }], { filename: "remarques-classeur" });

  const exportDifferences = () => exportToExcelWithSheets([{
    name: "Écarts",
    data: differences.map(({ row, article, unit_price_cents, unit }) => ({
      row, reference: article.reference, designation: article.designation,
      workbookPrice: article.unit_price_cents / 100, cataloguePrice: unit_price_cents / 100,
      workbookUnit: article.unit, catalogueUnit: unit ?? "",
    })),
    columns: [
      { key: "row", header: "Ligne Excel" }, { key: "reference", header: "Référence", numberFormat: "@" },
      { key: "designation", header: "Désignation" },
      { key: "workbookPrice", header: "Prix du classeur (€ HT)", numberFormat: "0.00" },
      { key: "cataloguePrice", header: "Prix de référence du catalogue (€ HT)", numberFormat: "0.00" },
      { key: "workbookUnit", header: "Unité du classeur" }, { key: "catalogueUnit", header: "Unité du catalogue" },
    ],
  }], { filename: "ecarts-classeur-catalogue" });

  return (
    <section aria-labelledby="costing-workbook-preview-title" className="min-w-0 space-y-3">
      <h2 id="costing-workbook-preview-title" className="sr-only">Aperçu de l’import</h2>
      {columnWarnings.length > 0 && active !== "columns" ? (
        <Alert variant="warning">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span>
              {columnWarnings.length === 1
                ? `Colonne « ${columnName(columnWarnings[0].column)} » introuvable : ${columnWarnings[0].effect}.`
                : `${formatCount(columnWarnings.length)} colonnes introuvables (${columnWarnings.map(({ column: name }) => columnName(name)).join(", ")}) : l’import en tiendrait compte.`}
            </span>
            <Button variant="outline" size="sm" onClick={() => onReviewChange({ ...review, page: 0, view: "columns" })}>
              Voir les colonnes
            </Button>
          </div>
        </Alert>
      ) : null}
      <WorkbookReviewLayout
        groups={[mainViews, checkViews]}
        active={active}
        onSelect={(view) => onReviewChange({ ...review, page: 0, view })}
      >
        {active === "proposed" ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="typo-h3">
                {newArticles === 0
                  ? "Aucun nouvel article en brouillon"
                  : `${formatCount(newArticles)} ${plural(newArticles, "nouvel article", "nouveaux articles")} en brouillon`}
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <WorkbookPreviewColumnPicker view={workbookColumns} disabled={editorDirty} onChange={changeColumns} />
                {proposedAll.length > 0 ? pager : null}
              </div>
            </div>
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <li>{already === 0 ? "Aucun article déjà au catalogue" : `${formatCount(already)} déjà au catalogue (${plural(already, "inchangé", "inchangés")})`}</li>
              {report.without_supply_type > 0 ? <li>{`${formatCount(report.without_supply_type)} sans famille`}</li> : null}
              {notImported > 0 ? (
                <li>
                  {`${formatCount(notImported)} ${plural(notImported, "référence fournisseur", "références fournisseur")} à traiter séparément.`}
                </li>
              ) : null}
            </ul>
            {notImported > 0 ? (
              <p className="text-xs text-muted-foreground">
                Les références fournisseur se reprennent après les brouillons, dans l’onglet{" "}
                <Button variant="link" size="xs" className="align-baseline font-medium" onClick={onShowSupplierReferences}>
                  Références fournisseur
                </Button>.
              </p>
            ) : null}
            {proposedAll.length > 0 ? (
              <>
                <div className="flex flex-wrap items-end gap-3">
                  <label className="grid max-w-full gap-1 text-xs font-medium">
                    {inspection.layout === "costing" ? "Code famille du classeur" : "Famille du fichier"}
                    <NativeSelect size="sm" value={family} onChange={(event) => {
                      setFamily(event.currentTarget.value);
                      filterBy(undefined);
                    }}>
                      <option value="">{inspection.layout === "costing" ? "Tous les codes" : "Toutes les familles"}</option>
                      {family && !familyGroups.has(family) ? <option value={family}>Code sélectionné · 0</option> : null}
                      {families.map(([key, group]) => (
                        <option key={key} value={key}>
                          {`${familyLabel(group.family, [...group.kinds][0])} · ${formatCount(group.rows.length)} · ${formatCount(group.ready)} ${canValidate ? "prêts" : "sans remarque"} · ${formatCount(group.rows.length - group.ready)} à examiner`}
                        </option>
                      ))}
                    </NativeSelect>
                  </label>
                  <div role="group" aria-label="État des articles" className="flex flex-wrap gap-1 [&>button]:scroll-mt-20">
                    <Button size="sm" variant="outline" aria-pressed={!review.filter} onClick={() => filterBy(undefined)}>Tous</Button>
                    <Button size="sm" variant="outline" aria-pressed={review.filter === "ready"} onClick={() => filterBy("ready")}>
                      {`${canValidate ? "Prêts à valider" : "Sans remarque"} · ${formatCount(ready)}`}
                    </Button>
                    <Button size="sm" variant="outline" aria-pressed={review.filter === "exceptions"} onClick={() => filterBy("exceptions")}>
                      {`À examiner · ${formatCount(toCheck)}`}
                    </Button>
                  </div>
                </div>
                {availableFindings.length > 0 ? (
                  <div role="group" aria-label="Articles à vérifier" className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-muted-foreground">
                      {`${formatCount(toCheck)} ${plural(toCheck, "article à vérifier", "articles à vérifier")} :`}
                    </span>
                    {availableFindings.map((finding) => (
                      <Button
                        key={finding}
                        type="button"
                        variant="ghost"
                        size="xs"
                        aria-pressed={finding === activeFinding}
                        className="h-auto rounded-full border-border px-2.5 py-0.5 font-normal whitespace-normal text-foreground transition-none focus-visible:outline-offset-0 active:not-aria-[haspopup]:scale-100 aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:font-semibold aria-pressed:text-primary hover:aria-pressed:text-primary"
                        onClick={() => filterBy(finding === activeFinding ? undefined : finding)}
                      >
                        {`${ARTICLE_FINDINGS[finding].label} · ${formatCount(findingCounts.get(finding) ?? 0)}`}
                      </Button>
                    ))}
                  </div>
                ) : null}
                <Input
                  type="search"
                  size="sm"
                  aria-label="Rechercher un article proposé"
                  placeholder="Référence, désignation, matière ou dimension"
                  className="sm:max-w-84"
                  value={review.search}
                  onChange={(event) => {
                    setSourceUnit("");
                    onReviewChange({ ...review, search: event.currentTarget.value, page: 0 });
                  }}
                />
                {units.size > 0 || unitSourceActive ? (
                  <div className="flex flex-wrap items-end gap-3">
                    <label className="grid max-w-full gap-1 text-xs font-medium">
                      Unité dans le classeur
                      <NativeSelect size="sm" value={unitSourceActive ? sourceUnit : ""} onChange={(event) => {
                        setSourceUnit(event.currentTarget.value);
                        setNewUnit("");
                        onReviewChange({ ...review, page: 0 });
                      }}>
                        <option value="">Toutes les unités</option>
                        {unitSourceActive && !units.has(sourceUnit.slice(1))
                          ? <option value={sourceUnit}>{sourceUnit.slice(1) || "Unité absente"} · 0</option>
                          : null}
                        {[...units].map(([unit, count]) => (
                          <option key={unit} value={`:${unit}`}>{`${unit || "Unité absente"} · ${formatCount(count)}`}</option>
                        ))}
                      </NativeSelect>
                    </label>
                    {unitSourceActive ? (
                      <>
                        <label className="grid max-w-full gap-1 text-xs font-medium">
                          Nouvelle unité pour ces lignes
                          <Input size="sm" maxLength={50} value={newUnit} onChange={(event) => setNewUnit(event.currentTarget.value)} placeholder="m, u, kg…" />
                        </label>
                        <Button size="sm" variant="secondary" disabled={locked || !canCorrectUnits} onClick={applyUnitCorrection}>
                          {`Corriger l’unité de ${formatCount(proposed.length)} ${plural(proposed.length, "ligne", "lignes")}`}
                        </Button>
                        <p className="basis-full text-xs text-muted-foreground">Le prix actuel sera appliqué à la nouvelle unité. Vérifiez le conditionnement des lignes affichées.</p>
                      </>
                    ) : null}
                  </div>
                ) : null}
                {onValidate && selectedRows.length > 0 ? (
                  <Button size="sm" variant="secondary" disabled={locked} onClick={() => setPending({ rows: selectedRows, revision })}>
                    {`Importer et valider ${shownArticles(selectedRows.length, proposed.length)}`}
                  </Button>
                ) : null}
                {shownCount !== null ? (
                  <p role="status" className="text-sm text-foreground-secondary">
                    {filterNotice(shownCount, newArticles)}
                  </p>
                ) : null}
                <div className="overflow-x-auto rounded-md border border-border">
                  <table aria-label="Articles proposés en brouillon" className="sheet-table w-full min-w-200 text-left text-sm">
                    <colgroup>
                      {onValidate ? <col className="w-10" /> : null}
                      <col className="w-14" />
                    </colgroup>
                    <thead className="border-b border-border text-xs">
                      <tr className="[&>th]:px-2 [&>th]:py-1.5">
                        {onValidate ? <th scope="col" aria-label="Valider" className="text-center">✓</th> : null}
                        <th scope="col" aria-label="Ligne Excel" className="text-center">N°</th>
                        {workbookColumns.visibleColumns.map((visible) => {
                          if (visible.kind === "source") return (
                            <WorkbookPreviewSourceHeader key={visible.id} source={visible} view={workbookColumns}
                              rows={rows} articles={proposedAll} disabled={editorDirty} onChange={resetPage} />
                          );
                          const { id, label } = visible;
                          if (id === "material" || id === "unit" || id === "supplyType") return (
                            <WorkbookPreviewDropdownHeader key={id} label={label} options={categoryOptions[id]}
                              value={categoryFilters[id] ?? ""} disabled={editorDirty} onChange={(value) => changeCategory(id, value)} />
                          );
                          // The designation keeps room for a line of words; the table scrolls sideways instead.
                          return <th key={id} scope="col" className={id === "price" ? "text-right" : id === "designation" ? "min-w-56" : undefined}>{label}</th>;
                        })}
                        {onExcludeRow ? <th scope="col" className="w-10"><span className="sr-only">Écarter</span></th> : null}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {proposed.slice(start, start + pageLength).map(({ row, article, findings }) => {
                        const type = typeOfArticle(article);
                        const cells: Record<WorkbookStandardColumnId, ReactNode> = {
                          // The short cells keep one line, as in a sheet: ten rows fit under the pinned block.
                          reference: <EditableValue cell row={row} column={column("ID")} mono className={ONE_LINE} display={article.reference} />,
                          designation: <EditableValue cell row={row} column={column("Caractéristique")} display={article.designation} />,
                          material: <EditableValue cell row={row} column={column("Matériau")} />,
                          unit: <EditableValue cell row={row} column={column("Unité")} className={ONE_LINE} display={article.unit} />,
                          price: <EditableValue cell row={row} column={column("PR. FO")} className={ONE_LINE}
                            display={article.unit_price_cents === 0 ? "—" : formatEUR(article.unit_price_cents)} />,
                          supplyType: <span className={`${ONE_LINE} ${type ? "" : "text-warning"}`}>{type ? type.name : "À choisir"}</span>,
                          findings: findings.length > 0 ? (
                            <span className="flex flex-nowrap gap-1 whitespace-nowrap">
                              {findings.map((finding) => (
                                <Badge key={finding} variant="warning" size="sm" title={ARTICLE_FINDINGS[finding].label}>
                                  {ARTICLE_FINDINGS[finding].short}
                                </Badge>
                              ))}
                            </span>
                          ) : null,
                        };
                        return (
                          <tr key={row} className="align-top wrap-anywhere [&>td]:px-3 [&>td]:py-1.5">
                            {onValidate ? (
                              <td className="text-center">
                                {!findings.length ? (
                                  <input
                                    type="checkbox"
                                    className="size-4 accent-primary"
                                    checked={!excluded.has(row)}
                                    aria-label={`Sélectionner ${article.reference} pour la validation`}
                                    disabled={locked}
                                    onChange={(event) => {
                                      const checked = event.currentTarget.checked;
                                      setExcluded((previous) => {
                                        const next = new Set(previous);
                                        if (checked) next.delete(row);
                                        else next.add(row);
                                        return next;
                                      });
                                    }}
                                  />
                                ) : null}
                              </td>
                            ) : null}
                            <td className="text-center whitespace-nowrap tabular-nums">{row}</td>
                            {workbookColumns.visibleColumns.map((visible) => visible.kind === "source" ? (
                              <WorkbookPreviewSourceCell key={visible.id} source={visible} rows={rows} row={row} />
                            ) : (
                              <td key={visible.id} className={visible.id === "price" ? "text-right tabular-nums" : undefined}>{cells[visible.id]}</td>
                            ))}
                            {onExcludeRow ? (
                              <td className="px-1! py-0.5! text-center">
                                <Button variant="ghost" size="icon-xs" disabled={locked} aria-label="Écarter cette ligne"
                                  title={`Écarter la ligne ${row} de l’import`} onClick={() => onExcludeRow(row)}>
                                  <CircleMinusIcon aria-hidden="true" />
                                </Button>
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                      {proposed.length === 0 ? (
                        <tr><td colSpan={(onValidate ? 2 : 1) + (onExcludeRow ? 1 : 0) + workbookColumns.visibleColumns.length} className="px-3 py-4 text-muted-foreground">Aucun article ne correspond à la recherche.</td></tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              </>
            ) : null}
          </>
        ) : null}

        {active === "supply-types" ? (
          <section aria-labelledby="costing-workbook-supply-types-title" className="space-y-3">
            <div className="space-y-1">
              <h3 id="costing-workbook-supply-types-title" className="typo-h3">Familles des brouillons</h3>
              <p className="text-sm text-muted-foreground">
                La famille fixe le coefficient FO automatique d’une ligne de devis une fois l’article validé.
                La famille proposée dépend de chaque article. Vous pouvez choisir ici une même famille pour tout un code du classeur.
              </p>
            </div>
            {companyTypes.length === 0 ? (
              <Alert variant="warning">
                L’entreprise n’a aucune famille : les brouillons seraient importés sans famille et ne pourraient pas être validés.
                Un administrateur les crée depuis la fiche d’un article, avec « Nouvelle famille ».
              </Alert>
            ) : null}
            <div className="overflow-x-auto rounded-md border border-border">
              <table aria-label="Familles proposées" className="sheet-table w-full min-w-120 text-left text-sm">
                <thead className="border-b border-border text-xs">
                  <tr className="[&>th]:px-3 [&>th]:py-2.5">
                    <th scope="col">{inspection.layout === "costing" ? "Code famille lu dans le classeur" : "Famille lue dans le fichier"}</th>
                    <th scope="col" className="text-right">Brouillons</th>
                    <th scope="col">Famille de l’entreprise</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {families.map(([key, { family, kinds, rows: familyRows }], index) => {
                    const [kind] = kinds;
                    const own = kinds.size === 1 && kind ? typeByCode.get(kind) : undefined;
                    const selectId = `${supplyTypeSelectId}-${index}`;
                    const assigned = supplyTypeRows[familyRows[0]];
                    const groupChoice = familyRows.every((row) => supplyTypeRows[row] === assigned) ? assigned : undefined;
                    const selected = (family ? supplyTypeChoices.get(family) : groupChoice) ?? "";
                    function choose(value: string) {
                      if (family) onSupplyTypeChoice(family, value || null);
                      else onSupplyTypeRows([{ rows: familyRows, supplyTypeId: value || null }]);
                    }
                    return (
                      <tr key={key} className="align-middle [&>td]:px-3 [&>td]:py-2">
                        <td><label htmlFor={selectId}>{familyLabel(family, kind)}</label></td>
                        <td className="text-right tabular-nums">{formatCount(familyRows.length)}</td>
                        <td>
                          <NativeSelect
                            id={selectId}
                            size="sm"
                            wrapperClassName="max-w-72"
                            disabled={busy || companyTypes.length === 0}
                            value={selected}
                            onChange={(event) => choose(event.currentTarget.value)}
                          >
                            <option value="">{own ? `${own.name} (famille proposée)` : kinds.size === 1 ? "Aucune : à préciser sur chaque brouillon" : "Familles proposées par article"}</option>
                            {companyTypes.filter((type) => type.id !== own?.id).map((type) => (
                              <option key={type.id} value={type.id}>{type.name}</option>
                            ))}
                          </NativeSelect>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <SupplyTypeGroups articles={toClassify} companyTypes={companyTypes} chosenRows={supplyTypeRows} onChoose={onSupplyTypeRows} />
          </section>
        ) : null}

        {active === "columns" ? <ColumnsPanel inspection={inspection} /> : null}

        {active === "duplicates" ? (
          <>
            {!duplicates && proposedAll.some(({ row }) => knownDuplicateRows.has(row)) ? (
              <Alert variant="warning">Des doublons signalés restent à examiner. Relancez la recherche après les corrections.</Alert>
            ) : null}
            <ArticleDuplicates proposed={proposedAll} idColumn={column("ID")} search={duplicates} onSearch={onDuplicateSearch} />
          </>
        ) : null}

        {active === "differences" ? (
          <section aria-labelledby="costing-workbook-differences-title" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="costing-workbook-differences-title" className="typo-h3">
                {`${formatCount(differences.length)} ${plural(differences.length, "article du catalogue diffère", "articles du catalogue diffèrent")} du classeur`}
              </h3>
              {pager}
            </div>
            <p className="text-sm text-muted-foreground">
              L’import ne modifie jamais un article déjà au catalogue. Un prix de référence se valide depuis sa fiche
              (« Examiner le prix »), où la décision est tracée.
            </p>
            <ExportButton label="Exporter les écarts" onExport={exportDifferences} />
            <div className="overflow-x-auto rounded-md border border-border">
              <table aria-labelledby="costing-workbook-differences-title" className="sheet-table w-full min-w-160 text-left text-sm">
                <thead className="border-b border-border text-xs">
                  <tr className="[&>th]:px-3 [&>th]:py-2.5">
                    <th scope="col">Ligne Excel</th>
                    <th scope="col">Article</th>
                    <th scope="col" className="text-right">Prix du classeur</th>
                    <th scope="col" className="text-right">Prix du catalogue</th>
                    <th scope="col">Unité</th>
                    <th scope="col"><span className="sr-only">Fiche</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {differences.slice(start, start + DECISIONS_PER_PAGE).map(({ row, article, product_id, unit_price_cents, unit, is_active }) => {
                    const priceDiffers = article.unit_price_cents > 0 && article.unit_price_cents !== unit_price_cents;
                    const unitDiffers = !article.unit_defaulted && foldText(article.unit) !== foldText(unit ?? "");
                    return (
                      <tr key={row} className="align-top wrap-anywhere [&>td]:px-3 [&>td]:py-2.5">
                        <td className="tabular-nums">{row}</td>
                        <td>
                          <p className="font-mono text-xs">{article.reference}</p>
                          <p>{article.designation}</p>
                          {is_active ? null : <Badge variant="neutral" size="sm">archivé</Badge>}
                        </td>
                        <td className={`text-right tabular-nums ${priceDiffers ? "font-semibold" : "text-muted-foreground"}`}>
                          {article.unit_price_cents === 0 ? "—" : formatEUR(article.unit_price_cents)}
                        </td>
                        <td className="text-right tabular-nums">{formatEUR(unit_price_cents)}</td>
                        <td className={unitDiffers ? "font-semibold" : "text-muted-foreground"}>
                          {unitDiffers ? `${article.unit} au classeur, ${unit || "aucune"} au catalogue` : article.unit}
                        </td>
                        <td>
                          <Link
                            href={`/dashboard/products?${new URLSearchParams({ product_id })}`}
                            prefetch={false}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                          >
                            Ouvrir la fiche <ExternalLinkIcon className="size-3" aria-hidden="true" />
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        {active === "issues" ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="typo-h3">
                {`${formatCount(report.issue_count)} ${plural(report.issue_count, "remarque", "remarques")} sur le classeur`}
              </h3>
              {pager}
            </div>
            <ExportButton label="Exporter les remarques" onExport={exportIssues} />
            <ul aria-label="Remarques sur le classeur" className="divide-y divide-border rounded-md border border-border px-3 text-sm">
              {issues.slice(start, start + DECISIONS_PER_PAGE).map((issue, index) => (
                <li key={`${issue.row}-${index}`} className="break-words py-2">
                  {`Ligne ${issue.row}${issue.reference ? ` · ${issue.reference}` : ""} : ${issue.message}`}
                </li>
              ))}
            </ul>
            {report.issue_count > issues.length ? (
              <p className="text-xs text-muted-foreground">
                {`Les ${formatCount(issues.length)} premières sur ${formatCount(report.issue_count)}.`}
              </p>
            ) : null}
          </>
        ) : null}
      </WorkbookReviewLayout>
      <AlertDialog open={Boolean(onValidate && pending)} onOpenChange={(open) => { if (!open) setPending(null); }}>
        <AlertDialogContent>
          <AlertDialogTitle>Valider les articles sélectionnés ?</AlertDialogTitle>
          <AlertDialogDescription>
            {pending?.rows.length === 1
              ? "L’article sélectionné sera ajouté au catalogue et validé."
              : `Les ${formatCount(pending?.rows.length ?? 0)} articles sélectionnés seront ajoutés au catalogue et validés.`}
          </AlertDialogDescription>
          {pending && !pendingValid ? (
            <Alert variant="warning">La sélection a changé. Fermez cette fenêtre et vérifiez le lot avant de confirmer.</Alert>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel>Annuler</AlertDialogCancel>
            <Button disabled={locked || !pendingValid} onClick={() => {
              if (!pending || !pendingValid) return;
              setPending(null);
              onValidate?.(pending.rows);
            }}>
              Confirmer la validation
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
