"use client";

import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { PlanDocumentTools, PlanDocumentToolsDialog } from "./PlanDocumentTools";
import { scaleSummary, type SheetZone } from "@/lib/takeoff/sheet-zones";
import { DrawingComparison } from "./DrawingComparison";
import { detectDrawingKind, drawingKindSchema, drawingLabels, drawingMethod, type DrawingKind } from "@/lib/takeoff/drawing-view";
import { planIndexLabel } from "@/lib/takeoff/plan-index-label";
import { canBeCommercialQuote } from "@/lib/affaires/intake-commercial-quote";
import type { IntakeAiChoice } from "@/lib/affaires/intake-ai-settings";

import { briefDocumentRows, documentRole } from "@/lib/affaires/brief-documents";
import { documentReading, readingLabels } from "@/lib/affaires/document-reading";
import { clientRequestLabel } from "./ClientRequestNotice";
import { useMemo, useContext, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  Star,
  Check,
  ChevronDown,
  FileText,
  FolderOpen,
  HardDrive,
  LoaderCircle,
  Monitor,
  Play,
  Plus,
  Ruler,
  Search,
  RotateCw,
  Trash2,
  X,
} from "lucide-react";
import {
  setClientRequestDocument,
  readAffaireIntakeAiOptions,
  readAffaireIntakeRetryStatus,
  retryAffaireDocumentAnalysis,
} from "@/app/dashboard/affaires/_actions/intake";
import {
  isIntakeEmail,
  getAffaireIntakeFileTypeLabel,
  isAffaireIntakeDocumentProcessing,
} from "@/lib/affaires/intake";
import {
  canAnalyzeSelectedDocument,
  canClassifyDossierDocument,
  canRetryDossierDocument,
  dossierDocumentAiConfidence,
  dossierDocumentClassificationState,
  dossierDocumentState,
  depositHint,
  classificationChoice,
  categoryPurpose,
  isDocumentUse,
  proposedCategory,
  dossierLabels,
  savedCategory,
  suggestedCategory,
  type DossierCategory,
  hasPreviousDossierDocumentAnalysis,
  type DossierDocument,
} from "@/lib/affaires/document-triage";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import { InfoPopover } from "@/components/ui/info-popover";
import { ListPagination } from "@/components/catalogue/ListPagination";
import { PageActionsMenu } from "@/components/data-table/PageActionsMenu";
import { RowActionsMenu } from "@/components/data-table/RowActionsMenu";
import { EmptyState } from "@/components/layout/empty-state";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ChoiceChips } from "@/components/ui/chips";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { saveDocumentClassifications } from "./saveDocumentClassifications";
import { DossierDownloadButton } from "./DossierDownloadButton";
import { IntakeDocumentPreview } from "./IntakeDocumentPreview";
import { IntakeDeleteDialog } from "./IntakeDeleteDialog";
import { IntakeDocumentCard } from "./IntakeDocumentCard";
import { IntakePlanRevision } from "./IntakePlanRevision";
import { IntakeDropzone } from "./IntakeDropzone";
import { SupplierDocumentsHint } from "./SupplierDocumentsHint";
import { useIntakeUploadFeedback, type IntakeUploadFeedbackState } from "./IntakeUploadFeedback";
import { useDossierPoll } from "./useAffaireDossier";
import { formatFileSize } from "@/lib/file-validation";
import { plural } from "@/lib/text/plural";
import { GoogleDriveImport, openGoogleDriveImport } from "./GoogleDriveImport";
import { DossierDeposits, holdsWholeDossier } from "./useAffairePieceSources";
import { PlanDossierSyncNotice } from "@/components/takeoff/PlanDossierSyncNotice";
import {
  COCKPIT_OPEN_SURFACE_EVENT,
  type CockpitOpenSurfaceEventDetail,
} from "@/lib/cockpit/events";
import { useProfileKeyCeiling } from "@/components/ai/useProfileKeyCeiling";
import { aiCeiling, formatAiCeiling } from "@/lib/ai/request-ceilings";
import { intakePersonalChoice } from "./intakePersonalChoice";
import { IntakeAnalysisRetryDialog } from "./IntakeAiControls";
import { IntakeAnalysisLaunch } from "./IntakeAnalysisLaunch";
import { NativeSelect } from "@/components/ui/native-select";
import { DossierSplit } from "./DossierSplit";
import { AffairePageHead } from "./affaire-page-meta";
import "./AffaireDocumentDesk.css";
import "./DossierSplit.css";

function FileTypeCell({ fileName, mimeType }: { fileName: string; mimeType?: string | null }) {
  const label = getAffaireIntakeFileTypeLabel(fileName, mimeType);
  return <td className="document-desk-type" title={label}>{label}</td>;
}

const categories = Object.entries(dossierLabels) as [
  DossierCategory,
  string,
][];
function categoryOptions(bulk = false) {
  return <>
    <optgroup label="Plans">
      <option value="plans">Plan</option>
      {drawingKindSchema.options.filter(kind => kind !== "autre").map(kind =>
        <option key={kind} value={`plans:${kind}`}>{drawingLabels[kind]}</option>)}
    </optgroup>
    <optgroup label="Contexte et références">
      {categories.filter(([value]) => isDocumentUse(value))
        .map(([value, label]) => <option key={value} value={value} title={categoryPurpose[value]}>{label}</option>)}
    </optgroup>
    <optgroup label="Documents">
      {categories.filter(([value]) => value !== "plans" && !isDocumentUse(value) && !(bulk && value === "a_classer"))
        .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </optgroup>
  </>;
}

function decodeChoice(value: string) {
  const [category, kind] = value.split(":");
  return { category: category as DossierCategory,
    kind: category === "plans" && kind ? drawingKindSchema.parse(kind) : undefined };
}

const stateLabels = {
  awaiting_launch: "À classer",
  review: "À vérifier",
  valid: "Validé",
  processing: "En cours",
  unavailable: "Indisponible",
};
const stateTones: Record<keyof typeof stateLabels, BadgeProps["variant"]> = {
  awaiting_launch: "neutral",
  review: "warning",
  valid: "success",
  processing: "info",
  unavailable: "neutral",
};
const PAGE_SIZE = 30;

function coverCandidate(document: DossierDocument) {
  return dossierDocumentState(document) === "review" && !document.manuallyOverriddenAt &&
    document.classificationSource !== "manual" && canBeCommercialQuote(document.detectedCategory);
}

function coverKey(document: DossierDocument) {
  return `${document.documentId}:${document.classificationUpdatedAt ?? ""}`;
}
function DeskColumns({ children }: { children: React.ReactNode }) {
  return <div className="document-desk-frame"><div className="document-desk-columns">{children}</div></div>;
}

type DeskProps = {
  embedded?: boolean;
  plansHref?: string;
  projectId: string;
  projectName: string;
  workspace: AffaireIntakeWorkspace;
  canManage: boolean;
  onOverview: (anchor?: string) => void;
  onImportDpgf: (documentId: string) => void;
  // Reads the dossier again (useAffaireDossier) without refreshing the router.
  onReload: () => Promise<boolean>;
  onPickerOpenChange?: (open: boolean) => void;
  initialAddFiles?: boolean;
  uploadFeedback?: IntakeUploadFeedbackState;
  uploadRequestId?: number;
};
function useDeskOperations({ projectId, onReload }: DeskProps) {
  const running = useRef(false);
  const [analysis, setAnalysis] = useState<"reading" | "failed" | null>(null);
  const [saving, setSaving] = useState(false);
  const busy = saving || analysis !== null;
  const [progress, setProgress] = useState("");
  const [message, setMessage] = useState("");
  const [failures, setFailures] = useState<string[]>([]);
  const [batch, setBatch] = useState<{ id: string | null; notice?: string }>();
  const pendingId = batch?.id;
  useDossierPoll(Boolean(pendingId), async () => {
    if (!pendingId) return;
    const status = await readAffaireIntakeRetryStatus(projectId, pendingId);
    setBatch(previous => previous?.id !== pendingId ? previous : {
      id: status.finished ? null : pendingId,
      notice: status.message || previous.notice,
    });
    if (status.finished) await onReload();
  }, { intervalMs: 5000, maxMs: 300_000, runKey: pendingId ?? undefined });

  async function refreshAfterAnalysis() {
    setAnalysis("reading");
    try {
      setAnalysis(await onReload() ? null : "failed");
    } catch {
      setAnalysis("failed");
    }
  }
  return {
    analysis, refreshAfterAnalysis, running, saving, setSaving, busy,
    progress, setProgress, message, setMessage, failures, setFailures,
    setBatch, retryBudgetNotice: batch?.notice,
  };
}

// A different deep link resets drafts and selection. Keep the operation,
// its feedback and the follow-up read on the dossier until they finish.
export function AffaireDocumentDesk({ documentScope, ...props }: DeskProps & { documentScope?: string }) {
  const operations = useDeskOperations(props);
  // The drawer names what it opened (its scope) and keeps its own title; the page does neither.
  return <DeskContents key={documentScope} {...props} page={!props.embedded && documentScope === undefined} operations={operations} />;
}

function DeskContents({
  embedded = false,
  page: standalone,
  plansHref,
  operations,
  projectId,
  projectName,
  workspace,
  canManage,
  onOverview,
  onImportDpgf,
  onReload,
  onPickerOpenChange,
  initialAddFiles = false,
  uploadFeedback: sharedUploadFeedback,
  uploadRequestId = 0,
}: DeskProps & { page: boolean; operations: ReturnType<typeof useDeskOperations> }) {
  const {
    analysis, refreshAfterAnalysis, running, saving, setSaving, busy,
    progress, setProgress, message, setMessage, failures, setFailures,
    setBatch, retryBudgetNotice,
  } = operations;
  const params = useSearchParams();
  const driveHost = embedded ? "dossier" : "documents";
  const offeredDeposits = useContext(DossierDeposits);
  const deposits = embedded ? offeredDeposits : null;
  const Columns = embedded ? DossierSplit : DeskColumns;
  const batchPending = (workspace.pendingUploadIds?.length ?? 0) > 0;
  const localUploadFeedback = useIntakeUploadFeedback(projectId, workspace.documents, onReload, batchPending);
  const uploadFeedback = sharedUploadFeedback ?? localUploadFeedback;
  const [filter, setFilter] = useState(
    embedded || params.has("intakeDocument") || (params.get("intakeFilter") !== "a_revoir" && !workspace.documents.some((document) => dossierDocumentState(document) === "review")) ? "all" : "review",
  );
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [previewTarget, setPreviewTarget] = useState<{ id: string; page: number }>();
  const [activeId, setActiveId] = useState<string | null>(
    () => embedded ? workspace.documents.find(doc => doc.clientRequest)?.documentId
      ?? workspace.documents.find(doc => !doc.isBeingDeleted && doc.uploadStatus === "uploaded" &&
      /\.pdf$/i.test(doc.fileName) && (doc.detectedCategory === "plans" || suggestedCategory(doc) === "plans"))?.documentId ?? null
      : params.get("intakeDocument"),
  );
  const [selection, setSelection] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<
    Record<string, DossierCategory>
  >({});
  const [viewDrafts, setViewDrafts] = useState<Record<string, DrawingKind>>({});
  const [bulkCategory, setBulkCategory] = useState("");
  const [zoneDrafts] = useState(() => new Map<string, SheetZone[]>());
  const [scaleLabels, setScaleLabels] = useState<Record<string, string>>({});
  const [addFiles, setAddFiles] = useState(initialAddFiles);
  const [planTools, setPlanTools] = useState(false);
  const preview = useRef<HTMLElement>(null);
  const addFilesTrigger = useRef<HTMLButtonElement>(null);
  const chosenUploadSource = useRef<"local" | "drive" | "folder" | null>(null);
  const previousUploadRequest = useRef(uploadRequestId);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const appliedFocus = useRef<string | null>(null);
  const documents = workspace.documents;
  const request = documents.find(doc => doc.clientRequest);
  const briefRows = useMemo(() => new Map(workspace.briefDraft
    ? briefDocumentRows(workspace.briefDraft, documents).rows.map(row => [row.id, row]) : []),
    [workspace.briefDraft, documents]);
  const counts = {
    awaiting_launch: 0,
    review: 0,
    valid: 0,
    processing: 0,
    unavailable: 0,
    all: documents.length,
  };
  for (const document of documents) counts[dossierDocumentState(document)]++;
  // A source link from the brief opens its document even when it is already valid.
  const focusedId = embedded ? null : params.get("intakeDocument");
  const filtered = documents.filter(
    (document) =>
      !uploadFeedback.files.some((file) => file.phase !== "failed" && file.documentId === document.documentId) &&
      (filter === "all" || dossierDocumentState(document) === filter) &&
      document.fileName
        .toLocaleLowerCase("fr")
        .includes(search.toLocaleLowerCase("fr")),
  );
  const filters: [string, string][] = [
    ["review", "À vérifier"],
    ["valid", "Validés"],
    ...(counts.awaiting_launch ? [["awaiting_launch", "Non validés"] as [string, string]] : []),
    ...(counts.processing ? [["processing", "En cours"] as [string, string]] : []),
    ["all", "Tous"],
  ];
  const lastPage = Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const rows = filtered.slice(
    currentPage * PAGE_SIZE,
    (currentPage + 1) * PAGE_SIZE,
  );
  const active =
    (embedded ? rows : filtered).find((document) => document.documentId === activeId) ?? rows[0];
  const [quoteCovers, setQuoteCovers] = useState<Set<string>>(() => new Set());
  const activeKey = active && coverCandidate(active) ? coverKey(active) : null;
  function rememberCover() {
    if (activeKey) setQuoteCovers(prior => new Set(prior).add(activeKey));
  }
  function categoryFor(document: DossierDocument): DossierCategory {
    const draft = drafts[document.documentId];
    if (draft) return draft;
    const hint = canManage && suggestedCategory(document);
    if (hint) return hint;
    return coverCandidate(document) && quoteCovers.has(coverKey(document)) ? "commercial_quote" : savedCategory(document);
  }
  const selectedDocuments = documents.filter(
    (document) =>
      selection.includes(document.documentId) &&
      canClassifyDossierDocument(document),
  );
  const visibleIds = new Set(rows.map(document => document.documentId));
  const hiddenSelection = selectedDocuments.filter(document => !visibleIds.has(document.documentId)).length;
  const selectedAnalyzableDocuments = selectedDocuments.filter(canAnalyzeSelectedDocument);
  const canRelaunchSelection = selectedAnalyzableDocuments.length > 0 && selectedAnalyzableDocuments.every(hasPreviousDossierDocumentAnalysis);
  const keyCeiling = useProfileKeyCeiling("documentBatch", canManage &&
    documents.some(doc => canRetryDossierDocument(doc) && hasPreviousDossierDocumentAnalysis(doc)));
  const [profileError, setProfileError] = useState("");
  const [updatedCeiling, setUpdatedCeiling] = useState<{ offerId: string; notice: string } | null>(null);
  const displayedCeiling = profileError ? null : updatedCeiling ?? keyCeiling;
  const [retrySelection, setRetrySelection] = useState<DossierDocument[]>([]);
  const fallbackCount = documents.filter(
    (item) =>
      item.classificationSource === "heuristic" &&
      canRetryDossierDocument(item) &&
      item.issues.some(
        (issue) =>
          issue.includes("l'analyse IA a echoue") ||
          issue.startsWith("Analyse IA :"),
      ),
  ).length;
  const removal = removeId && documents.find(item => item.documentId === removeId);
  const details = documents.find(
    (document) => document.documentId === detailsId,
  );
  const processing = counts.processing > 0;
  const { awaiting_launch: awaitingCount, review: reviewCount } = counts;

  useEffect(() => {
    if (filter !== "awaiting_launch" && filter !== "processing") return;
    if (filter === "awaiting_launch" ? awaitingCount > 0 : processing) return;
    setFilter(processing ? "processing" : reviewCount ? "review" : "all");
    setPage(0);
  }, [filter, awaitingCount, processing, reviewCount]);
  useEffect(() => {
    if (previousUploadRequest.current === uploadRequestId) return;
    previousUploadRequest.current = uploadRequestId;
    if (canManage) setAddFiles(true);
  }, [uploadRequestId, canManage]);

  // Follows the analyses for two minutes. A read, not a refresh of the router: a refresh in flight
  // holds back what a classification brings to the screen (TI-722).
  useDossierPoll(processing || batchPending, onReload, { intervalMs: 5000, maxMs: 120_000 });
  useEffect(() => {
    if (embedded) return;
    const openUpload = (event: Event) => {
      const detail = (event as CustomEvent<CockpitOpenSurfaceEventDetail>)
        .detail;
      if (
        canManage &&
        detail?.projectId === projectId &&
        detail.surfaceId === "intake-upload"
      )
        setAddFiles(true);
    };
    document.addEventListener(COCKPIT_OPEN_SURFACE_EVENT, openUpload);
    return () =>
      document.removeEventListener(COCKPIT_OPEN_SURFACE_EVENT, openUpload);
  }, [canManage, projectId, embedded]);
  useEffect(() => {
    if (focusedId && focusedId !== appliedFocus.current) {
      appliedFocus.current = focusedId;
      setActiveId(focusedId);
      setFilter("all");
      setPage(
        Math.max(
          0,
          Math.floor(
            documents.findIndex(
              (document) => document.documentId === focusedId,
            ) / PAGE_SIZE,
          ),
        ),
      );
    }
  }, [focusedId, documents]);

  function chooseFilter(value: string) {
    setFilter(value);
    setPage(0);
    setActiveId(null);
  }
  function toggle(id: string) {
    setBulkCategory("");
    setSelection((prior) =>
      prior.includes(id) ? prior.filter((item) => item !== id) : [...prior, id],
    );
  }
  async function classify(
    items: DossierDocument[],
    choice?: string,
  ) {
    if (!canManage || running.current || busy) return;
    running.current = true;
    setSaving(true);
    setMessage("");
    setFailures([]);
    try {
      const editable = items.filter(canClassifyDossierDocument);
      const changes = editable.map(document => {
        const { documentId } = document;
        const { category: target, kind } = choice ? decodeChoice(choice) :
          { category: categoryFor(document), kind: viewDrafts[documentId] };
        return { documentId, ...classificationChoice(target, document),
          ...(target === "plans" && kind && { drawingKind: kind }) };
      });
      const { successful, failures } = await saveDocumentClassifications(projectId, changes, setProgress);
      const failed = editable.filter(doc => failures[doc.documentId])
        .map(doc => `${doc.fileName} : ${failures[doc.documentId]}`);
      const accepted = changes.findLastIndex(change => change.category === "accepted_quote" && successful.includes(change.documentId));
      if (accepted >= 0) {
        setFilter("all");
        setSearch("");
        setPage(Math.floor(documents.indexOf(editable[accepted]) / PAGE_SIZE));
        setActiveId(editable[accepted].documentId);
      }
      setSelection((prior) => prior.filter((id) => !successful.includes(id)));
      setBulkCategory("");
      setDrafts((prior) =>
        Object.fromEntries(
          Object.entries(prior).filter(([id]) => !successful.includes(id)),
        ),
      );
      setViewDrafts(prior => Object.fromEntries(Object.entries(prior).filter(([id]) => !successful.includes(id))));
      setFailures(failed);
      if (successful.length)
        setMessage(
          `${successful.length} document${successful.length > 1 ? "s" : ""} enregistré${successful.length > 1 ? "s" : ""}.`,
        );
      // A failure may hide a committed write. Reconcile the dossier before any manual retry.
      if (failed.length) void onReload();
    } finally {
      running.current = false;
      setSaving(false);
      setProgress("");
    }
  }
  /** Under a narrow list the preview is below the fold: the scales come into view. */
  function showScales(id: string) {
    setActiveId(id);
    window.setTimeout(() => preview.current?.scrollIntoView?.({ block: "nearest" }));
  }
  function showDepositedFiles() {
    chooseFilter("all");
    setSearch("");
    setAddFiles(false);
  }
  function uploaded() {
    showDepositedFiles();
    void onReload();
  }
  async function changeRequest(item: DossierDocument) {
    if (!canManage || busy || running.current) return;
    running.current = true;
    setSaving(true);
    setFailures([]);
    setMessage("");
    try {
      const result = await setClientRequestDocument({
        projectId, expectedId: request?.documentId ?? null, documentId: item.clientRequest ? null : item.documentId,
      });
      if (!result.ok) setFailures([result.message]);
      else setMessage(item.clientRequest ? "Rôle retiré." : "Document principal enregistré. Aucune analyse lancée.");
      await onReload();
    } catch {
      setFailures(["Actualisez le dossier pour vérifier le document principal."]);
    } finally {
      running.current = false;
      setSaving(false);
    }
  }
  function requestAnalysis(items: DossierDocument[]) {
    if (!canManage || busy || running.current || !items.length) return;
    if (items.every(hasPreviousDossierDocumentAnalysis) && !items.every(doc => isIntakeEmail(doc.fileName, doc.mimeType))) {
      void retryAnalysis(items);
    } else {
      // A first analysis (including a mixed batch) keeps the initial launch flow.
      setRetrySelection(items);
    }
  }

  async function retryAnalysis(items: DossierDocument[], confirmedChoice?: IntakeAiChoice) {
    if (!canManage || busy || running.current) return;
    const eligible = items.filter(canAnalyzeSelectedDocument);
    setRetrySelection([]);
    if (!eligible.length) return;
    running.current = true;
    setSaving(true);
    setProfileError("");
    setProgress("Lecture des réglages IA…");
    let submitted = false;
    let progressWakes: number[] = [];
    try {
      let choice = confirmedChoice;
      if (!choice) {
        const profile = await readAffaireIntakeAiOptions(projectId);
        // Decisions is selected by the server, independently of personal credentials.
        const preset = intakePersonalChoice(profile) ??
          (profile.decisionsSelected ? { source: "rules_only" as const } : null);
        if (!preset) {
          const option = profile.defaultSource && profile.sources[profile.defaultSource];
          setProfileError(option && !option.available && option.message
            ? option.message : "Le préréglage IA du profil est indisponible.");
          return;
        }
        // The server binds each paid offer to the key and the displayed spending limits.
        if (preset.source === "personal_api_key" && displayedCeiling?.offerId !== preset.expectedConnectionId) {
          const ceiling = aiCeiling("documentBatch", profile.sources.personal_api_key);
          setUpdatedCeiling({
            offerId: preset.expectedConnectionId,
            notice: "Plafond de " + formatAiCeiling(ceiling) + " par demande. Cliquez à nouveau pour relancer l'analyse.",
          });
          return;
        }
        choice = preset;
      }
      setUpdatedCeiling(null);
      setBatch(undefined);
      setFailures([]);
      setMessage("");
      setProgress(`Analyse de ${plural(eligible.length, "pièce")}…`);
      submitted = true;
      // The action returns after the whole selection. Wake the idle feed once
      // the first piece is reserved, with a second chance for slow starts.
      if (eligible.length > 1) {
        progressWakes = [2_000, 8_000].map(delay => window.setTimeout(wakeAnalysisProgress, delay));
      }
      const result = await retryAffaireDocumentAnalysis({
        projectId, choice,
        documentIds: eligible.map(item => item.documentId),
        firstAnalysisIds: eligible.filter(item => item.classificationStatus === "awaiting_launch").map(item => item.documentId),
      });
      const analyzed = new Set(result.analyzedDocumentIds ?? []);
      setViewDrafts(prior => Object.fromEntries(Object.entries(prior).filter(([id]) => !analyzed.has(id))));
      setDrafts(prior => {
        const next = { ...prior };
        for (const id of analyzed) delete next[id];
        return next;
      });
      setSelection(prior => prior.filter(id => !analyzed.has(id)));
      setFailures(result.failures);
      setMessage(result.message);
      if (result.batchId) setBatch({ id: result.batchId });
    } catch {
      if (submitted) setMessage("Analyse interrompue. Actualisez le dossier, puis réessayez.");
      else setProfileError("Impossible de lire les réglages IA. Réessayez ou vérifiez votre profil.");
    } finally {
      // Read the saved proposal before offering the old classification again.
      // The transcription may still be running. Its polling continues independently.
      running.current = false;
      setProgress("");
      setSaving(false);
      for (const timer of progressWakes) window.clearTimeout(timer);
      if (submitted) {
        wakeAnalysisProgress();
        await refreshAfterAnalysis();
      }
    }
  }
  const selectableRows = rows.filter(canClassifyDossierDocument);
  const pendingRows = selectableRows.filter(document => categoryFor(document) !== "a_classer" &&
    (dossierDocumentState(document) !== "valid" || categoryFor(document) !== savedCategory(document) || viewDrafts[document.documentId]));
  const actions = selectedDocuments.length ? selectedDocuments : pendingRows;
  const batchChoice = selectedDocuments.length ? bulkCategory : "";
  const batchCategory = batchChoice ? decodeChoice(batchChoice).category : undefined;
  const activeCategory = active && categoryFor(active);
  const ready = batchChoice ? actions.length : actions.filter(document => categoryFor(document) !== "a_classer").length;

  const pendingCount = canManage && ready > 0
    ? <span role="status">{batchCategory ? <>Appliquer « {dossierLabels[batchCategory]} » {ready === 1 ? "à la pièce" : "aux " + ready + " pièces"}</>
      : <><strong>{ready}</strong> choix à enregistrer</>}</span> : null;
  const validated = <><strong>{counts.valid}</strong> / {documents.length} classements validés</>;
  // How many pieces there are is said once: by the head, or by « Tous » where the dossier's head says what waits instead.
  // Nothing counts to zero.
  const headCount = batchCategory ? pendingCount : <>{pendingCount}{pendingCount ? " - " : null}{validated}</>;
  const headSaysTotal = !embedded || (!pendingCount && (!counts.awaiting_launch || workspace.launchRunning));
  const chipCount = (value: string) => (value === "all" && headSaysTotal ? 0 : counts[value as keyof typeof counts]) || undefined;
  const planPdfs = documents.filter(d => !d.isBeingDeleted && (!d.uploadStatus || d.uploadStatus === "uploaded") && /\.pdf$/i.test(d.fileName));
  const analysisLaunch = <IntakeAnalysisLaunch workspace={workspace} canManage={canManage} onReload={onReload} placement="toolbar"
    onOpenBrief={embedded ? undefined : () => onOverview("brief")} disabled={busy} />;
  // The dossier already holds the brief above its list: its row keeps the deposit, the rest goes in « Plus ».
  const headerActions = embedded ? <>
    {analysisLaunch}
    {(plansHref || planPdfs.length > 0 || deposits?.referencesVersion) && <PageActionsMenu label="Autres actions du dossier" showText>
      {plansHref && <DropdownMenuItem render={<Link href={plansHref} />}>Plans</DropdownMenuItem>}
      {planPdfs.length > 0 && <DropdownMenuItem onSelect={() => setPlanTools(true)}>Outils des plans</DropdownMenuItem>}
      {deposits?.referencesVersion && <DropdownMenuItem onSelect={deposits.openReferences}>
        Références du devis V{deposits.referencesVersion}
      </DropdownMenuItem>}
    </PageActionsMenu>}
    {canManage && (
      <Button ref={addFilesTrigger} type="button" disabled={busy} onClick={() => setAddFiles(true)}>
        <Plus aria-hidden="true" /> Ajouter des pièces
      </Button>
    )}
  </> : <>
    <PlanDocumentTools projectId={projectId} canManage={canManage} documents={planPdfs} />
    {analysisLaunch}
    {canManage && (
      <DropdownMenu onOpenChangeComplete={(open) => {
        if (open || !chosenUploadSource.current) return;
        const source = chosenUploadSource.current;
        chosenUploadSource.current = null;
        if (source === "local") setAddFiles(true);
        else openGoogleDriveImport(projectId, driveHost);
      }}>
        <DropdownMenuTrigger disabled={busy} render={<Button ref={addFilesTrigger} type="button" />}>
          <Plus aria-hidden="true" />
          Ajouter des fichiers
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem className="min-h-9 gap-2 px-2" onSelect={() => { chosenUploadSource.current = "local"; }}>
            <Monitor aria-hidden="true" />
            Fichiers locaux
          </DropdownMenuItem>
          <DropdownMenuItem className="min-h-9 gap-2 px-2" onSelect={() => { chosenUploadSource.current = "drive"; }}>
            <HardDrive aria-hidden="true" />
            Google Drive
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    )}
  </>;

  return (
    <section
      id={embedded ? undefined : "intake"}
      className={embedded ? "affaire-document-desk dossier-embedded" : "affaire-document-desk"}
      aria-label={embedded ? "Pièces et aperçu" : "Dossier de consultation"}
    >
      {!embedded && canManage && workspace.uploadId && (
        <PlanDossierSyncNotice
          projectId={projectId}
          automatic
          onSynchronized={(changed) => {
            if (changed) void onReload();
          }}
        />
      )}
      {standalone ? (
        <AffairePageHead projectId={projectId} projectName={projectName} title="Documents"
          context={headCount} actions={headerActions} />
      ) : <header className="document-desk-header">
        {embedded
          ? <h2 className="dossier-title">Pièces du dossier</h2>
          : <span className="document-desk-progress">{headCount}</span>}
        {embedded && <div className="document-desk-progress">
          {awaitingCount > 0 && !workspace.launchRunning ? (
            <span>{`${plural(awaitingCount, "pièce")} à classer`}</span>
          ) : null}
          {pendingCount ?? <>
            {(!awaitingCount || workspace.launchRunning) && <span>{validated}</span>}
            <progress
              value={counts.valid}
              max={Math.max(1, documents.length)}
              aria-label="Documents validés"
            />
          </>}
        </div>}
        <div className="document-desk-header-actions">
          {headerActions}
        </div>
      </header>}
      {embedded && <PlanDocumentToolsDialog projectId={projectId} canManage={canManage} documents={planPdfs}
        open={planTools} onOpenChange={setPlanTools} />}
      {!canManage && (
        <p className="document-desk-readonly">Classement réservé au responsable et aux administrateurs.</p>
      )}
      {canManage && fallbackCount > 0 && (
        <p className="document-desk-analysis-notice" role="status">
          {`${fallbackCount > 1 ? `${fallbackCount} documents classés d'après leur nom` : "1 document classé d'après son nom"} : l'analyse IA a échoué. Vous pouvez la relancer.`}
        </p>
      )}
      {displayedCeiling && (
        <p role="status" className="mb-2 text-xs text-muted-foreground">Relance facturée sur votre compte OpenAI. {displayedCeiling.notice}</p>
      )}
      {profileError && (
        <div className="document-desk-errors" role="alert">
          {profileError}{" "}
          <Link className="font-medium underline" href="/dashboard/profile#section-cle-api">Accès IA dans Mon profil</Link>
        </div>
      )}
      {retryBudgetNotice && <p role="status">{retryBudgetNotice}</p>}
      {analysis === "reading" && <p className="document-desk-feedback" role="status">Actualisation du dossier…</p>}
      {analysis === "failed" && (
        <Alert variant="danger" role="alert" className="mb-4 shrink-0"
          action={<Button type="button" size="sm" variant="outline" onClick={() => void refreshAfterAnalysis()}>Actualiser le dossier</Button>}>
          Classement non actualisé.
        </Alert>
      )}
      {!analysis && (message || progress) && (
        <p className="document-desk-feedback" role="status">
          {progress || message}
        </p>
      )}
      {failures.length > 0 && (
        <div className="document-desk-errors" role="alert">
          <strong>Pièces non traitées :</strong>
          <ul>
            {failures.map((failure) => (
              <li key={failure}>{failure}</li>
            ))}
          </ul>
        </div>
      )}
      <Columns>
        <div className="document-desk-list">
          <DrawingComparison documents={documents} selection={selection} onOpen={(id, page) => {
            setPreviewTarget({ id, page });
            setFilter("all");
            setSearch("");
            setActiveId(id);
            setPage(Math.max(0, Math.floor(documents.findIndex(doc => doc.documentId === id) / PAGE_SIZE)));
          }} />
          <div className="document-desk-toolbar">
            {embedded ? (
              <NativeSelect size="sm" wrapperClassName="desk-filter" aria-label="Filtrer les pièces" value={filter} disabled={busy}
                onChange={event => chooseFilter(event.target.value)}>
                {filters.map(([value, label]) => <option key={value} value={value}>
                  {label}{chipCount(value) === undefined ? "" : ` (${chipCount(value)})`}
                </option>)}
              </NativeSelect>
            ) : (
              <ChoiceChips variant="filter" label="Afficher les documents" value={filter} disabled={busy}
                onValueChange={chooseFilter}
                options={filters.map(([value, label]) => ({ value, label, count: chipCount(value) }))} />
            )}
            <label className="document-desk-search">
              <Search size={16} />
              <input
                aria-label="Rechercher un document"
                placeholder="Rechercher un document…"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(0);
                }}
              />
            </label>
            {(filter === "awaiting_launch" || (embedded && awaitingCount > 0)) && (
              <IntakeAnalysisLaunch workspace={workspace} canManage={canManage} onReload={onReload}
                placement="classification" disabled={busy} />
            )}
          </div>
          {canManage && (selectedDocuments.length > 0 || pendingRows.length > 1) && (
            <div className="document-desk-bulk" data-pending={embedded && !selectedDocuments.length || undefined}>
              {selectedDocuments.length > 0 && (
                <span className="dossier-selected-count" role="status">
                  {selectedDocuments.length} {selectedDocuments.length === 1 ? "pièce" : "pièces"}
                  <span className="sr-only">{selectedDocuments.length === 1 ? " sélectionnée" : " sélectionnées"}</span>
                </span>
              )}
              {hiddenSelection > 0 && <div className="dossier-hidden-selection">
                <span role="status">{hiddenSelection} hors de cette page</span>
                <Button type="button" variant="link" size="sm" disabled={busy}
                  onClick={() => setSelection(ids => ids.filter(id => visibleIds.has(id)))}>
                  Retirer les pièces masquées
                </Button>
              </div>}
              {selectedDocuments.length > 0 && <select
                aria-label="Catégorie de la sélection"
                disabled={busy}
                value={bulkCategory}
                title={batchCategory && dossierLabels[batchCategory]}
                onChange={event => setBulkCategory(event.target.value)}
              >
                <option value="">Catégories actuelles</option>
                {categoryOptions(true)}
              </select>}
              <Button type="button" variant="outline" size="sm" className="document-desk-validate"
                aria-label={selectedDocuments.length ? "Valider la sélection" : undefined}
                disabled={busy || ready !== actions.length}
                onClick={() => void classify(actions, batchChoice || undefined)}
              >
                <Check aria-hidden="true" />
                {embedded && selectedDocuments.length > 0 ? "Valider" : actions.length > 1 ? `Valider les ${actions.length} classements` : "Valider le classement"}
              </Button>
              {selectedDocuments.length > 0 && <>
                <DossierDownloadButton compact shortLabel={embedded} projectId={projectId} pieces={selectedDocuments} disabled={busy} />
                <Button type="button" variant="outline" size="sm" className={embedded ? "dossier-retry" : undefined}
                  disabled={busy || selectedAnalyzableDocuments.length === 0}
                  title={canRelaunchSelection ? "Réanalyser avec les réglages IA de Mon profil" : "Vérifier les réglages avant de lancer"}
                  onClick={() => requestAnalysis(selectedAnalyzableDocuments)}
                >
                  {canRelaunchSelection ? <RotateCw aria-hidden="true" /> : <Play aria-hidden="true" />}
                  {canRelaunchSelection ? "Réanalyser" : embedded ? "Analyser" : "Analyser la sélection"}
                  {(!embedded || selectedAnalyzableDocuments.length !== selectedDocuments.length) && ` (${selectedAnalyzableDocuments.length})`}
                </Button>
                <Button type="button" variant="ghost" size={embedded ? "icon-sm" : "sm"} className={embedded ? "dossier-clear" : undefined}
                  title="Désélectionner"
                  aria-label="Désélectionner"
                  disabled={busy}
                  onClick={() => { setSelection([]); setBulkCategory(""); }}
                >
                  {embedded ? <X aria-hidden="true" /> : "Désélectionner"}
                </Button>
              </>}
              {batchCategory && <p role="status" className="basis-full col-span-full text-xs">
                {categoryPurpose[batchCategory]}
              </p>}
            </div>
          )}
          <div className="document-desk-table-scroll" data-manage={canManage || undefined}>
            <table className="register-table" data-register="atelier" aria-label={embedded ? "Documents reçus" : undefined}>
              <thead>
                <tr>
                  {canManage && (
                    <th className="document-desk-check">
                      <label className="document-desk-check-target">
                      <input
                        type="checkbox"
                        aria-label={embedded ? "Sélectionner les pièces affichées" : "Sélectionner les documents de cette page"}
                        ref={input => {
                          if (input) input.indeterminate = !input.checked &&
                            selectableRows.some(item => selection.includes(item.documentId));
                        }}
                        disabled={busy || selectableRows.length === 0}
                        checked={
                          selectableRows.length > 0 &&
                          selectableRows.every((document) =>
                            selection.includes(document.documentId),
                          )
                        }
                        onChange={(event) => {
                          setBulkCategory("");
                          setSelection(
                            event.target.checked
                              ? [
                                  ...new Set([
                                    ...selection,
                                    ...selectableRows.map(
                                      (document) => document.documentId,
                                    ),
                                  ]),
                                ]
                              : selection.filter(
                                  (id) =>
                                    !selectableRows.some(
                                      (document) => document.documentId === id,
                                    ),
                                ),
                          );
                        }}
                      />
                        {embedded && <span className="dossier-select-all" aria-hidden="true">{lastPage ? "Sélectionner la page" : "Tout sélectionner"}</span>}
                      </label>
                    </th>
                  )}
                  <th>{embedded ? "Pièce" : "Document"}</th>
                  <th scope="col" className="document-desk-type">Type</th>
                  <th className="document-desk-category">
                    <span className="inline-flex items-center gap-1">Catégorie
                      <InfoPopover size="sm" label="Aide au classement" title="Quelle catégorie choisir ?">
                        <dl className="space-y-2 text-left">
                          {categories.filter(([value]) => value !== "a_classer").sort(([a], [b]) =>
                            Number(isDocumentUse(b)) - Number(isDocumentUse(a))).map(([value, label]) =>
                            <div key={value}><dt className="font-medium text-foreground">{label}</dt>
                              <dd>{categoryPurpose[value]}</dd></div>)}
                        </dl>
                      </InfoPopover>
                    </span>
                  </th>
                  <th className="document-desk-state">Classement</th>
                  <th className="document-desk-action">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {uploadFeedback.files.map((file) => <tr key={file.key} aria-label={`Ajout de ${file.fileName}`}>
                  {canManage ? <td /> : null}
                  <td><span className="document-desk-file"><FileText size={19} /><span>{file.fileName}</span></span></td>
                  <FileTypeCell fileName={file.fileName} />
                  <td>-</td>
                  <td colSpan={2}>
                    <Badge variant={file.phase === "failed" ? "danger" : "info"} size="sm" className="document-desk-upload" role={file.phase === "failed" ? "alert" : "status"}>
                      {file.phase !== "failed" ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
                      {file.label}
                    </Badge>
                    {file.phase === "failed" ? <Button type="button" variant="ghost" size="xs" onClick={() => uploadFeedback.dismissFailure(file.key)}>Masquer</Button> : null}
                  </td>
                </tr>)}
                {rows.map((document) => {
                  const state = dossierDocumentState(document);
                  const category = categoryFor(document);
                  const view = viewDrafts[document.documentId] ?? document.extractedMetadata.drawingView?.kind ?? detectDrawingKind(document.fileName) ?? "autre";
                  const plan = category === "plans";
                  const indexLabel = plan ? planIndexLabel(document.fileName) : null;
                  const saved = document.extractedMetadata.drawingView?.scaleSheets?.sheets;
                  const scaleLabel = scaleLabels[coverKey(document)] ?? (saved?.length === 1 && saved[0].page === 1
                    ? scaleSummary(saved[0].zones) : null);
                  const hasScales = plan && /\.pdf$/i.test(document.fileName);
                  const viewChanged = category === "plans" && Boolean(viewDrafts[document.documentId]);
                  const changed = category !== savedCategory(document) || viewChanged;
                  const aiConfidence = !changed
                    ? dossierDocumentAiConfidence(document)
                    : null;
                  const showScore = embedded && state === "review" && !changed &&
                    !isAffaireIntakeDocumentProcessing(document) && Number.isFinite(document.confidence) &&
                    document.confidence >= 0 && document.confidence <= 1;
                  const eligible =
                    canManage && canClassifyDossierDocument(document);
                  const proposal = document.extractedMetadata.aiCategoryProposal;
                  const proposed = proposal && proposedCategory(proposal.category, proposal.nature);
                  const hint = eligible && !drafts[document.documentId] && !isDocumentUse(category) ? depositHint(document) : undefined;
                  const hintId = hint ? "cover-hint-" + document.documentId : undefined;
                  const hasPreviousAnalysis = hasPreviousDossierDocumentAnalysis(document);
                  const briefRow = briefRows.get(document.documentId);
                  const use = isDocumentUse(savedCategory(document));
                  const role = documentRole(document).role;
                  const usage = !briefRow ? "Reçue" : briefRow.finding ? "Source de constats" : "Aucun constat";
                  const lot = use ? "Contexte ou référence" : !briefRow ? null : briefRow.lots.size
                    ? [...briefRow.lots.keys()].join(", ") : briefRow.otherLots.length ? "Hors lot retenu" : "Sans lot";
                  return (
                    <tr
                      key={document.documentId}
                      data-document-id={document.documentId}
                      aria-selected={active?.documentId === document.documentId}
                      className={
                        active?.documentId === document.documentId
                          ? "document-desk-active"
                          : ""
                      }
                    >
                      {canManage && (
                        <td>
                          <label className="document-desk-check-target">
                            <input
                              type="checkbox"
                              aria-label={`Sélectionner ${document.fileName}`}
                              disabled={busy || !eligible}
                              checked={selection.includes(document.documentId)}
                              onChange={() => toggle(document.documentId)}
                            />
                          </label>
                        </td>
                      )}
                      <td>
                        <button
                          className="document-desk-file"
                          title={document.fileName}
                          aria-label={document.fileName}
                          onClick={() => setActiveId(document.documentId)}
                        >
                          <FileText size={19} />
                          <span>{indexLabel && <strong className="block">
                            {[indexLabel.reference, `indice ${indexLabel.index}`].filter(Boolean).join(" - ")}
                          </strong>}{indexLabel?.description || document.fileName}</span>
                        </button>
                        {document.uploadStatus === "uploaded" && !document.isBeingDeleted && <div className="desk-document-use">
                          {document.clientRequest && <strong className="text-primary" title={clientRequestLabel}>Demande principale - </strong>}
                          {[document.clientRequest && document.detectedCategory === "emails" ? null : role, lot, usage].filter(Boolean).join(" - ")}
                        </div>}
                        {document.sizeBytes !== undefined && (
                          <small className="document-desk-file-size">
                            {formatFileSize(document.sizeBytes)}
                            {hasScales && scaleLabel && ` - ${scaleLabel}`}
                          </small>
                        )}
                        {canManage && state === "valid" && document.detectedCategory === "accepted_quote" && (
                          <Link className="mt-1 block text-xs font-medium text-primary underline" prefetch={false}
                            href={`/dashboard/affaires/${projectId}/devis-accepte/${document.documentId}`}>
                            Reprendre le devis
                          </Link>
                        )}
                        {document.planRevisionNotice && <IntakePlanRevision canManage={canManage} projectId={projectId} documentId={document.documentId} name={document.fileName} notice={document.planRevisionNotice}
                          impacts={document.planRevisionImpacts} className="mt-1" />}
                      </td>
                      <FileTypeCell fileName={document.fileName} mimeType={document.mimeType} />
                      <td>
                        {eligible && (embedded || state !== "valid" || plan || document.detectedCategory === "plans" || document.detectedCategory === "annexes" ||
                          document.detectedCategory === "commercial_quote" || category !== document.detectedCategory) ? (
                          <span className="desk-classification">
                            <select
                              aria-label={`Catégorie de ${document.fileName}`}
                              aria-describedby={hintId}
                              data-drawing-kind={plan ? view : undefined}
                              title={plan ? drawingMethod[view] : dossierLabels[category] + ". " + categoryPurpose[category]}
                              data-document-use={isDocumentUse(category) ? category : undefined}
                              disabled={busy}
                              value={plan && view !== "autre" ? `plans:${view}` : category}
                              onChange={event => {
                                const choice = decodeChoice(event.target.value);
                                setDrafts(prior => ({ ...prior, [document.documentId]: choice.category }));
                                setViewDrafts(prior => {
                                  const next = { ...prior };
                                  if (choice.kind) next[document.documentId] = choice.kind;
                                  else if (choice.category === "plans" && plan) next[document.documentId] = "autre";
                                  else delete next[document.documentId];
                                  return next;
                                });
                                setActiveId(document.documentId);
                              }}
                            >
                              {categoryOptions()}
                            </select>
                            {category === "methodology" && <span aria-hidden="true">Méthodologie</span>}
                          </span>
                        ) : plan ? drawingLabels[view] : dossierLabels[savedCategory(document)]}
                        {proposal && proposed && proposed !== savedCategory(document) && proposed !== category && (
                          <button type="button" className="mt-1 block text-left text-xs text-primary underline" disabled={busy}
                            aria-label={`Voir la proposition IA pour ${document.fileName}`} onClick={() => setDetailsId(document.documentId)}>
                            IA : {dossierLabels[proposed]}
                            {proposal.nature && proposal.nature !== dossierLabels[proposed] ? ` - ${proposal.nature}` : ""}
                          </button>
                        )}
                      </td>
                      <td>
                        <Button type="button" variant="ghost" size="xs" className="document-desk-status"
                          aria-label={`Détails de ${document.fileName}`}
                          aria-haspopup="dialog"
                          aria-describedby={showScore ? `confidence-${document.documentId}` : hintId ?? `state-${document.documentId}`}
                          onClick={() => setDetailsId(document.documentId)}
                          title={!embedded && aiConfidence !== null ? "Confiance de l'IA dans la catégorie proposée" : "Voir les détails du classement"}
                        >
                          <Badge size="sm" id={hintId ?? `state-${document.documentId}`}
                            variant={changed || showScore ? "warning" : aiConfidence !== null ? "info" : stateTones[state]}>
                          {state === "processing" && <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                          {showScore ? <>À vérifier <span className="dossier-score" id={`confidence-${document.documentId}`} title="Confiance du classement">{Math.round(document.confidence * 100)} %</span></>
                            : aiConfidence !== null ? <><span className="sr-only">Confiance de l&apos;IA : </span><span>{aiConfidence} %</span></>
                            : hint ? <><span className="sr-only">Catégorie proposée d&apos;après la première page du PDF.</span>
                              <span>{hint === "nomenclature" ? "Nomenclature p. 1" : "Titre p. 1"}</span></>
                            : changed
                              ? !drafts[document.documentId] && suggestedCategory(document) ? isDocumentUse(category) ? "Proposition" : "Nom du fichier" : "À enregistrer"
                              : (state === "valid" || state === "processing") && (document.classificationSource === "manual" || document.manuallyOverriddenAt)
                                ? "Classé à la main" : stateLabels[state]}
                          </Badge>
                        </Button>
                        {document.uploadStatus === "uploaded" && !document.isBeingDeleted &&
                          <span className="desk-document-reading" data-reading={documentReading(document)}>
                            {readingLabels[documentReading(document)]}
                          </span>}
                      </td>
                      <td>
                        <div className="document-desk-row-actions">
                          {eligible && !selection.includes(document.documentId) &&
                            (state !== "valid" || changed) && (
                              <Button type="button" variant="outline" size={embedded ? "icon-xs" : "xs"}
                                title={state === "valid" ? "Enregistrer" : "Valider"}
                                aria-label={embedded ? (state === "valid" ? "Enregistrer" : "Valider") + " la classification de " + document.fileName : undefined}
                                disabled={busy || category === "a_classer"}
                                onClick={() => void classify([document])}
                              >
                                {embedded && <Check aria-hidden="true" />}
                                <span className={embedded ? "sr-only" : undefined}>{state === "valid" ? "Enregistrer" : "Valider"}</span>
                              </Button>
                            )}
                          <RowActionsMenu name={document.fileName} disabled={busy} actions={[
                            hasScales && { label: "Voir les échelles", icon: <Ruler />, onSelect: () => showScales(document.documentId) },
                            canManage && document.uploadStatus === "uploaded" && !document.isBeingDeleted && {
                              label: document.clientRequest ? "Retirer le rôle de document principal"
                                : request ? "Remplacer le document principal de la demande client" : "Définir comme document principal de la demande client",
                              icon: <Star />, disabled: batchPending,
                              onSelect: () => void changeRequest(document),
                            },
                            canManage && canRetryDossierDocument(document) && {
                              label: hasPreviousAnalysis ? "Relancer l'analyse" : "Analyser",
                              icon: hasPreviousAnalysis ? <RotateCw /> : <Play />,
                              onSelect: () => requestAnalysis([document]),
                            },
                            canManage && embedded && {
                              label: document.driveSource ? "Retirer le lien de l'affaire" : "Supprimer la copie de l'affaire",
                              icon: <Trash2 />,
                              destructive: true,
                              disabled: document.isBeingDeleted || isAffaireIntakeDocumentProcessing(document),
                              onSelect: () => setRemoveId(document.documentId),
                            },
                          ]} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {rows.length === 0 && uploadFeedback.files.length === 0 && (
              <EmptyState variant="plain" headingLevel={embedded ? 3 : 2}
                title={filter === "review" && !search ? "Aucune pièce à vérifier" : "Aucun document dans cette vue"} />
            )}
          </div>
          {lastPage > 0 ? (
            <ListPagination label="Pagination des documents" page={currentPage + 1} totalPages={lastPage + 1}
              pageSize={PAGE_SIZE} total={filtered.length}
              onPageChange={next => { setPage(next - 1); setActiveId(null); }} />
          ) : search ? <footer className="document-desk-list-footer">{plural(filtered.length, "document")}</footer> : null}
        </div>
        <aside
          ref={preview}
          className="document-desk-preview"
          aria-label="Aperçu de la pièce sélectionnée"
        >
          {active ? (
            <>
              {canManage && canAnalyzeSelectedDocument(active) &&
                <div className="document-desk-preview-actions">
                  <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                    {active.clientRequest ? "Demande principale" : readingLabels[documentReading(active)]}
                  </span>
                  <Button type="button" size="sm" variant="outline" disabled={busy || batchPending}
                    onClick={() => setRetrySelection([active])}>
                    <Play aria-hidden="true" />{hasPreviousDossierDocumentAnalysis(active) ? "Réanalyser la pièce" : "Analyser la pièce"}
                  </Button>
                </div>}
              <IntakeDocumentPreview
                key={`${projectId}:${active.documentId}:${active.uploadStatus}:${active.isBeingDeleted}:${active.driveSource?.revision}:${active.driveSource?.connectionAvailable}`}
                projectId={projectId}
                document={active}
                documents={documents}
                pricingEditorId={workspace.pricingEditorId}
                onPricingSaved={onReload}
                importDpgf={canManage && active.driveSource?.connectionAvailable !== false && active.detectedCategory === "dpgf" &&
                  categoryFor(active) === "dpgf" && dossierDocumentClassificationState(active) === "valid"
                  ? { busy, open: () => onImportDpgf(active.documentId) } : undefined}
                onReviewDriveVersion={canManage && !busy && canAnalyzeSelectedDocument(active) ? () => setRetrySelection([active]) : undefined}
                onRelinkDrive={canManage && !busy ? () => openGoogleDriveImport(projectId, driveHost) : undefined}
                planScales={categoryFor(active) === "plans" ? {
                  drafts: zoneDrafts,
                  editable: canManage && !busy && canClassifyDossierDocument(active) && active.detectedCategory === "plans",
                  onSummary: label => setScaleLabels(prior => prior[coverKey(active)] === label ? prior :
                    { ...prior, [coverKey(active)]: label }),
                } : undefined}
                preferDrawing={embedded && categoryFor(active) === "plans"}
                target={previewTarget?.id === active.documentId ? previewTarget : undefined}
                canManage={canManage}
                onQuoteCover={canManage && activeKey && !quoteCovers.has(activeKey) ? rememberCover : undefined}
              />
              {activeCategory && activeCategory !== "plans" && activeCategory !== "a_classer" &&
                <div className="document-desk-preview-actions" role="status">
                  <p className="text-xs">
                    <strong className="mb-1 block">{dossierLabels[activeCategory]}</strong>
                    {activeCategory === "commercial_quote" && canManage && activeKey && quoteCovers.has(activeKey)
                      ? "Offre commerciale repérée en première page. " : ""}
                    {categoryPurpose[activeCategory]}
                    {activeCategory === "commercial_quote" && canManage && " Accepté par le client ? Choisissez « Devis accepté », puis validez."}
                  </p>
                </div>}
            </>
          ) : (
            <div className="document-desk-empty">
              <FileText size={30} />
              <p>Sélectionnez un document pour l&apos;afficher ici.</p>
            </div>
          )}
        </aside>
      </Columns>
      {canManage && (
        <GoogleDriveImport
          projectId={projectId}
          host={driveHost}
          onPickerOpenChange={onPickerOpenChange}
          showTrigger={false}
          fallbackFocus={addFilesTrigger}
          onUploadComplete={uploaded}
          onRefresh={() => void onReload()}
        />
      )}
      {retrySelection.length > 0 && <IntakeAnalysisRetryDialog projectId={projectId} count={retrySelection.length}
        mailOnly={retrySelection.every(item => isIntakeEmail(item.fileName, item.mimeType))}
        driveOnly={retrySelection.every(item => Boolean(item.driveSource))}
        isRelaunch={retrySelection.every(hasPreviousDossierDocumentAnalysis)}
        firstAnalysis={retrySelection.every(item => item.classificationStatus === "awaiting_launch")}
        onClose={() => setRetrySelection([])} onSubmit={choice => void retryAnalysis(retrySelection, choice)} />}
      <Dialog open={addFiles} onOpenChange={setAddFiles} onOpenChangeComplete={open => {
        const source = chosenUploadSource.current;
        if (open || (source !== "drive" && source !== "folder")) return;
        chosenUploadSource.current = null;
        if (source === "folder") deposits?.open();
        else openGoogleDriveImport(projectId, driveHost);
      }}>
        <DialogContent size="lg" finalFocus={addFilesTrigger}>
          <DialogHeader>
            <DialogTitle>Ajouter des documents</DialogTitle>
          </DialogHeader>
          {canManage && <div className="flex flex-wrap gap-2">
            <Button variant="outline" type="button" disabled={busy} onClick={() => {
              chosenUploadSource.current = "drive";
              setAddFiles(false);
            }}>
              <HardDrive aria-hidden="true" /> Google Drive
            </Button>
            {deposits && <Button variant="outline" type="button" disabled={busy} onClick={() => {
              chosenUploadSource.current = "folder";
              setAddFiles(false);
            }}>
              <FolderOpen aria-hidden="true" /> Dossier ou ZIP
            </Button>}
          </div>}
          <h3 className="text-sm font-semibold">Fichiers locaux</h3>
          <SupplierDocumentsHint />
          {/* A folder or a ZIP dropped here goes whole to the deposit, as from its button. */}
          <div onDropCapture={(event) => {
            if (!deposits || busy || !holdsWholeDossier(event.dataTransfer)) return;
            event.preventDefault();
            event.stopPropagation();
            deposits.drop(event.dataTransfer);
            setAddFiles(false);
          }}>
            <IntakeDropzone
              projectId={projectId}
              onUploadComplete={() => void onReload()}
              onUploadEvent={(event) => {
                uploadFeedback.onUploadEvent(event);
                if (event.type === "started") showDepositedFiles();
              }}
            />
          </div>
        </DialogContent>
      </Dialog>
      {canManage && removal && (
        <IntakeDeleteDialog projectId={projectId} document={removal}
          disabled={busy || Boolean(removal.isBeingDeleted)}
          onPendingChange={setSaving} onClose={() => setRemoveId(null)}
          onRemoved={() => {
            setSelection(ids => ids.filter(id => id !== removal.documentId));
            setBulkCategory("");
            void onReload();
          }} />
      )}
      <Dialog
        open={Boolean(details)}
        onOpenChange={(open) => {
          if (!open && !saving) setDetailsId(null);
        }}
      >
        <DialogContent size="lg" className="max-h-[90dvh] overflow-y-auto" aria-busy={saving || analysis === "reading"}>
          <DialogHeader>
            <DialogTitle>Document et détails</DialogTitle>
          </DialogHeader>
          {details && (
            <IntakeDocumentCard
              document={details}
              projectId={projectId}
              canManage={canManage && !running.current && !analysis}
              canClassify={canClassifyDossierDocument(details)}
              onPendingChange={setSaving}
              onReclassified={() => void onReload()}
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
