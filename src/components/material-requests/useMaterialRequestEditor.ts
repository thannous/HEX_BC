"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from "react";

import { useOptionalUserContext } from "@/lib/auth/user-context";
import { isEstimateApiError } from "@/lib/estimates/client-errors";
import {
  materialRequestLineAlerts,
  type AlertContext,
  type MaterialRequestLineAlert,
} from "@/lib/material-requests/alerts";
import {
  bulkDeleteMaterialRequestLines,
  bulkUpdateMaterialRequestLines,
  createMaterialRequestLineArticle,
  createMaterialRequestLines,
  createMaterialRequestSupplier,
  deleteMaterialRequestFile,
  deleteMaterialRequestLine,
  fetchMaterialRequest,
  fetchMaterialRequestCandidates,
  fetchMaterialRequestSupplierProposals,
  isLineChanged,
  isPresumptionChanged,
  linkMaterialRequestLineArticle,
  materialRequestErrorMessage,
  readBlockedLines,
  reopenMaterialRequestLines,
  replaceMaterialRequestLines,
  retainMaterialRequestSuppliers,
  rotateMaterialRequestFile,
  unlinkMaterialRequestLineArticle,
  updateMaterialRequest,
  updateMaterialRequestLine,
  validateMaterialRequestLines,
  type MaterialRequestBlockedLine,
  type MaterialRequestEditorData,
} from "@/lib/material-requests/client";
import type {
  BulkUpdateMaterialRequestLinesInput,
  CreateMaterialRequestLineArticleInput,
  LinkMaterialRequestLineArticleInput,
  MaterialRequestArticleCandidate,
  MaterialRequestArticleSummary,
  MaterialRequestFileRotation,
  MaterialRequestLine,
  MaterialRequestLineArticleResult,
  MaterialRequestLineInput,
  MaterialRequestLineSeen,
  UpdateMaterialRequestInput,
  UpdateMaterialRequestLineInput,
} from "@/lib/material-requests/contracts";
import type {
  LineSupplierProposal,
  LineSupplierProposals,
  LineSupplierReference,
} from "@/lib/material-requests/supplier-contracts";

import { lineTitle } from "./format";
import { uploadMaterialRequestPhotos, type PhotoUploadStep } from "./photo-upload";

/**
 * `validated`: how many lines a validation really validated (lines held back are not counted).
 * `blocked`: nothing was done and the editor state already says why (lines refused by the server, or
 * held back because their last change is not saved); the caller adds no message of its own.
 */
export type SaveResult = { ok: true; validated?: number } | { ok: false; message: string; blocked?: true; writeUnconfirmed?: true };

/** A line whose last change is on its way to the server, or was refused by it and is still on screen. */
export type LineChangeState = "saving" | "failed";

/** Lines an action left out because a change typed on them is not saved. */
export type WithheldLines = { action: "validate" | "apply"; lineIds: string[] };

/**
 * The article proposals of one line, as the screen may use them. `stale`: the line, or what its
 * proposals depend on, changed since they were read; fresh ones are on their way.
 */
export type LineProposals =
  | { status: "loading" | "error" | "stale" }
  | { status: "ready"; candidates: MaterialRequestArticleCandidate[] };

/**
 * What the last link of a line taught or changed, said beside it until it is unlinked: the usual name
 * learned, a validated line returned to draft, a unit replaced by the article's (the quantity was
 * counted in the technician's unit, so the server marks it to check).
 */
export type ArticleNotice = {
  aliasLearned: string | null;
  reopened: boolean;
  quantityToCheck: boolean;
  /** The columns the link wrote from the article (TI-691: the owner could not see what the link had filled). */
  filled: string[];
};

/** The columns a link may write from the article, as the table names them. */
const FILLED_COLUMNS: ReadonlyArray<[keyof MaterialRequestLine, string]> = [
  ["product_type", "type"],
  ["material", "matière"],
  ["material_precision", "précision"],
  ["dimension", "dimension"],
  ["unit", "unité"],
];

function noticeOf(before: MaterialRequestLine | undefined, after: MaterialRequestLine, aliasLearned: string | null): ArticleNotice {
  return {
    aliasLearned,
    reopened: before?.status === "validated" && after.status === "draft",
    quantityToCheck: before?.quantity_doubtful !== true && after.quantity_doubtful,
    filled: before
      ? FILLED_COLUMNS.filter(([column]) => (before[column] ?? null) !== (after[column] ?? null)).map(([, label]) => label)
      : [],
  };
}

export type ArticleLinkEntry = { lineId: string; input: LinkMaterialRequestLineArticleInput };

/** `left`: lines of the request still without an article once the bulk link is done. */
export type BulkLinkResult = { linked: number; left: number; failures: string[] };

/**
 * The supplier proposals of the request and the references at the lines' suppliers (TI-691): one read for
 * the page, then again after a change that makes them stale.
 */
export type SupplierProposalsStatus = "loading" | "ready" | "error";

export type SupplierRetainEntry = { lineId: string; supplierId: string };

/**
 * `skipped`: the line had a supplier by the time the server wrote (set meanwhile): it was left alone, and
 * the request is read again so the screen shows it.
 */
export type RetainResult = { ok: true; skipped: boolean } | { ok: false; message: string };

/**
 * `skipped`: lines left alone because they had a supplier by then. `failures`: how many lines a refused
 * request covered, with the server's sentence (nothing of that request was written).
 */
export type BulkRetainResult = {
  retained: number;
  skipped: number;
  failures: Array<{ count: number; message: string }>;
};

/** A supplier chosen in the line's select is on its way, or was refused and is still shown there. */
export const SUPPLIER_CHOICE_HELD =
  "Un autre choix de fournisseur de cette ligne n’est pas encore enregistré : réessayez quand il l’est.";

/** The columns the matcher reads: a change of one of them makes the line's proposals stale. */
const MATCHED_COLUMNS: ReadonlySet<string> = new Set([
  "reference",
  "product_type",
  "material",
  "material_precision",
  "dimension",
  "unit",
  // Without a material of its own, a line of the affaire is matched in the request's presumed material,
  // an overhead line in none: its imputation changes its proposals.
  "imputation",
]);

/** The link fills the line's columns from the article: a change still on screen would be overwritten. */
export const ARTICLE_LINK_HELD =
  "Une modification de cette ligne n’est pas enregistrée : elle ne peut pas être rattachée à un article en l’état.";

function touchesMatchedColumns(patch: object): boolean {
  return Object.keys(patch).some((key) => MATCHED_COLUMNS.has(key));
}

export type MaterialRequestEditorApi = {
  projectId: string;
  requestId: string;
  data: MaterialRequestEditorData;
  /** The lines of the request by id, for what names a line it only knows the id of (a quote, an order, a refusal). */
  linesById: ReadonlyMap<string, MaterialRequestLine>;
  canWrite: boolean;
  alertContext: AlertContext;
  alertsByLine: ReadonlyMap<string, MaterialRequestLineAlert[]>;
  /** Answer of the last refused validation, until the operator closes it or validates again. */
  blocked: MaterialRequestBlockedLine[] | null;
  dismissBlocked: () => void;
  /**
   * How many validated lines the last change of the request returned to draft, because they relied on
   * the presumed material; null once the operator has read it.
   */
  reopenedByRequestChange: number | null;
  dismissReopened: () => void;
  /** Lines with a change that is not saved yet, or that could not be saved: they cannot be validated. */
  lineChanges: ReadonlyMap<string, LineChangeState>;
  /** The operator dropped a change that could not be saved: these columns of the line are clean again. */
  forgetLineFailure: (lineId: string, fields: readonly string[]) => void;
  /** Lines the last validation or bulk change left out, until the operator has read it. */
  withheld: WithheldLines | null;
  dismissWithheld: () => void;
  updateRequest: (patch: UpdateMaterialRequestInput) => Promise<SaveResult>;
  saveLine: (lineId: string, patch: UpdateMaterialRequestLineInput) => Promise<SaveResult>;
  addLines: (lines: MaterialRequestLineInput[]) => Promise<SaveResult>;
  /**
   * Splits the message again: every line shown gives way to these drafts, in one request. The server refuses
   * while a line is validated or in a quote, or once the lines are no longer those shown (read again then).
   * `seen`: the lines the office saw when it chose, for a replacement decided some time before it is written (the AI
   * reading of the photos): their ids, and their content as `JSON.stringify` gave it. The replacement is then refused,
   * with REPLACED_LINES_CHANGED and nothing sent, unless at its turn in the queue of writes the lines still read the
   * same and no change typed on one is unsaved; and with REPLACED_LINES_TYPING while a field of a line holds the
   * cursor (what is typed there is in no answer yet). What the office did meanwhile is never thrown away.
   */
  replaceLines: (lines: MaterialRequestLineInput[], seen?: { ids: readonly string[]; content: string }) => Promise<SaveResult>;
  removeLine: (lineId: string) => Promise<SaveResult>;
  removeLines: (ids: string[]) => Promise<SaveResult>;
  applyToLines: (ids: string[], patch: BulkUpdateMaterialRequestLinesInput["patch"]) => Promise<SaveResult>;
  validateLines: (ids: string[]) => Promise<SaveResult>;
  reopenLines: (ids: string[]) => Promise<SaveResult>;
  /** The photos are listed only once the server has checked them; until then `onStep` says where it is. */
  addFiles: (files: readonly File[], onStep?: (progress: PhotoUploadStep) => void) => Promise<SaveResult>;
  rotateFile: (fileId: string, rotation: MaterialRequestFileRotation) => Promise<SaveResult>;
  removeFile: (fileId: string) => Promise<SaveResult>;
  /** Every article linked to a line of the request, by id. */
  articles: Readonly<Record<string, MaterialRequestArticleSummary>>;
  /** Read once for the page, then again after a change that makes them stale; never per line. */
  proposalsOf: (lineId: string) => LineProposals;
  retryProposals: () => void;
  articleNotices: ReadonlyMap<string, ArticleNotice>;
  /**
   * Lines whose link or unlink the server refused because they changed since they were read: its
   * sentence, kept beside the line after the request was read again, until the next link or unlink.
   */
  articleConflicts: ReadonlyMap<string, string>;
  /** Refused, with ARTICLE_LINK_HELD, while a change of the line is on its way or was refused. */
  linkArticle: (lineId: string, input: LinkMaterialRequestLineArticleInput) => Promise<SaveResult>;
  /** One gesture, one request per line, in order; a line holding an unsaved change is left out. */
  linkArticles: (entries: readonly ArticleLinkEntry[]) => Promise<BulkLinkResult>;
  unlinkArticle: (lineId: string) => Promise<SaveResult>;
  createArticle: (lineId: string, input: CreateMaterialRequestLineArticleInput) => Promise<SaveResult>;
  /**
   * The supplier proposed for a line that has an article and no supplier, once read; null otherwise
   * (none, not read yet, or stale while it is read again).
   */
  supplierProposalOf: (lineId: string) => LineSupplierProposal | null;
  /**
   * The article's reference at the supplier of a line that has both, from the same read (readers too);
   * null when unknown, or while it is read again.
   */
  supplierReferenceOf: (lineId: string) => LineSupplierReference | null;
  supplierProposalsStatus: SupplierProposalsStatus;
  retrySupplierProposals: () => void;
  /**
   * Sets the line's supplier, in the queue of writes, only if it still has none. A refusal leaves nothing
   * unsaved on screen: the line stays as the server holds it and is not held back from validation.
   */
  retainSupplier: (lineId: string, supplierId: string) => Promise<RetainResult>;
  /**
   * Adds a supplier the list does not hold, known by its name alone, and lists it at once. It is not given to any
   * line: the caller chooses it next, as it would any other.
   */
  createSupplier: (name: string) => Promise<{ ok: true; id: string } | { ok: false; message: string }>;
  /** One request for all the lines; a line whose supplier choice is not saved is left out and reported. */
  retainSuppliers: (entries: readonly SupplierRetainEntry[]) => Promise<BulkRetainResult>;
  /**
   * The reference read for the line at its supplier is current (it may still be null: the catalogue does not
   * know it). False while it is read, or read again after a change.
   */
  supplierReferenceKnown: (lineId: string) => boolean;
  /**
   * A write of the consultation (quotes, TI-691 delivery 2), in the same queue as the lines' writes: a quote
   * retained after a line change is sent once that change has been answered.
   */
  queueWrite: <T>(call: () => Promise<T>) => Promise<T>;
  /** Lines the server changed through another route (a retained quote prices them): they replace ours. */
  mergeServerLines: (lines: readonly MaterialRequestLine[]) => void;
  /**
   * Those lines that are not validated, as the last answer left them (read at a write's turn in the queue, before
   * any render), named by what they ask and in the order of the request. A line no longer in the request is not
   * counted.
   */
  unvalidatedNames: (lineIds: readonly string[]) => string[];
};

export type MaterialRequestEditorState =
  | { status: "loading" }
  | { status: "error"; message: string; retry: () => void }
  | { status: "ready"; editor: MaterialRequestEditorApi };

function byPosition(lines: MaterialRequestLine[]): MaterialRequestLine[] {
  return [...lines].sort((left, right) => left.position - right.position);
}

/** The server's lines replace ours one by one; lines it created are added. */
function mergeLines(data: MaterialRequestEditorData, lines: MaterialRequestLine[]): MaterialRequestEditorData {
  const incoming = new Map(lines.map((line) => [line.id, line]));
  const known = new Set(data.lines.map((line) => line.id));
  return {
    ...data,
    lines: byPosition([
      ...data.lines.map((line) => incoming.get(line.id) ?? line),
      ...lines.filter((line) => !known.has(line.id)),
    ]),
  };
}

/** The line as linked by the server, and its article among the request's. */
function applyArticleLink(
  data: MaterialRequestEditorData,
  result: MaterialRequestLineArticleResult,
): MaterialRequestEditorData {
  return {
    ...mergeLines(data, [result.line]),
    articles: { ...(data.articles ?? {}), [result.article.id]: result.article },
  };
}

type ProposalsRead = { status: "loading" | "ready" | "error"; lines: Record<string, MaterialRequestArticleCandidate[]> };

type SupplierProposalsRead = { status: SupplierProposalsStatus } & LineSupplierProposals;

/** A replacement decided before a reading, refused because the lines are no longer the ones the office saw. */
export const REPLACED_LINES_CHANGED =
  "Les lignes ont changé pendant la lecture : rien n’a été remplacé. Relancez l’analyse pour choisir à nouveau.";

/** The same, because the office was typing in a line when the replacement's turn came. */
export const REPLACED_LINES_TYPING =
  "Une ligne était en cours de saisie à la fin de la lecture : rien n’a été remplacé. Terminez la saisie, puis relancez l’analyse pour choisir à nouveau.";

/** The section of the lines marks itself with this attribute (MaterialRequestLines). */
const LINES_SECTION_ATTRIBUTE = "data-material-request-lines";

/**
 * A text field of a line holds the cursor. A cell keeps what is typed to itself until it is left or Enter is pressed:
 * neither the lines nor the writes know it yet, and replacing the rows would drop it with its cell.
 */
function lineFieldHasFocus(): boolean {
  const active = typeof document === "undefined" ? null : document.activeElement;
  return active instanceof HTMLElement
    && active.matches("input:not([type='checkbox']):not([type='radio']), textarea")
    && active.closest(`[${LINES_SECTION_ATTRIBUTE}]`) !== null;
}

/** Said beside a line whose supplier was set meanwhile (another tab, another session): the retain left it alone. */
export const SUPPLIER_ALREADY_SET = "La ligne avait déjà un fournisseur : non modifiée.";

/**
 * State of one request on screen. Every write goes to the server one after the other, in the order the
 * operator made them, and the screen then shows what the server answered.
 */
export function useMaterialRequestEditor(projectId: string, requestId: string): MaterialRequestEditorState {
  const expectedUserId = useOptionalUserContext()?.profile?.id;
  const [data, setDataState] = useState<MaterialRequestEditorData | null>(null);
  /**
   * The request as the last answer left it, before any render: a write queued behind another one reads the line
   * statuses that answer gave (a quote is not retained on a line just reopened). A link also compares the line's
   * status before and after with it.
   */
  const latest = useRef<MaterialRequestEditorData | null>(null);
  const setData = useCallback((next: SetStateAction<MaterialRequestEditorData | null>) => {
    // Every change is applied here and by React in the same order, with the same pure functions.
    latest.current = typeof next === "function" ? next(latest.current) : next;
    setDataState(next);
  }, []);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [blocked, setBlocked] = useState<MaterialRequestBlockedLine[] | null>(null);
  const [reopenedByRequestChange, setReopenedByRequestChange] = useState<number | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  /**
   * Per line: the saves not answered yet and the columns whose last save failed. Kept in a ref because a
   * validation queued behind a save must read that save's outcome the moment its own turn comes, before
   * any render; `lineChanges` is the same thing for the screen.
   */
  const lineWrites = useRef(new Map<string, { pending: number; failed: Set<string> }>());
  const [lineChanges, setLineChanges] = useState<ReadonlyMap<string, LineChangeState>>(new Map());
  const [withheld, setWithheld] = useState<WithheldLines | null>(null);
  const leaving = useRef<AbortController | null>(null);
  const [proposals, setProposals] = useState<ProposalsRead>({ status: "loading", lines: {} });
  /** Bumped by every change that makes proposals stale: the page reads them all again, once. */
  const [proposalsVersion, setProposalsVersion] = useState(0);
  const [staleProposals, setStaleProposals] = useState<ReadonlySet<string> | "all">(new Set<string>());
  const [articleNotices, setArticleNotices] = useState<ReadonlyMap<string, ArticleNotice>>(new Map());
  const [articleConflicts, setArticleConflicts] = useState<ReadonlyMap<string, string>>(new Map());
  const [supplierProposals, setSupplierProposals] = useState<SupplierProposalsRead>({
    status: "loading",
    lines: {},
    references: {},
  });
  /** Bumped by every change that makes supplier proposals stale: the page reads them all again, once. */
  const [supplierProposalsVersion, setSupplierProposalsVersion] = useState(0);
  const [staleSupplierProposals, setStaleSupplierProposals] = useState<ReadonlySet<string> | "all">(new Set<string>());
  /**
   * Per line: the supplier choices of its select not answered yet. A proposal retained meanwhile would be
   * sent after them and overwrite the choice the operator made first.
   */
  const supplierWrites = useRef(new Map<string, number>());

  const loaded = data !== null;
  const writable = data?.canWrite === true;
  // Proposals are for the office: a reader has nothing to link, and is never sent for them.
  useEffect(() => {
    if (!loaded || !writable) return;
    const abort = new AbortController();
    fetchMaterialRequestCandidates(projectId, requestId, abort.signal)
      .then((lines) => {
        if (abort.signal.aborted) return;
        setProposals({ status: "ready", lines });
        setStaleProposals(new Set<string>());
      })
      .catch(() => {
        if (!abort.signal.aborted) setProposals((current) => ({ ...current, status: "error" }));
      });
    return () => abort.abort();
  }, [loaded, writable, proposalsVersion, projectId, requestId]);

  const markProposalsStale = useCallback((lineIds: readonly string[] | "all") => {
    setStaleProposals((current) =>
      lineIds === "all" || current === "all" ? "all" : new Set([...current, ...lineIds]),
    );
    setProposalsVersion((current) => current + 1);
  }, []);

  const retryProposals = useCallback(() => {
    setProposals((current) => ({ ...current, status: "loading" }));
    setProposalsVersion((current) => current + 1);
  }, []);

  // Read by readers too: the same answer carries the references at the lines' suppliers. A reader is
  // never offered a proposal.
  useEffect(() => {
    if (!loaded) return;
    const abort = new AbortController();
    fetchMaterialRequestSupplierProposals(projectId, requestId, abort.signal)
      .then((answer) => {
        if (abort.signal.aborted) return;
        setSupplierProposals({ status: "ready", ...answer });
        setStaleSupplierProposals(new Set<string>());
      })
      .catch(() => {
        if (!abort.signal.aborted) setSupplierProposals((current) => ({ ...current, status: "error" }));
      });
    return () => abort.abort();
  }, [loaded, supplierProposalsVersion, projectId, requestId]);

  /**
   * A line's proposal depends on its article, on the supplier the request names, and on the line having
   * no supplier; its reference, on its article and its supplier. A supplier chosen, removed or retained, an
   * article linked or unlinked, or the request's supplier changed read them again.
   */
  const markSupplierProposalsStale = useCallback((lineIds: readonly string[] | "all") => {
    setStaleSupplierProposals((current) =>
      lineIds === "all" || current === "all" ? "all" : new Set([...current, ...lineIds]),
    );
    setSupplierProposalsVersion((current) => current + 1);
  }, []);

  const retrySupplierProposals = useCallback(() => {
    setSupplierProposals((current) => ({ ...current, status: "loading" }));
    setSupplierProposalsVersion((current) => current + 1);
  }, []);

  const holdsSupplierChoice = useCallback(
    (lineId: string) =>
      (supplierWrites.current.get(lineId) ?? 0) > 0 || lineWrites.current.get(lineId)?.failed.has("supplier_id") === true,
    [],
  );

  // Leaving the request while photos are on their way drops what was prepared for them.
  useEffect(() => {
    const controller = new AbortController();
    leaving.current = controller;
    return () => controller.abort();
  }, [projectId, requestId]);

  useEffect(() => {
    const abort = new AbortController();
    fetchMaterialRequest(projectId, requestId, abort.signal)
      .then((next) => {
        if (!abort.signal.aborted) setData({ ...next, lines: byPosition(next.lines) });
      })
      .catch((error: unknown) => {
        if (!abort.signal.aborted) {
          setLoadError(materialRequestErrorMessage(error, "La demande n’a pas pu être chargée."));
        }
      });
    return () => abort.abort();
  }, [projectId, requestId, attempt, setData]);

  const retry = useCallback(() => {
    setLoadError(null);
    setAttempt((current) => current + 1);
  }, []);

  const enqueue = useCallback(<T,>(call: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(call, call);
    queue.current = next.catch(() => undefined);
    return next;
  }, []);

  const run = useCallback(
    async <T,>(
      call: () => Promise<T>,
      apply: (current: MaterialRequestEditorData, result: T) => MaterialRequestEditorData,
      fallback: string,
    ): Promise<SaveResult> => {
      try {
        const result = await enqueue(call);
        setData((current) => (current ? apply(current, result) : current));
        return { ok: true };
      } catch (error) {
        return { ok: false, message: materialRequestErrorMessage(error, fallback) };
      }
    },
    [enqueue, setData],
  );

  /** Positions and counts are the server's: after a removal, read them again without a loading state. */
  const resync = useCallback(async () => {
    try {
      const next = await enqueue(() => fetchMaterialRequest(projectId, requestId));
      setData({ ...next, lines: byPosition(next.lines) });
    } catch {
      // The screen keeps what it has; the next action or a reload will say what is wrong.
    }
  }, [enqueue, projectId, requestId, setData]);

  const publishLineChanges = useCallback(() => {
    const next = new Map<string, LineChangeState>();
    for (const [lineId, record] of lineWrites.current) {
      if (record.failed.size > 0) next.set(lineId, "failed");
      else if (record.pending > 0) next.set(lineId, "saving");
    }
    setLineChanges(next);
  }, []);

  const forgetLineFailure = useCallback(
    (lineId: string, fields: readonly string[]) => {
      const record = lineWrites.current.get(lineId);
      if (!record) return;
      for (const field of fields) record.failed.delete(field);
      publishLineChanges();
    },
    [publishLineChanges],
  );

  /** A change of the line is on its way, or was refused and is still on screen. */
  const holdsUnsavedChange = useCallback((lineId: string) => {
    const record = lineWrites.current.get(lineId);
    return record !== undefined && (record.pending > 0 || record.failed.size > 0);
  }, []);

  /** The columns the matcher read, as this screen shows them now. */
  const seenOf = useCallback((lineId: string): MaterialRequestLineSeen | undefined => {
    const line = latest.current?.lines.find((entry) => entry.id === lineId);
    if (!line) return undefined;
    const { reference, product_type, material, material_precision, dimension, unit, imputation } = line;
    return { reference, product_type, material, material_precision, dimension, unit, imputation };
  }, []);

  const setConflict = useCallback((lineId: string, message: string | null) => {
    setArticleConflicts((current) => {
      if (message === null && !current.has(lineId)) return current;
      const next = new Map(current);
      if (message === null) next.delete(lineId);
      else next.set(lineId, message);
      return next;
    });
  }, []);

  /**
   * The line changed since it was read (another session, another tab): nothing was written. The request
   * is read again, as for a confirmation of a presumption that changed, so the operator decides on the
   * line as it now is; the server's sentence stays beside it.
   */
  const reportLineChanged = useCallback(
    async (lineId: string, error: unknown, fallback: string): Promise<SaveResult> => {
      const message = materialRequestErrorMessage(error, fallback);
      setConflict(lineId, message);
      await resync();
      markProposalsStale([lineId]);
      markSupplierProposalsStale([lineId]);
      return { ok: false, blocked: true, message };
    },
    [markProposalsStale, markSupplierProposalsStale, resync, setConflict],
  );

  /**
   * A link (to a proposal, or to an article created from the line): the server fills the line's columns
   * from the article, so a line holding a change that is not saved is never linked, neither when the
   * gesture is made nor when its turn in the queue comes.
   */
  const settleArticleLink = useCallback(
    async (
      lineId: string,
      call: () => Promise<MaterialRequestLineArticleResult>,
      fallback: string,
    ): Promise<SaveResult> => {
      if (holdsUnsavedChange(lineId)) return { ok: false, message: ARTICLE_LINK_HELD };
      const before = latest.current?.lines.find((line) => line.id === lineId);
      setConflict(lineId, null);
      try {
        const result = await enqueue(async () => (holdsUnsavedChange(lineId) ? null : call()));
        if (result === null) return { ok: false, message: ARTICLE_LINK_HELD };
        setData((current) => (current ? applyArticleLink(current, result) : current));
        setArticleNotices((current) => new Map(current).set(lineId, noticeOf(before, result.line, result.alias_learned)));
        // The usual name just learned can change what other lines are proposed.
        markProposalsStale([]);
        markSupplierProposalsStale([lineId]);
        return { ok: true };
      } catch (error) {
        if (isLineChanged(error)) return reportLineChanged(lineId, error, fallback);
        return { ok: false, message: materialRequestErrorMessage(error, fallback) };
      }
    },
    [enqueue, holdsUnsavedChange, markProposalsStale, markSupplierProposalsStale, reportLineChanged, setConflict, setData],
  );

  const actions = useMemo(
    () => ({
      updateRequest: async (patch: UpdateMaterialRequestInput): Promise<SaveResult> => {
        try {
          const { request, reopened_line_ids } = await enqueue(() => updateMaterialRequest(projectId, requestId, patch));
          const reopened = new Set(reopened_line_ids);
          // The lines and the sentence about them change in the same render.
          setData((current) =>
            current
              ? {
                  ...current,
                  request,
                  lines: current.lines.map((line) =>
                    reopened.has(line.id) ? { ...line, status: "draft" as const, validated_at: null } : line,
                  ),
                }
              : current,
          );
          if (reopened.size > 0) setReopenedByRequestChange(reopened.size);
          // A line that names no material is matched with the request's presumed one.
          if ("presumed_material" in patch || "material_confirmed" in patch) markProposalsStale("all");
          // The supplier the technician named comes first for every line.
          if ("presumed_supplier_id" in patch || "supplier_confirmed" in patch) markSupplierProposalsStale("all");
          return { ok: true };
        } catch (error) {
          // The value about to be confirmed is no longer the one stored: nothing was written. The request
          // is read again first, so the operator sees what is stored now beside the server's sentence.
          if (isPresumptionChanged(error)) await resync();
          return { ok: false, message: materialRequestErrorMessage(error, "La demande n’a pas pu être enregistrée.") };
        }
      },
      saveLine: (lineId: string, patch: UpdateMaterialRequestLineInput) => {
        const fields = Object.keys(patch).filter((field) => field !== "expected_duplicate");
        let descriptionChanged = false;
        const record = lineWrites.current.get(lineId) ?? { pending: 0, failed: new Set<string>() };
        lineWrites.current.set(lineId, record);
        record.pending += 1;
        const choosesSupplier = "supplier_id" in patch;
        if (choosesSupplier) supplierWrites.current.set(lineId, (supplierWrites.current.get(lineId) ?? 0) + 1);
        publishLineChanges();
        const saved = run(
          async () => {
            // The outcome is recorded inside the queued call itself: whatever was queued behind this
            // save (a validation, a bulk change) reads it before it is sent.
            try {
              const line = await updateMaterialRequestLine(projectId, requestId, lineId, patch);
              for (const field of fields) record.failed.delete(field);
              return line;
            } catch (error) {
              descriptionChanged = isLineChanged(error);
              for (const field of fields) {
                if (field === "duplicate_acknowledged" && descriptionChanged) record.failed.delete(field);
                else record.failed.add(field);
              }
              throw error;
            } finally {
              record.pending -= 1;
              if (choosesSupplier) supplierWrites.current.set(lineId, (supplierWrites.current.get(lineId) ?? 1) - 1);
              publishLineChanges();
            }
          },
          (current, line) => mergeLines(current, [line]),
          "La ligne n’a pas pu être enregistrée.",
        );
        return saved.then(async (result) => {
          if (descriptionChanged) await resync();
          if (result.ok && touchesMatchedColumns(patch)) markProposalsStale([lineId]);
          // Removed: the line is proposed one again; chosen: its reference there is read.
          if (result.ok && choosesSupplier) markSupplierProposalsStale([lineId]);
          return result;
        });
      },
      addLines: async (lines: MaterialRequestLineInput[]): Promise<SaveResult> => {
        try {
          const created = await enqueue(() => createMaterialRequestLines(projectId, requestId, lines));
          setData((current) => (current ? mergeLines(current, created) : current));
          markProposalsStale(created.map((line) => line.id));
          return { ok: true };
        } catch (error) {
          // A missing response may follow a committed append. Refresh counts before another decision.
          void resync();
          return {
            ok: false,
            message: materialRequestErrorMessage(error, "Les lignes n’ont pas pu être ajoutées."),
            ...(!isEstimateApiError(error) || error.status >= 500 ? { writeUnconfirmed: true as const } : {}),
          };
        }
      },
      replaceLines: async (
        lines: MaterialRequestLineInput[],
        seen?: { ids: readonly string[]; content: string },
      ): Promise<SaveResult> => {
        // The lines as shown at the gesture: the server replaces those and no other.
        const replaced_ids = seen ? [...seen.ids] : (latest.current?.lines ?? []).map((line) => line.id);
        try {
          const all = await enqueue(async () => {
            // At this write's turn every earlier write was answered and applied: a line corrected, linked or given a
            // supplier since the choice reads differently, and a change that could not be saved is still held.
            if (seen && (
              JSON.stringify(latest.current?.lines ?? []) !== seen.content
              || [...lineWrites.current.values()].some((writes) => writes.pending > 0 || writes.failed.size > 0)
            )) return REPLACED_LINES_CHANGED;
            if (seen && lineFieldHasFocus()) return REPLACED_LINES_TYPING;
            return replaceMaterialRequestLines(projectId, requestId, { replaced_ids, lines });
          });
          if (typeof all === "string") return { ok: false, message: all };
          // What was said of the former lines is said of lines that no longer exist.
          lineWrites.current.clear();
          publishLineChanges();
          setArticleNotices(new Map());
          setArticleConflicts(new Map());
          setBlocked(null);
          setWithheld(null);
          setData((current) => (current ? { ...current, lines: byPosition(all) } : current));
          markProposalsStale("all");
          markSupplierProposalsStale("all");
          return { ok: true };
        } catch (error) {
          // Refused: the screen shows the lines as the server holds them, whatever changed in between.
          void resync();
          return { ok: false, message: materialRequestErrorMessage(error, "Les lignes n’ont pas pu être remplacées.") };
        }
      },
      removeLine: async (lineId: string) => {
        const result = await run(
          () => deleteMaterialRequestLine(projectId, requestId, lineId),
          (current) => ({ ...current, lines: current.lines.filter((line) => line.id !== lineId) }),
          "La ligne n’a pas pu être supprimée.",
        );
        if (result.ok) {
          lineWrites.current.delete(lineId);
          publishLineChanges();
          void resync();
        }
        return result;
      },
      removeLines: async (ids: string[]): Promise<SaveResult> => {
        try {
          const deletedIds = await enqueue(async () => {
            if (ids.some((id) => lineWrites.current.get(id)?.failed.size)) return null;
            return bulkDeleteMaterialRequestLines(projectId, requestId, ids);
          });
          if (deletedIds === null) {
            return { ok: false, message: "Enregistrez ou abandonnez les modifications des lignes sélectionnées avant de les supprimer." };
          }
          const deleted = new Set(deletedIds);
          setData((current) => (current ? { ...current, lines: current.lines.filter((line) => !deleted.has(line.id)) } : current));
          for (const id of deleted) lineWrites.current.delete(id);
          publishLineChanges();
          void resync();
          return { ok: true };
        } catch (error) {
          void resync();
          return {
            ok: false,
            message: materialRequestErrorMessage(error, "Les lignes sélectionnées n’ont pas pu être supprimées."),
          };
        }
      },
      applyToLines: async (ids: string[], patch: BulkUpdateMaterialRequestLinesInput["patch"]): Promise<SaveResult> => {
        setWithheld(null);
        const fields = Object.keys(patch);
        try {
          const outcome = await enqueue(async () => {
            // A value typed in one of these columns and not saved is still on screen with its message:
            // the bulk change leaves that line alone instead of slipping another value under it.
            const held = ids.filter((id) => {
              const record = lineWrites.current.get(id);
              return record !== undefined && fields.some((field) => record.failed.has(field));
            });
            const ready = ids.filter((id) => !held.includes(id));
            const lines =
              ready.length > 0 ? await bulkUpdateMaterialRequestLines(projectId, requestId, { ids: ready, patch }) : [];
            return { held, ready, lines };
          });
          setData((current) => (current ? mergeLines(current, outcome.lines) : current));
          if (outcome.ready.length > 0 && touchesMatchedColumns(patch)) markProposalsStale(outcome.ready);
          if (outcome.ready.length > 0 && "supplier_id" in patch) markSupplierProposalsStale(outcome.ready);
          if (outcome.held.length > 0) setWithheld({ action: "apply", lineIds: outcome.held });
          return outcome.ready.length > 0
            ? { ok: true }
            : { ok: false, blocked: true, message: "Aucune ligne n’a été modifiée." };
        } catch (error) {
          return {
            ok: false,
            message: materialRequestErrorMessage(error, "La modification n’a pas pu être appliquée à la sélection."),
          };
        }
      },
      validateLines: async (ids: string[]): Promise<SaveResult> => {
        setBlocked(null);
        setWithheld(null);
        // Lines left out are reported even when the server then refuses the others.
        let held: string[] = [];
        try {
          const lines = await enqueue(async () => {
            // Every save made before this validation has answered by now. A line whose change was
            // refused, or is still to be sent, is not validated: the server would validate the values it
            // holds, not the ones on screen, and the settled row would hide the typed value and its error.
            held = ids.filter((id) => {
              const record = lineWrites.current.get(id);
              return record !== undefined && (record.pending > 0 || record.failed.size > 0);
            });
            const ready = ids.filter((id) => !held.includes(id));
            return ready.length > 0 ? validateMaterialRequestLines(projectId, requestId, ready) : [];
          });
          setData((current) => (current ? mergeLines(current, lines) : current));
          if (held.length > 0) setWithheld({ action: "validate", lineIds: held });
          return lines.length > 0 || held.length === 0
            ? { ok: true, validated: lines.length }
            : { ok: false, blocked: true, message: "Rien n’a été validé." };
        } catch (error) {
          if (held.length > 0) setWithheld({ action: "validate", lineIds: held });
          const refused = readBlockedLines(error);
          if (refused) {
            setBlocked(refused);
            return { ok: false, blocked: true, message: "Rien n’a été validé." };
          }
          return { ok: false, message: materialRequestErrorMessage(error, "Les lignes n’ont pas pu être validées.") };
        }
      },
      reopenLines: (ids: string[]) =>
        run(() => reopenMaterialRequestLines(projectId, requestId, ids), mergeLines, "Les lignes n’ont pas pu être rouvertes."),
      // Outside the queue of writes: the lines stay editable while the photos travel.
      addFiles: async (files: readonly File[], onStep?: (progress: PhotoUploadStep) => void): Promise<SaveResult> => {
        const result = await uploadMaterialRequestPhotos({
          expectedUserId,
          projectId,
          requestId,
          files,
          onStep,
          signal: leaving.current?.signal,
        });
        if (!result.ok) return { ok: false, message: result.message };
        setData((current) => {
          if (!current) return current;
          const known = new Set(current.files.map((file) => file.id));
          return { ...current, files: [...current.files, ...result.files.filter((file) => !known.has(file.id))] };
        });
        return { ok: true };
      },
      rotateFile: async (fileId: string, rotation: MaterialRequestFileRotation) => {
        // The photo turns at once; the server's answer, or a fresh read after a failure, has the last word.
        setData((current) =>
          current
            ? { ...current, files: current.files.map((file) => (file.id === fileId ? { ...file, rotation } : file)) }
            : current,
        );
        const result = await run(
          () => rotateMaterialRequestFile(projectId, requestId, fileId, rotation),
          (current, saved) => ({
            ...current,
            files: current.files.map((file) => (file.id === saved.id ? { ...file, ...saved, rotation: file.rotation } : file)),
          }),
          "La rotation n’a pas pu être enregistrée.",
        );
        if (!result.ok) void resync();
        return result;
      },
      removeFile: (fileId: string) =>
        run(
          () => deleteMaterialRequestFile(projectId, requestId, fileId),
          (current) => ({ ...current, files: current.files.filter((file) => file.id !== fileId) }),
          "La pièce jointe n’a pas pu être retirée.",
        ),
      linkArticle: (lineId: string, input: LinkMaterialRequestLineArticleInput) => {
        // The line as shown when the office chose: the server refuses the link if it changed since.
        const withSeen = { ...input, expected_line: input.expected_line ?? seenOf(lineId) };
        return settleArticleLink(
          lineId,
          () => linkMaterialRequestLineArticle(projectId, requestId, lineId, withSeen),
          "L’article n’a pas pu être rattaché.",
        );
      },
      createArticle: (lineId: string, input: CreateMaterialRequestLineArticleInput) =>
        settleArticleLink(
          lineId,
          () => createMaterialRequestLineArticle(projectId, requestId, lineId, input),
          "L’article n’a pas pu être créé.",
        ),
      linkArticles: async (chosen: readonly ArticleLinkEntry[]): Promise<BulkLinkResult> => {
        const before = new Map((latest.current?.lines ?? []).map((line) => [line.id, line]));
        // Taken at the gesture, before any queued save answers: the lines as the proposals were shown on.
        const entries = chosen.map((entry) => ({
          ...entry,
          input: { ...entry.input, expected_line: entry.input.expected_line ?? seenOf(entry.lineId) },
        }));
        for (const entry of entries) setConflict(entry.lineId, null);
        const outcome = await enqueue(async () => {
          const results: MaterialRequestLineArticleResult[] = [];
          const failures: string[] = [];
          const changed = new Map<string, string>();
          for (const entry of entries) {
            // Read at each line's turn: a save queued before the gesture has answered by now.
            if (holdsUnsavedChange(entry.lineId)) {
              failures.push(ARTICLE_LINK_HELD);
              continue;
            }
            try {
              results.push(await linkMaterialRequestLineArticle(projectId, requestId, entry.lineId, entry.input));
            } catch (error) {
              const message = materialRequestErrorMessage(error, "L’article n’a pas pu être rattaché.");
              if (isLineChanged(error)) changed.set(entry.lineId, message);
              failures.push(message);
            }
          }
          return { results, failures, changed };
        });
        if (outcome.results.length > 0) {
          setData((current) => (current ? outcome.results.reduce(applyArticleLink, current) : current));
          setArticleNotices((current) => {
            const next = new Map(current);
            for (const result of outcome.results) {
              next.set(result.line.id, noticeOf(before.get(result.line.id), result.line, result.alias_learned));
            }
            return next;
          });
          markProposalsStale([]);
          markSupplierProposalsStale(outcome.results.map((result) => result.line.id));
        }
        if (outcome.changed.size > 0) {
          for (const [lineId, message] of outcome.changed) setConflict(lineId, message);
          // Read again after the queued task: inside it, a read would wait behind itself.
          await resync();
          markProposalsStale([...outcome.changed.keys()]);
          markSupplierProposalsStale([...outcome.changed.keys()]);
        }
        const linkedIds = new Set(outcome.results.map((result) => result.line.id));
        const left = (latest.current?.lines ?? []).filter((line) => !line.product_id && !linkedIds.has(line.id)).length;
        return { linked: outcome.results.length, left, failures: outcome.failures };
      },
      unlinkArticle: async (lineId: string): Promise<SaveResult> => {
        setConflict(lineId, null);
        try {
          // The server gives the line back its technician's words: its answer replaces the line whole.
          const line = await enqueue(() => unlinkMaterialRequestLineArticle(projectId, requestId, lineId));
          setData((current) => (current ? mergeLines(current, [line]) : current));
          setArticleNotices((current) => {
            const next = new Map(current);
            next.delete(lineId);
            return next;
          });
          markProposalsStale([lineId]);
          markSupplierProposalsStale([lineId]);
          return { ok: true };
        } catch (error) {
          if (isLineChanged(error)) return reportLineChanged(lineId, error, "L’article n’a pas pu être délié.");
          return { ok: false, message: materialRequestErrorMessage(error, "L’article n’a pas pu être délié.") };
        }
      },
      retainSupplier: async (lineId: string, supplierId: string): Promise<RetainResult> => {
        // Checked at the gesture: a choice queued before it would be overwritten once answered.
        if (holdsSupplierChoice(lineId)) return { ok: false, message: SUPPLIER_CHOICE_HELD };
        try {
          const { lines, skipped } = await enqueue(() =>
            retainMaterialRequestSuppliers(projectId, requestId, [{ line_id: lineId, supplier_id: supplierId }]),
          );
          setData((current) => (current ? mergeLines(current, lines) : current));
          const wasSet = skipped.includes(lineId);
          // Read again after the queued task: inside it, a read would wait behind itself.
          if (wasSet) await resync();
          markSupplierProposalsStale([lineId]);
          return { ok: true, skipped: wasSet };
        } catch (error) {
          return { ok: false, message: materialRequestErrorMessage(error, "Le fournisseur n’a pas pu être retenu.") };
        }
      },
      createSupplier: async (name: string) => {
        try {
          const created = await createMaterialRequestSupplier(name);
          setData((current) =>
            current && !current.supplierOptions.some((option) => option.id === created.id)
              ? {
                  ...current,
                  supplierOptions: [...current.supplierOptions, created].sort(
                    (left, right) => left.label.localeCompare(right.label, "fr") || left.id.localeCompare(right.id),
                  ),
                }
              : current,
          );
          return { ok: true as const, id: created.id };
        } catch (error) {
          return { ok: false as const, message: materialRequestErrorMessage(error, "Le fournisseur n’a pas pu être créé.") };
        }
      },
      retainSuppliers: async (entries: readonly SupplierRetainEntry[]): Promise<BulkRetainResult> => {
        setWithheld(null);
        const held = entries.filter((entry) => holdsSupplierChoice(entry.lineId)).map((entry) => entry.lineId);
        const ready = entries.filter((entry) => !held.includes(entry.lineId));
        if (held.length > 0) setWithheld({ action: "apply", lineIds: held });
        if (ready.length === 0) return { retained: 0, skipped: 0, failures: [] };
        try {
          const { lines, skipped } = await enqueue(() =>
            retainMaterialRequestSuppliers(
              projectId,
              requestId,
              ready.map((entry) => ({ line_id: entry.lineId, supplier_id: entry.supplierId })),
            ),
          );
          setData((current) => (current ? mergeLines(current, lines) : current));
          if (skipped.length > 0) await resync();
          markSupplierProposalsStale(ready.map((entry) => entry.lineId));
          return { retained: ready.length - skipped.length, skipped: skipped.length, failures: [] };
        } catch (error) {
          // One request: refused, nothing of it was written.
          return {
            retained: 0,
            skipped: 0,
            failures: [{ count: ready.length, message: materialRequestErrorMessage(error, "Les fournisseurs proposés n’ont pas pu être retenus.") }],
          };
        }
      },
    }),
    [
      enqueue,
      expectedUserId,
      holdsSupplierChoice,
      holdsUnsavedChange,
      markProposalsStale,
      markSupplierProposalsStale,
      projectId,
      publishLineChanges,
      reportLineChanged,
      requestId,
      resync,
      run,
      seenOf,
      setConflict,
      setData,
      settleArticleLink,
    ],
  );

  const proposalsOf = useCallback(
    (lineId: string): LineProposals => {
      if (proposals.status === "error") return { status: "error" };
      if (staleProposals === "all" || staleProposals.has(lineId)) return { status: "stale" };
      if (proposals.status === "loading") return { status: "loading" };
      return { status: "ready", candidates: proposals.lines[lineId] ?? [] };
    },
    [proposals, staleProposals],
  );

  const freshSupplierRead = useCallback(
    (lineId: string) =>
      supplierProposals.status === "ready" && staleSupplierProposals !== "all" && !staleSupplierProposals.has(lineId),
    [staleSupplierProposals, supplierProposals.status],
  );
  const supplierProposalOf = useCallback(
    (lineId: string): LineSupplierProposal | null =>
      freshSupplierRead(lineId) ? (supplierProposals.lines[lineId] ?? null) : null,
    [freshSupplierRead, supplierProposals.lines],
  );
  const supplierReferenceOf = useCallback(
    (lineId: string): LineSupplierReference | null =>
      freshSupplierRead(lineId) ? (supplierProposals.references[lineId] ?? null) : null,
    [freshSupplierRead, supplierProposals.references],
  );
  const unvalidatedNames = useCallback((lineIds: readonly string[]) => {
    const wanted = new Set(lineIds);
    return (latest.current?.lines ?? [])
      .filter((line) => wanted.has(line.id) && line.status !== "validated")
      .sort((left, right) => left.position - right.position)
      .map((line) => lineTitle(line));
  }, []);
  const mergeServerLines = useCallback(
    (lines: readonly MaterialRequestLine[]) => {
      if (lines.length === 0) return;
      setData((current) => (current ? mergeLines(current, [...lines]) : current));
      // A retained quote may change the lines' supplier: their reference there is read again.
      markSupplierProposalsStale(lines.map((line) => line.id));
    },
    [markSupplierProposalsStale, setData],
  );

  const alertContext = useMemo<AlertContext | null>(
    () => (data ? { request: data.request, lines: data.lines } : null),
    [data],
  );
  const alertsByLine = useMemo(() => {
    const alerts = new Map<string, MaterialRequestLineAlert[]>();
    if (alertContext) {
      for (const line of alertContext.lines) alerts.set(line.id, materialRequestLineAlerts(line, alertContext));
    }
    return alerts;
  }, [alertContext]);
  const lines = data?.lines;
  const linesById = useMemo(() => new Map((lines ?? []).map((line) => [line.id, line])), [lines]);
  const dismissBlocked = useCallback(() => setBlocked(null), []);
  const dismissReopened = useCallback(() => setReopenedByRequestChange(null), []);
  const dismissWithheld = useCallback(() => setWithheld(null), []);

  if (loadError && !data) return { status: "error", message: loadError, retry };
  if (!data || !alertContext) return { status: "loading" };
  return {
    status: "ready",
    editor: {
      projectId,
      requestId,
      data,
      linesById,
      canWrite: data.canWrite,
      alertContext,
      alertsByLine,
      blocked,
      dismissBlocked,
      reopenedByRequestChange,
      dismissReopened,
      lineChanges,
      forgetLineFailure,
      withheld,
      dismissWithheld,
      articles: data.articles ?? {},
      proposalsOf,
      retryProposals,
      articleNotices,
      articleConflicts,
      supplierProposalOf,
      supplierReferenceOf,
      supplierProposalsStatus: supplierProposals.status,
      retrySupplierProposals,
      supplierReferenceKnown: freshSupplierRead,
      queueWrite: enqueue,
      mergeServerLines,
      unvalidatedNames,
      ...actions,
    },
  };
}
