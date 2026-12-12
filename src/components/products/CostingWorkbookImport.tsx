"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from "react";

import Link from "next/link";
import { FileSpreadsheetIcon, FileUpIcon, Loader2, RefreshCwIcon, SparklesIcon } from "lucide-react";

import { takeWorkbookFile } from "./costing-workbook/file-handoff";
import { useDashboardAssistant } from "@/components/assistant/dock-context";
import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  COSTING_WORKBOOK_COLUMN_LABELS,
  COSTING_WORKBOOK_SHEET,
  costingWorkbookColumnsRefusal,
  costingWorkbookCompetingHeadersMessage,
  inspectCostingWorkbookColumns,
  type CostingWorkbookCompetingHeaders,
  type CostingWorkbookRecognisedColumn,
} from "@/lib/catalogue/costing-workbook";
import {
  COSTING_WORKBOOK_FORMAT,
  COSTING_WORKBOOK_SUPPLY_TYPE_UNKNOWN,
  costingWorkbookSupplierReferenceReportSchema,
  type CostingWorkbookImportReport,
  type CostingWorkbookSupplierReferenceReport,
} from "@/lib/catalogue/costing-workbook-contract";
import {
  isWorkbookCorrectionsSheet,
  readWorkbookCorrectionsFile,
  reapplyWorkbookJournal,
  SKIPPED_CORRECTION_LABELS,
  type RejectedWorkbookEdit,
  workbookJournalRows,
  WorkbookCorrectionsFileError,
} from "@/lib/catalogue/costing-workbook-corrections";
import {
  mergeWorkbookEdits,
  workbookEditEntries,
  type WorkbookEdit,
} from "@/lib/catalogue/costing-workbook-edits";
import {
  applyWorkbookFileEdits,
  COSTING_WORKBOOK_MAX_FILE_BYTES,
  CostingWorkbookFileError,
  costingWorkbookImportBody,
  readCostingWorkbookFile,
  workbookFileHiddenRows,
  workbookFileCostingShape,
  workbookFileOriginalRows,
  workbookFileRecognisedColumns,
  workbookFileSheet,
  workbookFileUnreadColumns,
  type CostingWorkbookRows,
} from "@/lib/catalogue/costing-workbook-file";
import { canAddToCatalogue } from "@/lib/catalogue/access";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { asRecord } from "@/lib/value-guards";

import type { DuplicateSearch } from "./costing-workbook/ArticleDuplicates";
import { ArticlePreview, importArticlesLabel, type ArticlePreviewSummary, type SupplyTypeChoices } from "./costing-workbook/ArticlePreview";
import { useWorkbookAssistantState, WorkbookAssistantProvider } from "./costing-workbook/assistant";
import { ColumnsPanel } from "./costing-workbook/ColumnsPanel";
import { CorrectionsJournal } from "./costing-workbook/CorrectionsJournal";
import { ExcludedRows, excludedRowEntries } from "./costing-workbook/ExcludedRows";
import { isReport, refusal, type Outcome } from "./costing-workbook/import-outcome";
import { validateImport, validateStoppedImport, type Feedback } from "./costing-workbook/import-validation";
import { articleImportRecap, ImportRecapDialog, supplierImportRecap } from "./costing-workbook/ImportRecap";
import { LeaveImportGuard } from "./costing-workbook/LeaveImportGuard";
import { RejectedWorkbookEdits } from "./costing-workbook/RejectedWorkbookEdits";
import { usePreviewQueue } from "./costing-workbook/preview-queue";
import { createWorkbookView } from "./costing-workbook/workbook-view";
import { RowExclusions } from "./costing-workbook/RowExclusions";
import { SkippedCorrections, type SkippedCorrection } from "./costing-workbook/SkippedCorrections";
import { formatCount, plural, usePreviewWait, WorkbookEditorProvider, type WorkbookReview } from "./costing-workbook/shared";
import { SupplierReferenceReview, type SupplierReviewSummary } from "./costing-workbook/SupplierReferenceReview";
import { useWorkbookColumnPreferences, WorkbookPreviewColumnDialog } from "./costing-workbook/WorkbookPreviewColumns";
import { WorkbookKitsPanel } from "./costing-workbook/WorkbookKitsPanel";
import { WorkbookPurchasesPanel } from "./costing-workbook/WorkbookPurchasesPanel";

/**
 * Imports a workbook of articles into the catalogue (TI-690, TI-711): the office's costing workbook (« bible de
 * chiffrage ») or any list of articles, its articles as drafts, then the supplier references of its articles. The
 * browser reads one sheet (« All_data » when the workbook has it, else the sheet it recognises best, which the
 * office can change), takes the usual headers of a list for their columns, and
 * asks the server for a preview (`confirm: false`, nothing written); the office reads what the import will do,
 * corrects in the screen what is wrong (a cell, a column, a supplier name), then confirms (`confirm: true`) with
 * the same rows. A correction changes the rows the screen holds, never the Excel file: the journal of
 * corrections says what to copy back into it.
 */

export type CostingWorkbookImportProps = {
  visible?: boolean;
  fileTicket?: string | null;
  catalogueHref: string;
  draftsHref: string;
  /** Drafts were created: the catalogue's list no longer holds. */
  onImported: () => void | Promise<void>;
  /** An import of either kind was confirmed: the list of imports has a new entry. */
  onImportRecorded?: () => void;
  /**
   * The list of recent imports: short and above the file picker until a file is read (`first`), whole and under the
   * page after (`last`).
   */
  recentImports?: (placement: "first" | "last") => ReactNode;
  /**
   * The recent imports are being read. Drawn above the tabs and the file picker, the list arriving would push them
   * down under the office's click: they wait for it (#738).
   */
  recentImportsPending?: boolean;
};

const ENDPOINT = "/api/catalogue/workbook-import";
const FILE_INPUT_ID = "costing-workbook-file";
const SHEET_SELECT_ID = "costing-workbook-sheet";
const CORRECTIONS_INPUT_ID = "costing-workbook-corrections-file";

const NETWORK_FAILURE = "Le serveur n’a pas répondu. Vérifiez la connexion, puis réessayez.";
/** After a confirmation whose answer never came or cannot be read: the write may have happened all the same. */
const MAYBE_RECORDED = "L’import a peut-être été enregistré malgré tout : « Actualiser l’aperçu » compare à nouveau le classeur au catalogue.";
/** The hour the recent imports show for an import, to name one started here. */
const IMPORT_HOUR = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" });
const UNREADABLE_FILE = "Ce fichier n’a pas pu être lu comme un classeur Excel.";
const UNREADABLE_PREVIEW = "L’aperçu n’a pas pu être calculé. Réessayez avec « Actualiser l’aperçu ».";
const NO_ROWS: ReadonlySet<number> = new Set();

/** What holds the whole screen; a preview being computed does not (lot 5): the office goes on correcting. */
type Phase = "idle" | "reading" | "choosing-columns" | "changing-catalogue" | "importing";

type Mode = "articles" | "supplier-references";
type Report = CostingWorkbookImportReport | CostingWorkbookSupplierReferenceReport;
type Replacement = {
  rows: CostingWorkbookRows; name: string; replay?: ReturnType<typeof reapplyWorkbookJournal>;
  /** The file the rows come from: kept to read its other sheets once it replaces the one on screen. */
  file?: File;
  /** Another sheet of the file on screen, not another file: the question before losing work says so. */
  sheetChange?: boolean;
};
/** A header taken for its column when the file was loaded: the correction that renames it, and what the file says. */
type RecognisedColumn = CostingWorkbookRecognisedColumn & { row: number };
type PendingColumnChoice = {
  fileName: string;
  originalHeader: readonly unknown[];
  rows: CostingWorkbookRows;
  inspection: ReturnType<typeof inspectCostingWorkbookColumns>;
  showPreview: () => void;
};
const INITIAL_SUPPLIER_REVIEW: WorkbookReview = { page: 0, view: "", search: "" };
const INITIAL_ARTICLE_REVIEW: WorkbookReview = { page: 0, view: "proposed", search: "" };

// Nothing is said while the columns dialog waits for the office: the screen does not work then.
const PHASE_LABELS: Record<Exclude<Phase, "idle" | "choosing-columns">, string> = {
  reading: "Lecture du classeur…",
  "changing-catalogue": "Mise à jour des fournisseurs…",
  importing: "Création des brouillons…",
};

/** The first preview of a sheet, with nothing on screen yet; then the quiet line while a newer one is computed. */
const FIRST_PREVIEW = "Comparaison avec le catalogue…";
const UPDATING_PREVIEW = "Mise à jour de l’aperçu…";
const UPDATING_ID = "costing-workbook-updating";

type PreviewAnswer = { mode: Mode; outcome: Outcome; formatRefusal: string | null };

/** The supply type the office gave to the articles of given sheet rows: those the reader could not classify. */
type SupplyTypeRows = Readonly<Record<number, string>>;
type RequestOptions = { selectedRows?: readonly number[]; expectedTenantId?: string; previewToken?: string; supplyTypes?: SupplyTypeChoices; supplyTypeRows?: SupplyTypeRows };

export function CostingWorkbookImport({
  catalogueHref,
  draftsHref,
  onImported,
  onImportRecorded,
  recentImports,
  recentImportsPending = false,
  visible = true,
  fileTicket,
}: Readonly<CostingWorkbookImportProps>) {
  // With the dashboard assistant, the shell keeps this page mounted while the office is elsewhere.
  const dock = useDashboardAssistant();
  const profile = useOptionalUserContext()?.profile;
  const isAdmin = profile?.tenant_role === "admin";
  // Without a profile (outside the dashboard) the server alone decides.
  const canImport = !profile || (profile.tenant_role !== null && canAddToCatalogue(profile.tenant_role));
  const [columnPreferences, setColumnPreferences, columnsChosen] = useWorkbookColumnPreferences(profile?.id);
  const [mode, setMode] = useState<Mode>("articles");
  const modeRef = useRef<Mode>("articles");
  const [fileName, setFileName] = useState<string | null>(null);
  /** The file on screen, kept to read another of its sheets: set only when a file replaces it, never on a cancel. */
  const fileRef = useRef<File | null>(null);
  /** The same file, for the other sheets the import reads beside the articles (dated prices, kits). */
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [recognised, setRecognised] = useState<RecognisedColumn[]>([]);
  /** Columns left to the office at load because several headers of the file could be them. */
  const [undecided, setUndecided] = useState<CostingWorkbookCompetingHeaders[]>([]);
  const undecidedRef = useRef<CostingWorkbookCompetingHeaders[]>([]);
  /** The sheet has the costing workbook's shape: read in its layout only, « Type_ligne » required. */
  const [costingShape, setCostingShape] = useState(false);
  const costingShapeRef = useRef(false);
  const [fileGeneration, setFileGeneration] = useState(0);
  /** The sheet as the file holds it, and the corrections made here: the import reads the first with the second. */
  const [baseRows, setBaseRows] = useState<CostingWorkbookRows | null>(null);
  const [edits, setEdits] = useState<WorkbookEdit[]>([]);
  /** The rows the office set aside, and those the file hid or filtered out in Excel that it has not reinstated. */
  const [ownExcluded, setOwnExcluded] = useState<ReadonlySet<number>>(NO_ROWS);
  const [fileHidden, setFileHidden] = useState<ReadonlySet<number>>(NO_ROWS);
  const [supplyTypeChoices, setSupplyTypeChoices] = useState<SupplyTypeChoices>(() => new Map());
  const [supplyTypeRows, setSupplyTypeRows] = useState<SupplyTypeRows>({});
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [duplicateSearch, setDuplicateSearch] = useState<DuplicateSearch | null>(null);
  /** A search ran on this sheet: once a correction drops it, it is to run again, not « non cherchés ». */
  const [duplicateSearchRan, setDuplicateSearchRan] = useState(false);
  const [knownDuplicateRows, setKnownDuplicateRows] = useState<ReadonlySet<number>>(new Set());
  const [phase, setRenderedPhase] = useState<Phase>("idle");
  const phaseRef = useRef<Phase>("idle");
  const [revision, setRevision] = useState(0);
  const revisionRef = useRef(0);
  const [dirtyEditors, setDirtyEditors] = useState<ReadonlySet<string>>(new Set());
  const [replacement, setReplacement] = useState<Replacement | null>(null);
  const [columnChoice, setColumnChoice] = useState<PendingColumnChoice | null>(null);
  const [recapOpen, setRecapOpen] = useState(false);
  const [articleSummary, setArticleSummary] = useState<ArticlePreviewSummary | null>(null);
  const [supplierSummary, setSupplierSummary] = useState<SupplierReviewSummary | null>(null);
  const layoutWorkbook = useRef<CostingWorkbookRows | null>(null);
  const [previews, setPreviews] = useState<Partial<Record<Mode, Report>>>({});
  const [results, setResults] = useState<Partial<Record<Mode, Report>>>({});
  const [supplierReview, setSupplierReview] = useState(INITIAL_SUPPLIER_REVIEW);
  const [articleReview, setArticleReview] = useState(INITIAL_ARTICLE_REVIEW);
  const [error, setError] = useState<string | null>(null);
  const [validationFeedback, setValidationFeedback] = useState<Feedback | null>(null);
  /** What became of the drafts of an « Importer et valider » that did not end: said until another file is chosen. */
  const [unfinishedValidations, setUnfinishedValidations] = useState<Feedback[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [skippedCorrections, setSkippedCorrections] = useState<SkippedCorrection[]>([]);
  const [rejectedWorkbookEdits, setRejectedWorkbookEdits] = useState<RejectedWorkbookEdit[]>([]);
  const fileNameRef = useRef<string | null>(null);
  const sheetNameRef = useRef<string>(COSTING_WORKBOOK_SHEET);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const correctionsInputRef = useRef<HTMLInputElement>(null);
  const aliveRef = useRef(true);
  // The previews asked for as the office corrects: the latest only reaches the screen (`preview-queue`).
  const previewQueue = usePreviewQueue<PreviewAnswer>(showPreview, {
    onError: (_, expected) => { if (isCurrentRevision(expected)) setError(UNREADABLE_PREVIEW); },
  });

  const assistant = useWorkbookAssistantState();
  // The sheet read once per change: the change computed it before setting its state (`previewWorkbookChanges`).
  const [workbookView] = useState(createWorkbookView);
  const view = useMemo(
    () => (baseRows ? workbookView(baseRows, edits, costingShape, ownExcluded, fileHidden) : null),
    [workbookView, baseRows, edits, costingShape, ownExcluded, fileHidden],
  );
  const mappedRows = view?.mapped ?? null;
  const inspection = view?.inspection ?? null;
  const headerRow = inspection?.headerRow ?? null;
  // Counted below the header row as the sheet is read now: a correction can move it.
  const excludedRows = view?.excluded ?? NO_ROWS;
  const hiddenExcluded = view?.hiddenExcluded ?? 0;
  const rows = view?.rows ?? null;
  const originalRows = useMemo(
    () => (baseRows ? workbookFileOriginalRows(baseRows, edits, headerRow) : null), [baseRows, edits, headerRow],
  );
  /** The sheet the rows were read from, and the sheets of the file the office can read instead. */
  const sheet = useMemo(() => (baseRows ? workbookFileSheet(baseRows) : null), [baseRows]);
  const sheetName = sheet?.name ?? COSTING_WORKBOOK_SHEET;
  // The headers taken for their column at load that are still read so: the office may have given one back, or
  // pointed its header elsewhere, in « Colonnes du classeur ». They are the file's doing, not corrections of the
  // office: neither listed in its journal nor asked about before leaving.
  const recognisedInPlace = useMemo(
    () => recognised.filter(({ row, index, column }) => edits.some((edit) => edit.row === row && edit.column === index && edit.value === column)),
    [recognised, edits],
  );
  // Headers that compete for a column the reader still misses: an optional one contested on the header row, or one
  // left undecided at load. A required one is the refusal's to say.
  const competing = useMemo(() => {
    if (!inspection) return [];
    const missing = new Set(inspection.missingOptional);
    return [...inspection.contested, ...undecided].filter(({ column }, index, all) =>
      missing.has(column) && all.findIndex((entry) => entry.column === column) === index);
  }, [inspection, undecided]);
  const ownEdits = useMemo(
    () => edits.filter((edit) => !recognisedInPlace.some(({ row, index }) => edit.row === row && edit.column === index)),
    [edits, recognisedInPlace],
  );
  const journal = useMemo(
    () => (originalRows && mappedRows ? workbookEditEntries(originalRows, ownEdits, headerRow, mappedRows) : []),
    [originalRows, mappedRows, ownEdits, headerRow],
  );

  function setPhase(next: Phase) {
    phaseRef.current = next;
    setRenderedPhase(next);
  }

  function advanceRevision() {
    revisionRef.current += 1;
    setRevision(revisionRef.current);
  }

  const isCurrentRevision = (expected: number) => aliveRef.current && revisionRef.current === expected;
  const setEditorDirty = useCallback((id: string, dirty: boolean) => {
    setDirtyEditors((previous) => {
      if (previous.has(id) === dirty) return previous;
      const next = new Set(previous);
      if (dirty) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  // Leaving the page discards a preview (the queue aborts it). A confirmed write should finish.
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  // Rows hidden or filtered out in Excel start excluded: they are the file's doing, the other exclusions the office's.
  const ownExclusions = ownExcluded.size;
  const fileHiddenCount = useMemo(() => (baseRows ? workbookFileHiddenRows(baseRows).length : 0), [baseRows]);
  // Against the sheet as it is mapped now: a far column the office has pointed to another header is no longer missed.
  const unreadColumns = useMemo(
    () => (baseRows && inspection ? workbookFileUnreadColumns(baseRows, inspection) : null), [baseRows, inspection],
  );

  // The office's own work, which lives in this page only: corrections (a duplicate's « c'est cet article » is one),
  // rows set aside, rows hidden in Excel taken back (left out again on return), families chosen, references ignored.
  // Headers read at load and rows hidden in Excel are the file's.
  const holdsOwnWork = ownEdits.length > 0 || ownExclusions > 0 || rejectedWorkbookEdits.length > 0
    || fileHidden.size < fileHiddenCount
    || supplyTypeChoices.size > 0 || Object.keys(supplyTypeRows).length > 0 || dismissed.size > 0;

  // The recap belongs to the page shown: hidden with it, it does not come back on return.
  useEffect(() => { if (!visible) setRecapOpen(false); }, [visible]);

  const isBusy = phase !== "idle";
  // What reads the preview's counts or the sheet's columns waits for the preview of the latest change.
  const locked = isBusy || previewQueue.pending;
  const editorDirty = dirtyEditors.size > 0;
  const preview = previews[mode];
  const result = results[mode];

  const supplierMode = mode === "supplier-references";

  async function send(
    targetMode: Mode, currentRows: CostingWorkbookRows, confirm: boolean, options: RequestOptions = {}, signal?: AbortSignal,
  ): Promise<Outcome> {
    const forSuppliers = targetMode === "supplier-references";
    let body: string;
    try {
      body = costingWorkbookImportBody(currentRows, confirm, {
        ...(forSuppliers
          ? { preview_token: options.previewToken }
          : {
            selected_rows: options.selectedRows,
            expected_tenant_id: options.expectedTenantId,
            supply_type_families: options.supplyTypes?.size
              ? [...options.supplyTypes].map(([family_code, supply_type_id]) => ({ family_code, supply_type_id }))
              : undefined,
            supply_type_rows: options.supplyTypeRows && Object.keys(options.supplyTypeRows).length > 0
              ? Object.entries(options.supplyTypeRows).map(([row, supply_type_id]) => ({ row: Number(row), supply_type_id }))
              : undefined,
          }),
        // Kept with a confirmed import, so that the office recognises it among its imports.
        source_name: confirm ? fileNameRef.current?.slice(0, 255) : undefined,
        // The server then refuses, as this screen does, a costing-shaped sheet whose « Type_ligne » is missing.
        layout: costingShapeRef.current ? "costing" : "list",
      }, sheetNameRef.current);
    } catch (bodyError) {
      const message = bodyError instanceof CostingWorkbookFileError ? bodyError.message : UNREADABLE_FILE;
      return { ok: false, aborted: false, message, retry: false, stale: false, code: null, lost: false };
    }
    try {
      const response = await fetch(forSuppliers ? ENDPOINT + "/supplier-references" : ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        cache: "no-store",
        signal,
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) return refusal(response.status, payload, sheetNameRef.current);
      const data = asRecord(payload)?.data;
      if (forSuppliers) {
        const report = costingWorkbookSupplierReferenceReportSchema.safeParse(data);
        if (report.success) return { ok: true, report: report.data };
      } else if (isReport(data)) {
        return { ok: true, report: data };
      }
      return { ok: false, aborted: false, message: "Réponse inattendue du serveur. Réessayez dans un instant.", retry: true, stale: false, code: null, lost: true };
    } catch {
      if (signal?.aborted) return { ok: false, aborted: true };
      return { ok: false, aborted: false, message: NETWORK_FAILURE, retry: true, stale: false, code: null, lost: true };
    }
  }

  async function refreshCatalogue() {
    try {
      await onImported();
    } catch {
      if (aliveRef.current) setError("Les brouillons sont créés, mais la liste n’a pas pu être actualisée.");
    }
  }

  /**
   * Asks for the preview of the rows as they are now, for the current revision. A change (`coalesce`) waits for the
   * next one a moment; the screen stays usable meanwhile, and the preview on screen stays until the new one comes.
   */
  function runPreview(
    targetMode: Mode,
    currentRows: CostingWorkbookRows,
    choices: SupplyTypeChoices = supplyTypeChoices,
    rowChoices: SupplyTypeRows = supplyTypeRows,
    { coalesce = false }: { coalesce?: boolean } = {},
  ) {
    setPhase("idle");
    // A sheet of the costing workbook's shape without its « Type_ligne » would be read as a list: nothing is sent
    // until the office points that column.
    const inspected = inspectCostingWorkbookColumns(currentRows, { costingShape: costingShapeRef.current });
    // A required column left undecided at load is refused with the headers that compete for it.
    const shaped = { ...inspected, contested: [...inspected.contested, ...undecidedRef.current] };
    const formatRefusal = costingWorkbookColumnsRefusal(shaped, sheetNameRef.current);
    if (shaped.missingRequired.includes("Type_ligne")) {
      previewQueue.cancel();
      setPreviews((previous) => ({ ...previous, [targetMode]: undefined }));
      setError(formatRefusal);
      return;
    }
    setError(null);
    previewQueue.request(revisionRef.current, async (signal) => ({
      mode: targetMode, formatRefusal,
      outcome: await send(targetMode, currentRows, false, { supplyTypes: choices, supplyTypeRows: rowChoices }, signal),
    }), { immediate: !coalesce });
  }

  /** The answer of the latest preview asked for: an older one never comes here (`preview-queue`). */
  function showPreview({ mode: targetMode, outcome, formatRefusal }: PreviewAnswer, expected: number) {
    if (!isCurrentRevision(expected) || (!outcome.ok && outcome.aborted)) return;
    if (outcome.ok) {
      setPreviews((previous) => ({ ...previous, [targetMode]: outcome.report }));
    } else {
      // A preview left on screen while this one was computed no longer holds.
      setPreviews((previous) => ({ ...previous, [targetMode]: undefined }));
      if (outcome.code === COSTING_WORKBOOK_SUPPLY_TYPE_UNKNOWN) forgetSupplyTypes();
      // A sheet without its reference or its designation, or with headers that compete for one: the screen knows
      // which sheet it is and where the office points the column, the server's sentence names neither.
      setError((outcome.code === COSTING_WORKBOOK_FORMAT ? formatRefusal : null) ?? outcome.message);
    }
  }

  function forgetSupplyTypes() {
    setSupplyTypeChoices(new Map());
    setSupplyTypeRows({});
  }

  /** One supply type for the articles of these rows, or none again: the preview counts the drafts left without. */
  function chooseSupplyTypeRows(choices: ReadonlyArray<{ rows: readonly number[]; supplyTypeId: string | null }>) {
    if (!rows || isBusy || choices.length === 0) return;
    advanceRevision();
    const next = { ...supplyTypeRows };
    for (const { rows: sheetRows, supplyTypeId } of choices) {
      for (const row of sheetRows) {
        if (supplyTypeId) next[row] = supplyTypeId;
        else delete next[row];
      }
    }
    setSupplyTypeRows(next);
    runPreview("articles", rows, supplyTypeChoices, next, { coalesce: true });
  }

  function changeMode(choice: Mode) {
    if (choice === mode || locked) return;
    function showMode() {
      modeRef.current = choice;
      setMode(choice);
      if (!rows) return;
      setError(null);
      if (!previews[choice] && !results[choice]) runPreview(choice, rows);
      else setPhase("idle");
    }
    if (choice === "articles" && fileName && baseRows && rows && offerColumnChoice(fileName, baseRows, rows, showMode)) return;
    showMode();
  }

  /** The same sheet against the catalogue as it is now: after a fix made in the catalogue, or to see an import's rest. */
  function refresh() {
    if (!rows || locked || phaseRef.current !== "idle" || previewQueue.isPending() || !isCurrentRevision(revision) || modeRef.current !== mode) return;
    refreshPreview(rows);
  }

  function refreshPreview(currentRows: CostingWorkbookRows) {
    // The preview on screen stays until the new one replaces it: the office keeps its place in the list.
    setPreviews((previous) => ({ [mode]: previous[mode] }));
    setResults((previous) => ({ ...previous, [mode]: undefined }));
    runPreview(mode, currentRows);
  }

  /** Hold the workbook in place until the catalogue write can be reflected in its preview. */
  async function changeCatalogue(write: () => Promise<void>) {
    if (!rows || phaseRef.current !== "idle" || previewQueue.isPending() || !isCurrentRevision(revision) || modeRef.current !== mode) return;
    setPhase("changing-catalogue");
    try {
      await write();
    } catch (failure) {
      if (isCurrentRevision(revision)) setPhase("idle");
      throw failure;
    }
    if (isCurrentRevision(revision)) refreshPreview(rows);
  }

  /** The journal changed: every preview read the sheet without it, and a result is no longer what the screen shows. */
  function commitEdits(nextEdits: WorkbookEdit[]) {
    if (!baseRows || isBusy || phaseRef.current !== "idle" || !isCurrentRevision(revision)) return;
    previewWorkbookChanges(baseRows, nextEdits);
  }

  function previewWorkbookChanges(
    base: CostingWorkbookRows,
    nextEdits: WorkbookEdit[],
    { exclusions, onApply }: {
      exclusions?: { own: ReadonlySet<number>; hidden: ReadonlySet<number> }; onApply?: () => void;
    } = {},
  ) {
    // The rows left out, against the header row of the corrected sheet: the render of this change is given the same.
    const { inspection: nextInspection, rows: nextRows } = workbookView(
      base, nextEdits, costingShape, exclusions?.own ?? ownExcluded, exclusions?.hidden ?? fileHidden,
    );
    const readable = nextInspection.missingRequired.length === 0;
    // A preview is drawn from the rows: once they lose a required column (a header mapping undone), the one on
    // screen can no longer be read against them, and the next answer is the format refusal. Otherwise it stays until
    // the new one replaces it, a row set aside or taken back included: the office keeps its place in the table.
    const canKeepPreview = readable;
    function showPreview() {
      onApply?.();
      advanceRevision();
      setDuplicateSearch(null);
      setEdits(nextEdits);
      setPreviews((previous) => (canKeepPreview ? { [mode]: previous[mode] } : {}));
      setResults({});
      runPreview(mode, nextRows, supplyTypeChoices, supplyTypeRows, { coalesce: true });
    }
    if (mode === "articles" && fileName && readable && inspection?.missingRequired.length
      && offerColumnChoice(fileName, base, nextRows, showPreview)) return;
    showPreview();
  }

  function changeRowExclusions(own: ReadonlySet<number>, hidden: ReadonlySet<number>) {
    if (!baseRows || !rows || editorDirty || phaseRef.current !== "idle" || !isCurrentRevision(revision)) return false;
    setOwnExcluded(own);
    setFileHidden(hidden);
    setKnownDuplicateRows(new Set());
    // The search drops with the rows it read; it ran on this sheet all the same, and is to run again.
    setNotice(null);
    previewWorkbookChanges(baseRows, edits, { exclusions: { own, hidden } });
    return true;
  }

  /** Rows the office sets aside: proposed by the analysis, or one row of the preview. */
  function excludeRows(selection: readonly number[]) {
    return changeRowExclusions(new Set([...ownExcluded, ...selection]), fileHidden);
  }

  /**
   * Rows back into the import, or all of them (null). Reinstated, a hidden row is a row like the others: leaving it
   * out again is the office's own exclusion.
   */
  function reinstateRows(selection: readonly number[] | null) {
    if (!selection) return changeRowExclusions(NO_ROWS, NO_ROWS);
    const back = new Set(selection);
    return changeRowExclusions(
      new Set([...ownExcluded].filter((row) => !back.has(row))), new Set([...fileHidden].filter((row) => !back.has(row))),
    );
  }

  function applyEdits(added: WorkbookEdit[]) {
    if (!baseRows || added.length === 0) return;
    setNotice(null);
    setSkippedCorrections([]);
    commitEdits(mergeWorkbookEdits(workbookFileOriginalRows(baseRows, [...edits, ...added], headerRow), edits, added));
  }

  function chooseSupplyType(family: string, supplyTypeId: string | null) {
    if (!rows || isBusy) return;
    advanceRevision();
    const next = new Map(supplyTypeChoices);
    if (supplyTypeId) next.set(family, supplyTypeId);
    else next.delete(family);
    setSupplyTypeChoices(next);
    runPreview("articles", rows, next, supplyTypeRows, { coalesce: true });
  }

  async function chooseFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    if (!file || locked || editorDirty || phaseRef.current !== "idle" || previewQueue.isPending()) return;
    setError(null);
    if (!/\.xls[xm]$/i.test(file.name)) {
      setError("Choisissez un fichier .xlsm ou .xlsx.");
      return;
    }
    if (file.size > COSTING_WORKBOOK_MAX_FILE_BYTES) {
      setError("Ce fichier dépasse 20 Mo : l’import n’en lit pas de plus lourd.");
      return;
    }
    await loadWorkbook(file);
  }

  /** Reads a file, or with `wanted` another sheet of the file on screen: either replaces the sheet the screen holds. */
  async function loadWorkbook(file: File, wanted?: string) {
    const expected = revisionRef.current;
    setPhase("reading");
    try {
      const next: Replacement = {
        rows: await readCostingWorkbookFile(await file.arrayBuffer(), wanted), name: file.name, sheetChange: wanted !== undefined, file,
      };
      if (!isCurrentRevision(expected)) return;
      // A corrections file exported from here has its own button: read as a workbook, it would replace the preview.
      if (isWorkbookCorrectionsSheet(next.rows)) {
        throw new CostingWorkbookFileError("Ce fichier est un fichier de corrections, pas un classeur d’articles.");
      }
      // Corrections and exclusions are addressed by the rows of one sheet: another sheet of the file starts without
      // them, after a question. Another file may take the corrections over where they still match.
      if (next.sheetChange && holdsOwnWork) {
        setReplacement(next);
      } else if (ownEdits.length > 0 && originalRows && mappedRows) {
        // Checked on the rows as the reader will see them, the usual headers of a list read as their columns, as the
        // corrections were exported.
        const prepare = workbookFileCostingShape(next.rows) ? undefined : (rows: CostingWorkbookRows) => workbookFileRecognisedColumns(rows).edits;
        setReplacement({ ...next, replay: reapplyWorkbookJournal(workbookJournalRows(journal, originalRows, mappedRows), next.rows, prepare) });
      } else if (holdsOwnWork) {
        setReplacement(next);
      } else {
        configureWorkbook(next, false);
      }
    } catch (readError) {
      if (!isCurrentRevision(expected)) return;
      setPhase("idle");
      setError(readError instanceof CostingWorkbookFileError ? readError.message : UNREADABLE_FILE);
    }
  }

  const receivedTicket = useRef<string | null>(null);
  const openTransferredWorkbook = useEffectEvent((ticket: string) => {
    if (!profile || receivedTicket.current === ticket) return;
    receivedTicket.current = ticket;
    const file = takeWorkbookFile(ticket, profile);
    if (!file) {
      setError("Le fichier n’est plus disponible dans cet onglet. Sélectionnez-le à nouveau.");
      return;
    }
    // Use the ordinary replacement path so a pending journal of corrections is never silently discarded.
    setError(null);
    void loadWorkbook(file);
  });
  useEffect(() => {
    if (fileTicket && visible && canImport && profile && !locked && !editorDirty && !replacement && !recapOpen) {
      openTransferredWorkbook(fileTicket);
    }
  }, [fileTicket, visible, canImport, profile, locked, editorDirty, replacement, recapOpen]);

  function chooseSheet(wanted: string) {
    const file = fileRef.current;
    if (!file || wanted === sheet?.name || locked || editorDirty || phaseRef.current !== "idle" || previewQueue.isPending()) return;
    setError(null);
    void loadWorkbook(file, wanted);
  }

  /**
   * The corrections a workbook starts with: those of the office taken over from the sheet it replaces, and the
   * usual headers of a list read as their columns, for the columns the sheet then still misses.
   */
  function startingEdits(next: Replacement, keep: boolean) {
    const own = keep ? next.replay?.edits ?? [] : [];
    // The costing workbook's shape: its office points a renamed header itself, nothing is read at load.
    if (workbookFileCostingShape(next.rows)) return { edits: own, recognised: [], undecided: [] };
    const { columns, edits: renames, undecided: left } = workbookFileRecognisedColumns(applyWorkbookFileEdits(next.rows, own));
    return {
      edits: [...renames, ...own], recognised: columns.map((column, index) => ({ ...column, row: renames[index].row })), undecided: left,
    };
  }

  function configureWorkbook(next: Replacement, keep: boolean) {
    if (mode === "articles" && offerColumnChoice(
      next.name, next.rows, applyWorkbookFileEdits(next.rows, startingEdits(next, keep).edits),
      () => replaceWorkbook(next, keep),
    )) return;
    replaceWorkbook(next, keep);
  }

  /** The display dialog, on a first workbook only: once a display is chosen, a workbook goes straight to its preview. */
  function offerColumnChoice(fileName: string, workbook: CostingWorkbookRows, rows: CostingWorkbookRows, showPreview: () => void) {
    if (layoutWorkbook.current === workbook || columnsChosen) return false;
    const inspection = inspectCostingWorkbookColumns(rows, { costingShape: workbookFileCostingShape(workbook) });
    if (inspection.missingRequired.length > 0 || inspection.headerRow === null) return false;
    setReplacement(null);
    setPhase("choosing-columns");
    setColumnChoice({
      fileName, rows, inspection, originalHeader: workbook[inspection.headerRow - 1] ?? [],
      showPreview: () => { layoutWorkbook.current = workbook; showPreview(); },
    });
    return true;
  }

  function replaceWorkbook(next: Replacement, keep: boolean) {
    const reapplied = keep ? next.replay : undefined;
    const kept = reapplied?.edits ?? [];
    const { edits: nextEdits, recognised: nextRecognised, undecided: nextUndecided } = startingEdits(next, keep);
    if (layoutWorkbook.current !== next.rows) layoutWorkbook.current = null;
    advanceRevision();
    setReplacement(null);
    setColumnChoice(null);
    setBaseRows(next.rows);
    setFileName(next.name);
    setFileGeneration((current) => current + 1);
    assistant.loadProviders();
    fileNameRef.current = next.name;
    if (next.file) {
      fileRef.current = next.file;
      setSourceFile(next.file);
    }
    sheetNameRef.current = workbookFileSheet(next.rows)?.name ?? COSTING_WORKBOOK_SHEET;
    costingShapeRef.current = workbookFileCostingShape(next.rows);
    setCostingShape(costingShapeRef.current);
    setRecognised(nextRecognised);
    undecidedRef.current = nextUndecided;
    setUndecided(nextUndecided);
    setEdits(nextEdits);
    // Every row the file hides is kept: whether it is a row of the import depends on the header row, which a
    // correction may move.
    const hidden: ReadonlySet<number> = new Set(workbookFileHiddenRows(next.rows));
    const { rows: firstRows } = workbookView(next.rows, nextEdits, costingShapeRef.current, NO_ROWS, hidden);
    setOwnExcluded(NO_ROWS);
    setFileHidden(hidden);
    forgetSupplyTypes();
    setDismissed(new Set());
    setDuplicateSearch(null);
    setDuplicateSearchRan(false);
    setKnownDuplicateRows(new Set());
    setPreviews({});
    setResults({});
    setSupplierReview(INITIAL_SUPPLIER_REVIEW);
    setArticleReview(INITIAL_ARTICLE_REVIEW);
    setSkippedCorrections([]);
    setUnfinishedValidations([]);
    if (reapplied?.skipped.length) setRejectedWorkbookEdits((previous) => [...previous, ...reapplied.skipped]);
    setNotice(reapplied ? `${formatCount(kept.length)} ${plural(kept.length, "correction reprise", "corrections reprises")}, ${formatCount(reapplied.skipped.length)} écartées.` : null);
    runPreview(mode, firstRows, new Map(), {});
  }

  /** A corrections file exported from this screen and filled by the office: each filled line corrects its cell. */
  async function chooseCorrectionsFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    event.target.value = "";
    if (!file || !baseRows || !mappedRows || locked || editorDirty || phaseRef.current !== "idle" || previewQueue.isPending()) return;
    if (file.size > COSTING_WORKBOOK_MAX_FILE_BYTES) {
      setError("Ce fichier de corrections dépasse 20 Mo.");
      return;
    }
    const expected = revisionRef.current;
    setPhase("reading");
    setError(null);
    setNotice(null);
    setSkippedCorrections([]);
    try {
      const read = await readWorkbookCorrectionsFile(await file.arrayBuffer(), mappedRows);
      if (!isCurrentRevision(expected)) return;
      setPhase("idle");
      setSkippedCorrections(read.skipped);
      const left = Object.entries(SKIPPED_CORRECTION_LABELS).flatMap(([reason, label]) => {
        const count = read.skipped.filter((entry) => entry.reason === reason).length;
        return count ? [`${formatCount(count)} ${plural(count, "écartée", "écartées")} : ${label}`] : [];
      }).join(" ; ");
      if (read.edits.length === 0) {
        setNotice(`Aucune correction à appliquer dans ce fichier${left ? ` (${left})` : " : la colonne « Correction à renseigner » est vide"}.`);
        return;
      }
      const original = workbookFileOriginalRows(baseRows, [...edits, ...read.edits], headerRow);
      const correctionNotice = `${formatCount(read.edits.length)} ${plural(read.edits.length, "correction lue", "corrections lues")} dans ${file.name}${left ? ` ; ${left}` : ""}.`;
      previewWorkbookChanges(baseRows, mergeWorkbookEdits(original, edits, read.edits), {
        onApply: () => setNotice(correctionNotice),
      });
    } catch (readError) {
      if (!isCurrentRevision(expected)) return;
      setPhase("idle");
      setError(readError instanceof WorkbookCorrectionsFileError ? readError.message : "Ce fichier de corrections n’a pas pu être lu.");
    }
  }

  const supplierReport = result && "for_decision" in result
    ? result : preview && "for_decision" in preview ? preview : null;
  const articleResult = result && "new_articles" in result ? result : null;
  const articlePreview = preview && "new_articles" in preview ? preview : null;
  const toImport = articlePreview?.new_articles ?? supplierReport?.to_import ?? 0;

  async function runImport(selectedRows?: readonly number[]) {
    setRecapOpen(false);
    // Never on a preview of another revision: one is asked for and not answered yet.
    if (!visible || !rows || !preview || toImport === 0 || locked || editorDirty || phaseRef.current !== "idle" || previewQueue.isPending()) return;
    // Every confirmation of drafts names the company it was previewed in: the server refuses another one.
    const expectedTenantId = articlePreview?.review_tenant_id;
    if (selectedRows && (!isAdmin || !expectedTenantId || selectedRows.length === 0)) return;
    setValidationFeedback(null);
    setPhase("importing");
    setError(null);
    setNotice(null);
    setSkippedCorrections([]);
    // A write can change the catalogue that the other mode's preview was based on.
    setPreviews({ [mode]: preview });
    const startedImport = `l’import « ${fileNameRef.current ?? "sans nom"} » lancé à ${IMPORT_HOUR.format(new Date())}`;
    const outcome = await send(mode, rows, true, {
      selectedRows,
      expectedTenantId,
      previewToken: supplierReport?.preview_token ?? undefined,
      supplyTypes: supplyTypeChoices,
      supplyTypeRows,
    });
    let validation: Feedback | null = null;
    let unfinished: Feedback | null = null;
    if (selectedRows && outcome.ok && "new_articles" in outcome.report) {
      const report = outcome.report;
      validation = report.confirmed && report.import_batch_id && report.new_articles === selectedRows.length
        ? await validateImport(report.import_batch_id, report.new_articles, "Vérifiez l’état du lot dans les imports récents.")
        : { text: "L’import ne correspond plus à la sélection. Vérifiez le lot dans les imports récents.", failed: true };
    } else if (selectedRows && !outcome.ok && !outcome.aborted && outcome.retry) {
      // The office asked for validated articles. The drafts an import created before it stopped are validated
      // now: the retry creates and validates the others only. Drafts left as they are belong to a named import.
      const created = outcome.created;
      if (created?.import_batch_id && created.new_articles > 0) {
        unfinished = await validateStoppedImport(created.import_batch_id, created.new_articles, startedImport);
      } else if (outcome.lost) {
        unfinished = {
          text: `Si des brouillons ont été créés, ils ne sont pas validés : retrouvez-les dans ${startedImport}, à valider depuis les imports récents.`,
          failed: true,
        };
      }
    }
    if (!outcome.ok && outcome.aborted) return;
    // A confirmation that failed otherwise than by a refusal of the file: the catalogue may have changed, an
    // import may be recorded in part (stopped half-way) or, when the answer is lost, whole.
    const retryable = !outcome.ok && outcome.retry;
    if (retryable) onImportRecorded?.();
    if (!aliveRef.current) {
      if (!supplierMode && (outcome.ok || retryable)) await refreshCatalogue();
      return;
    }
    setPhase("idle");
    if (outcome.ok) {
      setPreviews(selectedRows ? { articles: preview } : {});
      // New drafts are articles the references can now attach to: a result of the references shown before them
      // no longer says what is left to import.
      setResults((previous) => (supplierMode ? { ...previous, [mode]: outcome.report } : { [mode]: outcome.report }));
      onImportRecorded?.();
      setValidationFeedback(validation);
      if (selectedRows) runPreview("articles", rows);
      if (!supplierMode) await refreshCatalogue();
      return;
    }
    if (outcome.code === COSTING_WORKBOOK_SUPPLY_TYPE_UNKNOWN) forgetSupplyTypes();
    // The server's own sentence says what happened; without it, the write may have happened all the same.
    setError(retryable && outcome.lost ? `${outcome.message} ${MAYBE_RECORDED}` : outcome.message);
    if (unfinished) setUnfinishedValidations((previous) => (previous.some(({ text }) => text === unfinished.text) ? previous : [...previous, unfinished]));
    if (retryable) {
      // The catalogue may have changed, or the response may have been lost after a successful write: the preview
      // of before no longer says what is left to import.
      setPreviews({});
      if (!supplierMode) await refreshCatalogue();
    }
  }

  function pickFile() {
    const input = fileInputRef.current;
    if (!input) return;
    // A browser stays silent when the same path is chosen again: the workbook saved under its own name after a
    // correction would not be read. Emptied first, any choice is a new one.
    input.value = "";
    input.click();
  }

  const recap = !preview || (result && supplierMode) ? null : supplierReport && supplierMode
    ? supplierImportRecap({ report: supplierReport, excludedRows: excludedRows.size, hiddenRows: hiddenExcluded, corrections: journal.length, summary: supplierSummary })
    : articlePreview && !supplierMode
      ? articleImportRecap({
        articles: toImport, withoutFamily: articlePreview.without_supply_type, excludedRows: excludedRows.size, hiddenRows: hiddenExcluded,
        corrections: journal.length, summary: articleSummary,
      })
      : null;
  const importLabel = supplierMode ? `Importer ${formatCount(toImport)} ${toImport > 1 ? "références" : "référence"}` : importArticlesLabel(toImport);
  // The reader cannot start without its required columns: the office points them to their headers here.
  const columnsToMap = inspection && !preview && !result && !locked && inspection.missingRequired.length > 0 ? inspection : null;

  // One line under the tabs while the page works or waits: the rest is said under the pinned block.
  const statusLine = phase !== "idle" && phase !== "choosing-columns"
    ? (supplierMode && phase === "importing" ? "Enregistrement des références…" : PHASE_LABELS[phase])
    : previewQueue.pending && !preview ? FIRST_PREVIEW : null;
  // A newer preview is computed under the one on screen: said once per update, quietly, without covering the table.
  const updating = !statusLine && previewQueue.pending;
  const waitingFor = updating ? UPDATING_ID : undefined;
  const fileWait = usePreviewWait(updating);
  const aiWait = usePreviewWait(updating);

  return (
    <WorkbookAssistantProvider value={assistant}>
    <section aria-labelledby="costing-workbook-title" className="w-full min-w-0">
      <PageHeader
        title={<span id="costing-workbook-title">Importer des articles depuis Excel</span>}
        // Said only to whom may import: the others read the alert below, not an invitation.
        description={canImport ? `Choisissez votre classeur d’articles (.xlsx ou .xlsm, ${formatCount(COSTING_WORKBOOK_MAX_FILE_BYTES / (1024 * 1024))} Mo au plus). `
          + "L’import crée des articles en brouillon ; les articles déjà au catalogue ne sont pas modifiés. "
          + "Les références fournisseur se reprennent ensuite, dans le second onglet." : undefined}
        breadcrumbs={[
          { label: "Produits", href: phase === "importing" ? undefined : catalogueHref },
          { label: "Import du classeur" },
        ]}
      />
      {/* Before any file, the imports already made come first: the office may come back to one of them. */}
      {!baseRows && recentImports ? <div className="mb-6">{recentImports("first")}</div> : null}
      {canImport && !baseRows && recentImportsPending ? (
        <div role="status" className="space-y-4">
          <span className="sr-only">Chargement des imports récents…</span>
          <Skeleton aria-hidden="true" className="h-9 w-80 max-w-full" />
          <Skeleton aria-hidden="true" className="h-24 w-full" />
        </div>
      ) : canImport ? (
      <>
      <input
        ref={fileInputRef}
        id={FILE_INPUT_ID}
        type="file"
        accept=".xlsm,.xlsx,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        aria-label="Fichier Excel"
        disabled={locked || editorDirty}
        onChange={(event) => void chooseFile(event)}
        hidden
      />
      <input
        ref={correctionsInputRef}
        id={CORRECTIONS_INPUT_ID}
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        aria-label="Fichier de corrections"
        disabled={locked || editorDirty || !rows}
        onChange={(event) => void chooseCorrectionsFile(event)}
        hidden
      />
      <Tabs
        value={mode}
        onValueChange={(value) => {
          if (value === "articles" || value === "supplier-references") changeMode(value);
        }}
        className="min-w-0 gap-4"
      >
        {/* Pinned from a laptop's width: the tabs, the file read, the main action and one line of status. */}
        <div className="space-y-2 border-b border-border bg-background pb-2 lg:sticky lg:top-(--shell-top-offset) lg:z-10 lg:pt-2">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <TabsList aria-label="Type d’import" variant="line" className="h-auto! max-w-full flex-wrap justify-start p-0">
              <TabsTrigger value="articles" disabled={locked && supplierMode} aria-describedby={waitingFor} className="min-h-9 px-4">
                Articles en brouillon
              </TabsTrigger>
              <TabsTrigger value="supplier-references" disabled={locked && !supplierMode} aria-describedby={waitingFor} className="min-h-9 px-4">
                Références fournisseur
              </TabsTrigger>
            </TabsList>
            <div className="flex flex-wrap gap-2">
              {rows ? null : (
                <Button
                  variant="outline"
                  disabled={locked || editorDirty}
                  leftIcon={<FileSpreadsheetIcon aria-hidden="true" />}
                  onClick={pickFile}
                >
                  Choisir un fichier Excel
                </Button>
              )}
              {articleResult ? (
                <Link className={buttonVariants()} href={draftsHref}>
                  Voir les brouillons
                </Link>
              ) : null}
              {preview && (!result || !supplierMode) ? (
                <Button
                  loading={phase === "importing"}
                  disabled={locked || editorDirty || toImport === 0}
                  aria-describedby={waitingFor}
                  onClick={() => setRecapOpen(true)}
                >
                  {importLabel}
                </Button>
              ) : null}
            </div>
          </div>

          {fileName && baseRows ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <p className="min-w-0 text-xs text-muted-foreground wrap-anywhere">
                {`${fileName} · ${formatCount(baseRows.length)} ${plural(baseRows.length, "ligne lue", "lignes lues")} dans l’onglet « ${sheetName} »`}
              </p>
              {sheet && sheet.names.length > 1 ? (
                <div className="flex items-center gap-2">
                  <label htmlFor={SHEET_SELECT_ID} className="text-xs text-muted-foreground">Onglet lu</label>
                  <NativeSelect
                    id={SHEET_SELECT_ID}
                    size="sm"
                    wrapperClassName="max-w-56"
                    value={sheet.name}
                    disabled={locked || editorDirty}
                    aria-describedby={waitingFor}
                    onChange={(event) => chooseSheet(event.currentTarget.value)}
                  >
                    {sheet.names.map((name) => <option key={name} value={name}>{name}</option>)}
                  </NativeSelect>
                </div>
              ) : null}
            </div>
          ) : null}

          <div aria-live="polite" className="empty:hidden">
            {statusLine ? (
              <p className="flex items-center gap-2 text-sm text-info">
                <Loader2 aria-hidden="true" className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />
                {statusLine}
              </p>
            ) : null}
            {updating ? <p id={UPDATING_ID} className="text-sm text-muted-foreground">{UPDATING_PREVIEW}</p> : null}
            {/* Both are said while a cell is typed in during an update: the next one waits for neither. */}
            {!statusLine && editorDirty && preview && (!result || !supplierMode) ? (
              <p className="text-sm text-muted-foreground">Validez ou annulez la cellule en cours de correction.</p>
            ) : null}
          </div>
        </div>

        {/* In the flow under the pinned block: what the office reads once, and the other actions on the file. */}
        <div className="space-y-4 empty:hidden">
          {rows ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={locked || editorDirty}
                aria-describedby={fileWait.describedBy}
                leftIcon={<FileSpreadsheetIcon aria-hidden="true" />}
                onClick={pickFile}
              >
                Changer de fichier Excel
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={locked}
                aria-describedby={fileWait.describedBy}
                leftIcon={<RefreshCwIcon aria-hidden="true" />}
                title="Comparer à nouveau ce classeur au catalogue, sans le choisir à nouveau"
                onClick={refresh}
              >
                Actualiser l’aperçu
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={locked || editorDirty}
                aria-describedby={fileWait.describedBy}
                leftIcon={<FileUpIcon aria-hidden="true" />}
                title="Lire un fichier de corrections exporté d’ici, puis rempli"
                onClick={() => correctionsInputRef.current?.click()}
              >
                Lire un fichier de corrections
              </Button>
              {fileWait.note}
              {unreadColumns && !unreadColumns.expected ? (
                <p className="text-xs text-muted-foreground">{unreadColumns.message}</p>
              ) : null}
            </div>
          ) : null}

          {competing.length > 0 ? (
            <div role="status" className="space-y-1 text-sm text-warning">
              {competing.map(({ column, headers }) => (
                <p key={column}>{costingWorkbookCompetingHeadersMessage(column, headers.map(({ text }) => text), sheetName)}</p>
              ))}
            </div>
          ) : null}

          {recognisedInPlace.length > 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {`${recognisedInPlace.length === 1 ? "Colonne reconnue" : "Colonnes reconnues"} : ${recognisedInPlace
                .map(({ text, column }) => `« ${text} » → ${COSTING_WORKBOOK_COLUMN_LABELS[column]}`).join(", ")}. `
                + `${recognisedInPlace.length === 1 ? "Modifiez-la" : "Modifiez-les"} dans « Colonnes du classeur ».`}
            </p>
          ) : null}

          {rows ? (
            <ExcludedRows entries={excludedRowEntries(excludedRows, mappedRows, inspection, ownExcluded, fileHidden)} hidden={hiddenExcluded} journal={journal.length > 0}
              busy={isBusy || editorDirty} onReinstate={(selection) => void reinstateRows(selection)}>
              {/* With the assistant, the analysis of the rows lives in its panel: this leads there. */}
              {dock && inspection?.missingRequired.length === 0 ? (
                <Button size="xs" variant="secondary" disabled={locked} aria-describedby={aiWait.describedBy} leftIcon={<SparklesIcon aria-hidden="true" />}
                  onClick={() => dock.openWorkbook()}>
                  Écarter des lignes avec l’IA
                </Button>
              ) : null}
              {dock && inspection?.missingRequired.length === 0 ? aiWait.note : null}
            </ExcludedRows>
          ) : null}

          <div aria-live="polite" className="space-y-4 empty:hidden">
            {error ? <Alert variant="danger">{error}</Alert> : null}
            {unreadColumns?.expected ? <Alert variant="warning">{unreadColumns.message}</Alert> : null}
            {unfinishedValidations.map((entry) => (
              <Alert key={entry.text} variant={entry.failed ? "warning" : "success"}>{entry.text}</Alert>
            ))}
            {notice ? <Alert variant="info">{notice}</Alert> : null}
            {articleResult && validationFeedback ? (
              <Alert variant={validationFeedback.failed ? "warning" : "success"}>{validationFeedback.text}</Alert>
            ) : null}
            {articleResult ? (
              <Alert variant="success">
                {articleResult.new_articles === 0
                  ? "Import terminé : aucun brouillon créé, rien de nouveau."
                  : `Import terminé : ${formatCount(articleResult.new_articles)} ${plural(articleResult.new_articles, "brouillon créé", "brouillons créés")}.`}
              </Alert>
            ) : null}
          </div>

          <SkippedCorrections entries={skippedCorrections} />
          <RejectedWorkbookEdits entries={rejectedWorkbookEdits} exportable />

          {articleResult ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <p className="text-sm text-foreground-secondary">
                Les brouillons à valider sont disponibles dans le catalogue et dans les imports récents.
              </p>
              {articleResult.supplier_references_not_imported > 0 ? (
                <Button variant="secondary" size="sm" disabled={locked} aria-describedby={waitingFor} onClick={() => changeMode("supplier-references")}>
                  Reprendre leurs références fournisseur
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
        <CorrectionsJournal
          entries={journal}
          rows={originalRows ?? []}
          mapped={mappedRows ?? []}
          busy={isBusy}
          onUndo={(entry) => commitEdits(edits.filter((edit) => edit.row !== entry.row || edit.column !== entry.column))}
          // The office's corrections only: the headers read as their column at load are given back in the columns panel.
          onUndoAll={() => commitEdits(edits.filter((edit) => !ownEdits.includes(edit)))}
        />
        {rows ? (
          <WorkbookEditorProvider value={{
            rows, originalRows: originalRows ?? undefined, busy: isBusy, waiting: previewQueue.pending, applyEdits, revision, isCurrentRevision, setEditorDirty,
          }}>
            {columnsToMap ? (
              <div className="rounded-control border border-border bg-surface p-4 sm:p-6">
                <ColumnsPanel inspection={columnsToMap} />
              </div>
            ) : null}
            <TabsContent value="articles">
              {articlePreview ? (
                <ArticlePreview
                  report={articlePreview}
                  rows={rows}
                  review={articleReview}
                  onReviewChange={setArticleReview}
                  supplyTypeChoices={supplyTypeChoices}
                  onSupplyTypeChoice={chooseSupplyType}
                  supplyTypeRows={supplyTypeRows}
                  onSupplyTypeRows={chooseSupplyTypeRows}
                  duplicateSearch={duplicateSearch}
                  knownDuplicateRows={knownDuplicateRows}
                  duplicateSearchDropped={duplicateSearchRan && !duplicateSearch}
                  onExcludeRow={(row) => void excludeRows([row])}
                  onDuplicateSearch={(search) => {
                    setDuplicateSearch(search);
                    if (!search) return;
                    setDuplicateSearchRan(true);
                    const found = search.found.map(({ row }) => row);
                    const complete = search.searched === articlePreview.new_articles
                      && (search.status === "available" || search.status === "deterministic");
                    setKnownDuplicateRows((previous) => new Set(complete ? found : [...previous, ...found]));
                  }}
                  onShowSupplierReferences={() => changeMode("supplier-references")}
                  onValidate={visible && isAdmin && articlePreview.review_tenant_id ? (selection) => void runImport(selection) : undefined}
                  editorDirty={editorDirty}
                  columnPreferences={columnPreferences}
                  onColumnPreferencesChange={setColumnPreferences}
                  canValidate={isAdmin}
                  onSummaryChange={setArticleSummary}
                />
              ) : null}
            </TabsContent>
            <TabsContent value="supplier-references">
              {supplierReport && originalRows ? (
                <SupplierReferenceReview
                  report={supplierReport}
                  rows={rows}
                  originalRows={originalRows}
                  review={supplierReview}
                  onReviewChange={setSupplierReview}
                  dismissed={dismissed}
                  onDismiss={(cells, set) => setDismissed((previous) => {
                    const next = new Set(previous);
                    for (const cell of cells) {
                      if (set) next.add(cell);
                      else next.delete(cell);
                    }
                    return next;
                  })}
                  onShowDrafts={() => changeMode("articles")}
                  onCatalogueChange={changeCatalogue}
                  onSummaryChange={setSupplierSummary}
                />
              ) : null}
            </TabsContent>
          </WorkbookEditorProvider>
        ) : null}
      </Tabs>
      </>
      ) : (
        <Alert variant="warning">Seuls les administrateurs et les ingénieurs peuvent importer un classeur d’articles.</Alert>
      )}
      {canImport && baseRows && sourceFile && fileName ? (
        <>
          <WorkbookPurchasesPanel file={sourceFile} fileName={fileName} disabled={phase === "importing"} />
          <WorkbookKitsPanel file={sourceFile} fileName={fileName} disabled={phase === "importing"} />
        </>
      ) : null}
      {canImport && rows && originalRows && inspection ? (
        <RowExclusions key={fileGeneration} rows={rows} originalRows={originalRows} inspection={inspection} visible={visible} disabled={isBusy || editorDirty}
          waiting={previewQueue.pending} onApply={excludeRows} />
      ) : null}
      {visible && columnChoice ? (
        <WorkbookPreviewColumnDialog originalHeader={columnChoice.originalHeader} fileName={columnChoice.fileName} rows={columnChoice.rows}
          inspection={columnChoice.inspection} preferences={columnPreferences}
          onCancel={() => {
            // Closed without a choice: the default display is kept and saved, so the dialog is offered once.
            setColumnPreferences(columnPreferences);
            setColumnChoice(null);
            columnChoice.showPreview();
          }}
          onConfirm={(next) => { setColumnPreferences(next); setColumnChoice(null); columnChoice.showPreview(); }} />
      ) : null}
      <ImportRecapDialog recap={recap} open={visible && recapOpen} disabled={locked || editorDirty || toImport === 0}
        onOpenChange={setRecapOpen} onConfirm={() => void runImport()} />
      {/* Leaving loses a running import's answer, and the office's work; with the assistant the shell keeps the page. */}
      <LeaveImportGuard warn={phase === "importing" || holdsOwnWork} guardLinks={visible && !dock && holdsOwnWork} />
      <AlertDialog open={visible && replacement !== null} onOpenChange={(open) => {
        if (!open && replacement) {
          setReplacement(null);
          setPhase("idle");
        }
      }}>
        <AlertDialogContent>
          <AlertDialogTitle>{replacement?.sheetChange ? "Changer d’onglet ?" : "Changer de classeur ?"}</AlertDialogTitle>
          <AlertDialogDescription>
            {replacement?.replay
              ? "Des corrections sont en cours. Vous pouvez les reprendre si l’article, la colonne et la valeur d’origine correspondent dans le nouveau classeur."
              : replacement?.sheetChange
                ? "Les corrections et les exclusions de lignes de cet onglet seront effacées. Les familles choisies et les références écartées seront réinitialisées."
                : "Le changement de classeur effacera les exclusions de lignes de cet aperçu. Les familles choisies, les lignes réintégrées et les références écartées seront réinitialisées."}
            {replacement?.replay && ownExclusions > 0 ? " Les exclusions de lignes seront effacées." : null}
          </AlertDialogDescription>
          <RejectedWorkbookEdits entries={replacement?.replay?.skipped ?? []} />
          <AlertDialogFooter className="sm:flex-wrap">
            <AlertDialogCancel>Annuler</AlertDialogCancel>
            {replacement?.replay ? (
              <>
                <Button variant="outline" onClick={() => configureWorkbook(replacement, false)}>Abandonner les corrections</Button>
                <Button onClick={() => configureWorkbook(replacement, true)}>Reprendre les corrections</Button>
              </>
            ) : (
              <Button onClick={() => { if (replacement) configureWorkbook(replacement, false); }}>
                {replacement?.sheetChange ? "Changer d’onglet" : "Changer de classeur"}
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
    {/* Out of the import's region once a file is read, as a page of its own below it. */}
    {baseRows && recentImports ? <div className="mt-6">{recentImports("last")}</div> : null}
    </WorkbookAssistantProvider>
  );
}
