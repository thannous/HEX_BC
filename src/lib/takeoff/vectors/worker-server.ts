import { scaleBook } from "../sheet-zones";
import { apiKeyGroupsCall } from "@/lib/takeoff/vectors/group-local-model-server";
import type { StructuredCall } from "@/lib/ai/structured-call";
import "server-only";
import { readDefaultOnTakeoffFlag } from "@/lib/takeoff/default-on-flags";

import { createHash } from "node:crypto";

import { isLocalChatGptEnabled } from "@/lib/ai/chatgpt-local-auth";
import type { ChatGptOwner } from "@/lib/ai/chatgpt-local-store";
import { createDecisionsTokenBudget, type DecisionsTokenBudget } from "@/lib/ai/decisions-budget";
import { getPdfPageCount } from "@/lib/takeoff/chunking";
import { TakeoffError } from "@/lib/takeoff/errors";
import { drawingPageKind, drawingPurpose, isSupportingView } from "../drawing-view";
import { takeoffScopeFreeLevels } from "@/lib/takeoff/page-triage";
import type { TakeoffPreparationSnapshot } from "@/lib/takeoff/preparation";
import type { DownloadedTakeoffFile, TakeoffSourceDocumentRef } from "@/lib/takeoff/source-loader";
import { sha256Hex } from "@/lib/takeoff/sha256";
import { isClassified, isMarked, marksNetwork } from "@/lib/takeoff/vectors/classify";
import { createVectorDocumentReader, extractVectorPage, VectorExtractionError, type VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { GROUP_DECISIONS_PROMPT_VERSION, GROUP_DECISIONS_VERSION } from "@/lib/takeoff/vectors/group-decisions";
import {
  classifyVectorGroups,
  decisionsOfOutcome,
  GROUP_DECISIONS_CALL_ESTIMATE_TOKENS,
  isDecisionsRunStop,
  type GroupDecisionsDecide,
  type GroupDecisionsOutcome,
  type GroupDecisionsRender,
} from "@/lib/takeoff/vectors/group-decisions-server";
import {
  classifyVectorGroupsLocal, localGroupsCall, LocalGroupsStop, type LocalGroupsCall, type LocalGroupsSelection,
} from "@/lib/takeoff/vectors/group-local-model-server";
import { GROUP_LOCAL_MODEL_LIMITS, GROUP_LOCAL_MODEL_PROMPT_VERSION } from "@/lib/takeoff/vectors/group-local-model";
import {
  groupEvidenceRenderPlan, startGroupEvidenceRenders, type GroupEvidenceSession, type GroupRenderOmissions,
} from "@/lib/takeoff/vectors/group-evidence-render-server";
import {
  budgetVectorItems,
  locationFromFileName,
  vectorItemRecords,
  vectorPageRecord,
  type VectorItemRecord,
  type VectorPageDecisions,
  type VectorPageRecord,
} from "@/lib/takeoff/vectors/persistence";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import { isScannedPage, prepareVectorPage, type VectorPageReading } from "@/lib/takeoff/vectors/pipeline";
import { readQuestions, type QuestionSheet } from "@/lib/takeoff/vectors/question-sheet";
import { TAKEOFF_VECTOR_READ_LIMITS } from "@/lib/takeoff/vectors/read-contracts";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";
import { imageViewScales } from "./cad-page";
import { deniedByViews, calibrationDenominator, toLengthMetres, type PageCalibration } from "@/lib/takeoff/vectors/scale";
import { withoutOmittedViews } from "@/lib/takeoff/vectors/scale-regions";
import type { PlanCorrespondences } from "@/lib/takeoff/vectors/user-correspondence-plan-server";
import { pageAnchors, type PageAnchors } from "@/lib/takeoff/rules/registration";
import { isTakeoffRulesEnabled } from "@/lib/takeoff/rules/recompute-server";
import type { NetworkCode } from "@/lib/takeoff/trade-keys";

// The vector reading in the takeoff worker (TI-662), opt-in with
// Enabled by default for level C: each retained page of each
// original PDF (never the merged copy, which loses its layer names) is
// extracted in its killable process and read with keywords. The worker runs
// only local ChatGPT jobs and passes their hook (option B below): the Decisions
// classification that follows has no production caller since the server
// provider was removed. With a Decisions hook, the groups left without class are then
// classified (group-decisions-server.ts: rules, then Decisions, then the
// propagation of a colour, TI-704) and the page read again with its answers
// (a Decisions class under its accepted margin is a proposal: kept with its
// confidence in the page record and counted « à revoir », neither classified
// nor measured):
// - per document and run, at most 10 calls over its pages
//   (TAKEOFF_VECTOR_DECISIONS_LIMITS); the groups past them stay « à revoir »
//   (stop « call_limit »);
// - per job, one token ceiling (TAKEOFF_VECTOR_DECISIONS_MAX_TOKENS);
// - the first failed or unavailable result, an exception, the ceiling or a
//   server without canvas stops Decisions for the rest of the job, never
//   retried: the later pages keep their keyword reading, « à revoir », and say
//   why. A page's calls run in bounded parallel (GROUP_DECISIONS_CONCURRENCY):
//   none starts after the stop, those in flight end, their answers unused;
// - any error of this step keeps the page's keyword reading and stops
//   Decisions for the job: it never fails the page nor the job. A page after
//   the stop still takes the rules' classes (no call, no drawing). Only the job's
//   own check before each call (its lease, its tenant) stops the job, as
//   anywhere else.
// A local ChatGPT job (TI-704 option B, takeoffVectorLocalGroupsHook) asks its
// creator's plan instead (group-local-model-server.ts): every candidate, at
// most 40 requests per document (TAKEOFF_VECTOR_LOCAL_LIMITS), the rules as the
// fallback of what no answer reached; its quota, a refused access or the model
// not offered stops the plan for the job, the later pages keep the rules.
// A page's drawing (TI-704 latency, groupEvidenceRenderPlan) starts once its
// extraction child has ended on a server (never beside it: their memory adds
// up), with the extraction for a local job on its creator's machine (up to 3
// processes), so that the page is analysed for its images while it is
// extracted or read; the classification draws with it, each call leaving once
// its own images are drawn, or cancels it. None after the job's stop or
// without calls left; a raster page's is cancelled.
// The page record keeps each group's class, source and confidence, and the
// page's Decisions summary (calls, tokens, latency, stop). A page calibration comes from the preparation's conventions when
// it names that page of that document: its plan file, or for a direct upload
// `upload:` and the SHA-256 of the original bytes read (never the snapshot's
// word for it). A page that fails or is raster gives no item; the level C
// reading of the same job is unchanged beside it (pipeline step 5), the rules
// of TI-664 decide between both. Any error of a page fails that page only,
// logged: the vector reading never fails the level C job it joins. The job's
// items stay within what its review reads (budgetVectorItems): a page past
// those limits keeps its record without its items, logged.

export const TAKEOFF_VECTOR_MAX_PAGES = 60;
/** Decisions calls per document and run (TI-662 step 3, default caps that Thanh may change). */
export const TAKEOFF_VECTOR_DECISIONS_LIMITS = { batchCalls: 10 } as const;
/** The local plan's requests per document and run in a local job (TI-704 option B), the bench's too. */
export const TAKEOFF_VECTOR_LOCAL_LIMITS = GROUP_LOCAL_MODEL_LIMITS;
/**
 * Decisions tokens per job (TI-658: a named ceiling per run, no tenant flag). Starting value, to recalibrate on the
 * real pass: one document at its caps (10 calls of 20 groups, about 28 000 tokens each) with room for a second.
 */
export const TAKEOFF_VECTOR_DECISIONS_MAX_TOKENS = 400_000;

export function isTakeoffVectorReadingEnabled() {
  return readDefaultOnTakeoffFlag("MERGEONE_TAKEOFF_VECTORS", process.env.MERGEONE_TAKEOFF_VECTORS);
}

/**
 * The AI classification of a takeoff's vector groups, on the job's own ChatGPT plan or API key (never Decisions): on
 * with MERGEONE_TAKEOFF_VECTOR_GROUPS_AI=1, off otherwise. A recorded admission (`paidClassifier`) decides for its job.
 */
export function isTakeoffVectorGroupsAiEnabled() {
  return process.env.MERGEONE_TAKEOFF_VECTOR_GROUPS_AI === "1";
}

/**
 * The most paid calls the classification of one document's vector groups may make on `vectorPages` pages: none when it
 * does not run (the conditions of `takeoffVectorLocalGroupsHook`), else the local plan's caps per document and per page.
 * What the bounds of a reading against a list of items count (lot 4), at the admission and in the worker alike.
 */
export function takeoffVectorGroupCallsBound(vectorPages: number, paidClassifier = isTakeoffVectorGroupsAiEnabled()) {
  if (vectorPages <= 0 || !isTakeoffVectorReadingEnabled() || !paidClassifier || !isLocalChatGptEnabled()) return 0;
  return Math.min(GROUP_LOCAL_MODEL_LIMITS.requestsPerDocument, GROUP_LOCAL_MODEL_LIMITS.requestsPerPage * vectorPages);
}

/** The Decisions classification of a job's vector groups (readTakeoffVectorPages `decisions`). */
export type TakeoffVectorDecisionsHook = {
  owner: ChatGptOwner;
  /** Provenance of the calls (`takeoff-job:<id>`). */
  projectId: string;
  /** The job's own check before each call (lease renewal, active tenant): its failure stops the job. */
  beforeCall?: () => Promise<void>;
  maxTokens?: number;
  decide?: GroupDecisionsDecide;
  render?: GroupDecisionsRender;
  /**
   * TI-704 option B, a local ChatGPT job: the groups are read by the local plan of the job's creator instead of
   * Decisions (group-local-model-server.ts), with the profile the job started with (`selection`); `call` replaces the
   * plan in tests.
   */
  local?: { call?: () => Promise<LocalGroupsCall>; selection?: LocalGroupsSelection; useProfile?: boolean };
};

/**
 * The hook of a local ChatGPT job (TI-704 option B) when vector reading is enabled, MERGEONE_TAKEOFF_VECTOR_GROUPS_AI=1 and
 * the local plan is on (isLocalChatGptEnabled: development, or MERGEONE_CHATGPT_LOCAL=1 outside production, Vercel and
 * CI), for the job's creator, whose plan it uses with the job's profile (`selection`): no Decisions key, no server
 * spending; otherwise none.
 */
export function takeoffVectorLocalGroupsHook(input: {
  paidClassifier?: boolean;
  jobId: string; tenantId: string; userId: string | null;
  /** The job's local provider (resolveLocalTakeoffProvider): its pinned selection and the creator's membership check. */
  provider: { selection: LocalGroupsSelection; groupsSelection?: LocalGroupsSelection; assertOwnerActive: () => Promise<void>;
    useProfileForVectorGroups?: boolean; callApiVectorGroup?: StructuredCall };
  beforeCall?: () => Promise<void>;
}): TakeoffVectorDecisionsHook | undefined {
  if (!isTakeoffVectorReadingEnabled() || !(input.paidClassifier ?? isTakeoffVectorGroupsAiEnabled()) || !isLocalChatGptEnabled() || !input.userId) return undefined;
  // Before each plan request, as before each level C one: the creator is still a member (their plan receives the
  // images), then the job's own check (tenant, lease).
  const { provider } = input;
  const apiCall = provider.callApiVectorGroup;
  return { owner: { tenantId: input.tenantId, userId: input.userId }, projectId: `takeoff-job:${input.jobId}`,
    // The groups' questions are reserved in the job's ledger as such (its branch), with the profile of its readings.
    local: apiCall ? { call: async () => apiKeyGroupsCall(apiCall) }
      : { selection: provider.groupsSelection ?? provider.selection, useProfile: provider.useProfileForVectorGroups },
    beforeCall: async () => {
      await provider.assertOwnerActive();
      await input.beforeCall?.();
    } };
}

export type VectorPageOutcome = {
  document: TakeoffSourceDocumentRef;
  fileName: string;
  page: number;
  record: VectorPageRecord | null;
  items: VectorItemRecord[];
  error: string | null;
  /** Why the file does not let the page be read whole: told in the job result, as its lengths are then missing (issue #1675). */
  refusal?: string;
  /**
   * The pages of this file left unread once the job had read its vector pages: one entry per file, without a reading, for
   * the job result to say it. Its `page` is the first of them.
   */
  unreadPages?: number[];
  /** Incomplete drawing reported in the job result alongside the original vector record. */
  renderOmissions?: GroupRenderOmissions;
  /** Metre anchors for registration and quantity rules. */
  anchors?: PageAnchors | null;
  /** PDF-point evidence for an unscaled detail (TI-757). */
  paperAnchors?: PageAnchors;
  /** What the page asks its members (question-sheet.ts), on a plan file's drawing; absent elsewhere, or when it could not be sorted. */
  questions?: QuestionSheet;
  /** What a member alone settled of the page (memberWord): its lengths still wait for a person. */
  dismissed?: number;
  settled?: NetworkCode[];
  /** The networks the legend or a layer says nobody has to lay (classify.ts isMarked): their lines alone wait for a person. */
  marked?: NetworkCode[];
};

/**
 * What the reading leaves nothing undecided of by a member's word alone: the pens said to be no pipe, and the networks a
 * shared colour's unnamed strokes were hesitating between. From the groups as measured, whatever else the page is asked.
 */
function memberWord({ groups, networks }: VectorPageReading): Pick<VectorPageOutcome, "dismissed" | "settled"> {
  const dismissed = groups.filter((group) => group.source === "user" && group.class === "autre" && !marksNetwork(group)).length;
  return { ...(dismissed > 0 && { dismissed }), ...(networks?.settledNetworks && { settled: networks.settledNetworks }) };
}
/** The networks marked in the views the page is measured on: a detail left out holds nothing. */
function markedNetworks(measured: PageModel, { groups }: VectorPageReading): Pick<VectorPageOutcome, "marked"> {
  const marked = new Set(groups.filter((group, index) => isMarked(group) && measured.groups[index].visibleLength_pt > 0).flatMap((group) => group.legendReviewNetworks ?? []));
  return marked.size > 0 ? { marked: [...marked].sort() } : {};
}

/**
 * The preparation's identity of an original PDF: its plan file, or for a direct upload `upload:` and the SHA-256 of
 * the uploaded bytes, the identity the loader already held them to (assertPreparedUploadBytes).
 */
export function preparationDocumentId(document: TakeoffSourceDocumentRef, bytes: ArrayBuffer): string {
  return document.kind === "plan_file" ? document.plan_file_id : `upload:${createHash("sha256").update(Buffer.from(bytes)).digest("hex")}`;
}

/** conventions.calibration of a confirmed preparation, when complete and on this document's page. */
export function preparationCalibration(snapshot: TakeoffPreparationSnapshot | undefined, documentId: string | null, page: number): PageCalibration | null {
  const conventions = snapshot?.preparation.conventions;
  const calibration = conventions?.calibration;
  const plan = snapshot?.preparation.sources.find(entry=>entry.active && entry.confirmed && entry.document_id===documentId);
  if (plan && (plan.plan_scope === "reference" || isSupportingView(drawingPageKind(plan, page)))) return null;
  if ((conventions?.measurement_basis==="dimensioned" || conventions?.measurement_basis==="calibrated") &&
    plan?.sheet_scales && plan.sheet_scales.sha256===plan.content_hash &&
    !(conventions.measurement_basis==="calibrated" && calibration?.document_id===documentId && calibration.page===page)) {
    const reading=plan.sheet_scales.pages.find(entry=>entry.page===page);
    if(reading)return {page,denominator:reading.denominator,...(reading.basis==="confirmed"?{source:"Échelle confirmée en revue des feuilles"}
      :{source:"Rapport métrique du cartouche et format de la feuille",printed:true as const})};
  }
  if (!conventions || conventions.measurement_basis !== "calibrated" || !calibration) return null;
  if (documentId === null || calibration.document_id !== documentId || calibration.page !== page) return null;
  const { reference_length, reference_unit, measured_span, measured_span_unit, reference_line } = calibration;
  if (!reference_length || !reference_unit || !measured_span || !measured_span_unit) return null;
  const metres = toLengthMetres(reference_length, reference_unit);
  if (reference_line) {
    const source = snapshot.preparation.sources.find(entry => entry.document_id === documentId && entry.active && entry.confirmed);
    if (source?.content_hash !== reference_line.source_sha256) return null;
    const [from, to] = reference_line.points;
    return { page, from, to, distance_m: metres, source: "conventions.calibration de la préparation" };
  }
  const span_pt = measured_span_unit === "pdf_points" ? measured_span : measured_span / MM_PER_POINT;
  const denominator = (metres * 1000) / (span_pt * MM_PER_POINT);
  return Number.isFinite(denominator) && denominator > 0
    ? { page, denominator, span_pt, reference_m: metres, source: "conventions.calibration de la préparation" }
    : null;
}

/**
 * The ratio the confirmed preparation retained for a page (its sheet's scale, or its reference calibration), as the vector
 * reader measures that page with it (`preparationCalibration`); null when it retained none. A printed ratio alone requires checking the original PDF views.
 */
export async function preparationPageScale(snapshot: TakeoffPreparationSnapshot | undefined, documentId: string | null, page: number, original?: Uint8Array): Promise<number | null> {
  const calibration = preparationCalibration(snapshot, documentId, page);
  const denominator = calibration ? calibrationDenominator(calibration) : NaN;
  if (calibration && "printed" in calibration && calibration.printed &&
    (!original || deniedByViews(denominator, await imageViewScales(original, page)))) return null;
  return Number.isFinite(denominator) && denominator > 0 ? denominator : null;
}

/** A page's stop: one of classifyVectorGroups, or its document's caps reached (« call_limit »). */
type PageStop = { reason: NonNullable<VectorPageDecisions["stop"]>["reason"]; message: string };
/**
 * What the review says of a stop: the worker's own words (the provider's messages speak of the preparation), the
 * render messages of classifyVectorGroups kept.
 */
const STOP_MESSAGES: Partial<Record<PageStop["reason"], string>> = {
  budget_reached: "Le plafond de jetons Decisions de ce métré est atteint : les groupes restants sont à revoir.",
  call_failed: "Un appel Decisions a échoué, aucun appel n’a été lancé ensuite : les groupes restants sont à revoir.",
  decisions_unavailable: "Decisions est indisponible, aucun appel n’a été lancé ensuite : les groupes restants sont à revoir.",
  exception: "Le classement Decisions a échoué, aucun appel n’a été lancé ensuite : les groupes restants sont à revoir.",
  call_limit: "Le plafond d’appels Decisions de ce document est atteint : les groupes restants sont à revoir.",
  local_quota: "Le forfait ChatGPT a atteint sa limite : les groupes restants suivent les règles ou restent à revoir.",
  local_access: "Le forfait ChatGPT n’est plus accessible : les groupes restants suivent les règles ou restent à revoir.",
  local_model_unavailable: "Le forfait ChatGPT ne propose pas le modèle mesuré : les groupes suivent les règles ou restent à revoir.",
};
/** The same in a local job, where the plan, not Decisions, was asked, and the groups left follow the rules. */
const LOCAL_STOP_MESSAGES: Partial<Record<PageStop["reason"], string>> = {
  call_limit: `Le plafond de demandes ChatGPT est atteint (${TAKEOFF_VECTOR_LOCAL_LIMITS.requestsPerPage} par page, `
    + `${TAKEOFF_VECTOR_LOCAL_LIMITS.requestsPerDocument} par document) : les groupes restants suivent les règles ou restent à revoir.`,
  exception: "Le classement par le forfait ChatGPT a échoué, aucune demande n’a été lancée ensuite : les groupes restants suivent les règles ou restent à revoir.",
};
const stopOf = (reason: PageStop["reason"], message: string, local = false): PageStop =>
  ({ reason, message: (local ? LOCAL_STOP_MESSAGES[reason] : undefined) ?? STOP_MESSAGES[reason] ?? message });

/** The Decisions state of a job: one token budget, the stop that ends its calls, and each document's calls left. */
type DecisionsRun = {
  hook: TakeoffVectorDecisionsHook;
  /** How its pages are drawn: the processes, with or after the extraction. */
  drawing: { sessions: number; withExtraction: boolean };
  budget: DecisionsTokenBudget;
  stop: PageStop | null;
  /** Set when the job's own check before a call failed: rethrown, never taken for a Decisions failure. */
  jobError: { error: unknown } | null;
  calls: number;
  /** The local plan's tokens over the job (TI-704 option B: outside the Decisions budget). */
  localTokens: number;
  /** The local plan's request, read once for the job (TI-704 option B), or the stop that kept it from starting. */
  localCall: Promise<LocalGroupsCall | LocalGroupsStop> | null;
};

function pageDecisionsSummary(outcome: GroupDecisionsOutcome, stop: PageStop | null, promptVersion: string): VectorPageDecisions {
  // Every call sent, those still in flight at a stop included: their tokens are spent (TI-704).
  const calls = { batch: 0, dedicated: 0, failed: 0 };
  let tokens = 0;
  for (const call of outcome.calls) {
    calls.batch += 1;
    if (call.status === "failed" || call.status === "unavailable" || call.status === "exception") calls.failed += 1;
    tokens += call.usage?.total_tokens ?? 0;
  }
  // Classes Decisions gave (the rules' are counted in `ruled`).
  const answered = [...outcome.answers.values()].filter((answer) => answer.via !== "rule" && answer.status === "answered" && answer.class !== null).length;
  return {
    prompt_version: promptVersion, rules_version: GROUP_DECISIONS_VERSION, filtered: outcome.filtered, ruled: outcome.ruled,
    candidates: outcome.candidates, eligible: outcome.eligible, left_out: outcome.left_out,
    // The time the page spent in its calls, run in parallel: not the sum of their latencies.
    dedicated_left_out: 0, calls, answered, total_tokens: tokens, latency_ms: outcome.calls_ms ?? 0,
    stop: stop === null ? null : { reason: stop.reason, message: stop.message, from_earlier_page: false },
  };
}

/** A page not asked because the job's Decisions stopped before it. */
function stoppedSummary(stop: PageStop, promptVersion: string): VectorPageDecisions {
  return {
    prompt_version: promptVersion, rules_version: GROUP_DECISIONS_VERSION, candidates: null, eligible: null, left_out: null, dedicated_left_out: null,
    calls: { batch: 0, dedicated: 0, failed: 0 }, answered: 0, total_tokens: 0, latency_ms: 0,
    stop: { reason: stop.reason, message: stop.message, from_earlier_page: true },
  };
}

/**
 * The page's drawing (TI-704 latency): none after the job's stop or without calls left in its document. The hook's
 * `render` in tests; else the job's drawing plan.
 */
function startPageDrawing(run: DecisionsRun | null, bytes: Uint8Array, page: number, allowance: { batch: number }): GroupEvidenceSession | null {
  if (!run || run.stop || allowance.batch <= 0) return null;
  try {
    return run.hook.render ? run.hook.render(bytes, page) : startGroupEvidenceRenders(bytes, page, { sessions: run.drawing.sessions });
  } catch {
    // The classification starts its own, or says why it cannot draw.
    return null;
  }
}

/**
 * Classifies one page's groups within its document's calls left (`allowance`, decremented) and reads the page again
 * with the answers. Never throws but for the job's own check (run.jobError): any other error keeps the keyword
 * reading and stops Decisions for the job. `take` hands the page's drawing over to the classification, which ends it.
 */
async function decidePage(run: DecisionsRun, input: {
  bytes: Uint8Array;
  prepared: ReturnType<typeof prepareVectorPage>;
  allowance: { batch: number };
  fingerprint: () => string;
  take: () => GroupEvidenceSession | null;
  log: { jobId: string | null; tenantId: string | null; document: TakeoffSourceDocumentRef; page: number };
}): Promise<{ reading: VectorPageReading; decisions: VectorPageDecisions; render?: GroupRenderOmissions; answers?: ReturnType<typeof decisionsOfOutcome> }> {
  const { model, reading: initial } = input.prepared;
  const page = { bytes: input.bytes, extraction: model.extraction, model, reading: initial };
  const promptVersion = run.hook.local ? GROUP_LOCAL_MODEL_PROMPT_VERSION : GROUP_DECISIONS_PROMPT_VERSION;
  if (run.stop) {
    // The rules need no call nor canvas: a page after the job's stop still takes their classes (TI-704). A local job takes
    // its own fallback (the rules alone, as on the page of its stop), never a path that could reach Decisions.
    const stop = run.stop;
    try {
      const ruled = run.hook.local
        ? await classifyVectorGroupsLocal({ ...page, call: null })
        : await classifyVectorGroups({ ...page, owner: run.hook.owner,
          context: { tenantId: run.hook.owner.tenantId, projectId: run.hook.projectId, preparationFingerprint: input.fingerprint() },
          budget: run.budget, decide: run.hook.decide, render: run.hook.render, limits: { maxBatchCalls: 0 } });
      const answers = decisionsOfOutcome(ruled);
      const reading = answers.size > 0 ? input.prepared.withDecisions(answers) : initial;
      return { reading, answers, decisions: { ...pageDecisionsSummary(ruled, null, promptVersion), stop: { reason: stop.reason, message: stop.message, from_earlier_page: true } } };
    } catch {
      return { reading: initial, decisions: stoppedSummary(stop, promptVersion) };
    }
  }
  // Its calls and tokens stay on the page even when an error follows them.
  let outcome: GroupDecisionsOutcome | null = null;
  const beforeCall = run.hook.beforeCall && (async () => {
    try {
      await run.hook.beforeCall?.();
    } catch (error) {
      run.jobError = { error };
      throw error;
    }
  });
  try {
    if (run.hook.local) {
      const local = run.hook.local;
      if (!run.localCall) {
        // The plan is first read with the creator's credential (renewed when due) and model listing: the job's check
        // (the creator's membership, the tenant, the lease) comes before, as before each request.
        await beforeCall?.();
        run.localCall = (local.call ?? (() => localGroupsCall(run.hook.owner, local.selection, local.useProfile)))().catch((error: unknown) => (error instanceof LocalGroupsStop
          ? error : new LocalGroupsStop("local_access", "Le forfait ChatGPT n’a pas pu être lu.")));
      }
      const call = await run.localCall;
      outcome = await classifyVectorGroupsLocal({ ...page, call,
        render: run.hook.render, limits: { maxRequests: input.allowance.batch }, beforeCall, session: input.take() });
    } else outcome = await classifyVectorGroups({
      ...page, owner: run.hook.owner,
      context: { tenantId: run.hook.owner.tenantId, projectId: run.hook.projectId, preparationFingerprint: input.fingerprint() },
      budget: run.budget, decide: run.hook.decide, render: run.hook.render,
      limits: { maxBatchCalls: input.allowance.batch }, beforeCall, session: input.take(),
    });
    input.allowance.batch -= outcome.calls.length;
    run.calls += outcome.calls.length;
    if (run.hook.local) run.localTokens += outcome.calls.reduce((total, call) => total + (call.usage?.total_tokens ?? 0), 0);
    // The provider, the ceiling or a server without canvas end the job's calls; a page's render failure, that page's.
    const local = Boolean(run.hook.local);
    const stop = outcome.stop ? stopOf(outcome.stop.reason, outcome.stop.message, local) : outcome.left_out > 0 ? stopOf("call_limit", "", local) : null;
    if (outcome.stop && (isDecisionsRunStop(outcome.stop.reason) || outcome.stop.reason === "canvas_unavailable")) run.stop = stop;
    const answers = decisionsOfOutcome(outcome);
    const reading = answers.size > 0 ? input.prepared.withDecisions(answers) : initial;
    return { reading, answers, decisions: pageDecisionsSummary(outcome, stop, promptVersion), render: outcome.render };
  } catch (error) {
    if (run.jobError) throw run.jobError.error;
    // The job's own refusal of a plan request (its right to pay, a usage its ledger could not record) ends the job.
    if (error instanceof TakeoffError) {
      run.jobError = { error };
      throw error;
    }
    console.error("takeoff.vector.decisions_failed", { job_id: input.log.jobId, tenant_id: input.log.tenantId, document: input.log.document,
      page: input.log.page, message: (error instanceof Error ? error.message : String(error)).slice(0, 500) });
    run.stop = stopOf("exception", "", Boolean(run.hook.local));
    if (outcome) return { reading: initial, decisions: pageDecisionsSummary(outcome, run.stop, promptVersion), render: outcome.render };
    return { reading: initial, decisions: { ...stoppedSummary(run.stop, promptVersion), stop: { ...run.stop, from_earlier_page: false } } };
  }
}

/** Borrow a successfully read drawing while its page model is still available. */
export type ObserveDrawing = (bytes: Uint8Array, page: number, model: ReturnType<typeof prepareVectorPage>["model"]) => void;

export async function readTakeoffVectorPages(source: DownloadedTakeoffFile, options: {
  onPage?: () => Promise<void>;
  onDrawing?: ObserveDrawing;
  /** Identity of the job, for the log of a failed page. */
  context?: { jobId: string; tenantId: string };
  /** The classification of the groups without keyword class (takeoffVectorLocalGroupsHook); none: keywords only. */
  decisions?: TakeoffVectorDecisionsHook;
  /** The extraction of a page (tests); its killable child process by default. */
  extract?: (bytes: Uint8Array, page: number) => Promise<VectorPageExtraction>;
  /**
   * The pages this job may read, at most TAKEOFF_VECTOR_MAX_PAGES: a plan's unit of one analysis per plan reads its share
   * of the dossier's pages, allotted in the request's recorded order (its manifest's `vector_pages`).
   */
  maxPages?: number;
  /**
   * The pens members said of the plan files' pages (readPlanCorrespondences): a page of a plan file is read with its
   * plan page's, as source « user », over the keywords and the classification.
   */
  correspondences?: PlanCorrespondences;
} = {}): Promise<VectorPageOutcome[]> {
  const maxPages = Math.max(0, Math.min(options.maxPages ?? TAKEOFF_VECTOR_MAX_PAGES, TAKEOFF_VECTOR_MAX_PAGES));
  const run: DecisionsRun | null = options.decisions ? {
    hook: options.decisions, drawing: groupEvidenceRenderPlan(options.decisions.local ? "local" : "server"),
    stop: null, jobError: null, calls: 0, localTokens: 0, localCall: null,
    budget: createDecisionsTokenBudget(options.decisions.maxTokens ?? TAKEOFF_VECTOR_DECISIONS_MAX_TOKENS, GROUP_DECISIONS_CALL_ESTIMATE_TOKENS),
  } : null;
  const outcomes: VectorPageOutcome[] = [];
  let pagesLeft = maxPages;
  // Free printed levels the confirmed preparation declares (L00, GANTRY: TI-687), read in a file name as written.
  const freeLevels = takeoffScopeFreeLevels(source.preparationSnapshot?.preparation.scope ?? { levels: [] });
  for (const original of source.originalPdfSources ?? []) {
    const bytes = new Uint8Array(original.bytes);
    // Hashed once per file, and only when a preparation may name it.
    const documentId = source.preparationSnapshot ? preparationDocumentId(original.document, original.bytes) : null;
    const pages = original.pages.length ? original.pages : Array.from({ length: await getPdfPageCount(original.bytes) }, (_, index) => index + 1);
    const plan = source.preparationSnapshot?.preparation.sources.find(entry => entry.document_id === documentId);
    if (plan?.plan_scope === "reference") continue;
    const book = plan?.active && plan.confirmed ? scaleBook(plan) : undefined;
    const matchesPdf = book && book.sha256 === plan?.content_hash && book.sha256 === sha256Hex(bytes);
    const location = locationFromFileName(original.fileName, freeLevels);
    // This document's Decisions calls (or, in a local job, the plan's requests) left for the run, over its pages.
    const allowance = { batch: run?.hook.local ? TAKEOFF_VECTOR_LOCAL_LIMITS.requestsPerDocument : TAKEOFF_VECTOR_DECISIONS_LIMITS.batchCalls };
    let fingerprint: string | null = null;
    const unreadPages: number[] = [];
    const reader = createVectorDocumentReader(bytes);
    // On the server the drawing child needs the extractor's memory back before it starts.
    const extract = options.extract ?? (run && !run.drawing.withExtraction ? extractVectorPage : (_bytes: Uint8Array, page: number) => reader.read(page));
    try {
      for (const page of pages) {
        // The vector reader consumes the original, unmasked page. It cannot contribute
        // measurements or classifier inputs outside the confirmed contour.
        const preparation = source.preparationSnapshot?.preparation;
        if (preparation?.measurement_method?.kind === "automatic" && preparation.scope.plan_areas?.some(
          area => area.document_id === documentId && area.page === page)) continue;
        // A drawn connection or riser is evidence, not a horizontal length or a floor area.
        const sheet = book?.sheets.find(row => row.page === page);
        const kind = drawingPurpose(plan ?? { document_name: original.fileName }, page);
        // The layout can contain several projections of one run, even inside one frame.
        if (sheet && (!matchesPdf || sheet.reading === "combined")) continue;
        if (isSupportingView(kind) && !(kind === "mixte" && sheet)) continue;
        // Past the job's share, the pages it would have read are kept to be told, never those it leaves out anyway.
        if (pagesLeft <= 0) {
          unreadPages.push(page);
          continue;
        }
        pagesLeft -= 1;
        // The lease renewal is the job's own: its failure stops the job, as everywhere else.
        await options.onPage?.();
        // The page's drawing, until the classification takes it: ended here on any other way out.
        let drawing: GroupEvidenceSession | null = null;
        const take = () => {
          const taken = drawing;
          drawing = null;
          return taken;
        };
        try {
          if (run?.drawing.withExtraction) drawing = startPageDrawing(run, bytes, page, allowance);
          const extraction = await extract(bytes, page);
          // A scanned page asks nothing. A drawing started now has the PDF before the reading holds this event loop (the PDF
          // only leaves while it runs): the page is then analysed while it is read.
          if (isScannedPage(extraction)) take()?.cancel();
          else if (!run?.drawing.withExtraction) {
            drawing = startPageDrawing(run, bytes, page, allowance);
            await drawing?.ready;
          }
          const said = original.document.kind === "plan_file"
            ? options.correspondences?.get(original.document.plan_file_id)?.get(page) : undefined;
          const readOptions = { sheet, calibration: preparationCalibration(source.preparationSnapshot, documentId, page),
            ...(said?.size ? { correspondences: said, correspondenceSource: "user" as const } : {}) };
          const scanned = isScannedPage(extraction), prepared = prepareVectorPage(extraction, readOptions);
          let { reading } = prepared;
          let answers: Parameters<typeof prepared.withoutMember>[0];
          let decisions: VectorPageDecisions | undefined;
          let render: GroupRenderOmissions | undefined;
          if (run && !scanned) {
            ({ reading, decisions, render, answers } = await decidePage(run, {
              bytes, prepared, allowance, take,
              fingerprint: () => (fingerprint ??= sha256Hex(`${run.hook.local ? GROUP_LOCAL_MODEL_PROMPT_VERSION : GROUP_DECISIONS_PROMPT_VERSION}:${sha256Hex(bytes)}`)),
              log: { jobId: options.context?.jobId ?? null, tenantId: options.context?.tenantId ?? null, document: original.document, page },
            }));
          }
          // What the plan's members are asked of this sheet. Their questions are an aid: their failure never drops the reading.
          let questions: QuestionSheet | null = null;
          if (original.document.kind === "plan_file" && !scanned) {
            try { questions = readQuestions(prepared.withoutMember(answers), reading.groups, said); } catch (error) {
              console.error("takeoff.vector.questions_failed", { job_id: options.context?.jobId ?? null, tenant_id: options.context?.tenantId ?? null,
                document: original.document, page, message: (error instanceof Error ? error.message : String(error)).slice(0, 500) });
            }
          }
          if (!scanned && options.onDrawing) {
            // The optional locator will read this sheet again itself on a miss.
            // Its failure must never drop the paid answer or the vector reading.
            try { options.onDrawing(bytes, page, prepared.model); } catch { /* use the independent extraction */ }
          }
          // TI-664 (MERGEONE_TAKEOFF_RULES=1): the page's registration anchors, read with the classes of its final reading
          // (a model's proposal under its accepted confidence is no class: never a building line, TI-704).
          const { denominator, reason } = reading.scale;
          let anchors: PageAnchors | null = null;
          let paperAnchors: PageAnchors | undefined;
          if (isTakeoffRulesEnabled() && reading.mode !== "raster"
            && (denominator !== null || reason === "no_scale" || reason === "ambiguous_scale")) {
            const extracted = pageAnchors(extraction, denominator,
              new Map(reading.groups.map((group) => [group.id, isClassified(group) ? group.class : null])));
            if (denominator === null) paperAnchors = extracted;
            else anchors = extracted;
          }
          outcomes.push({ document: original.document, fileName: original.fileName, page, record: vectorPageRecord(reading, location, decisions),
            ...(render && (render.dropped_images || render.annotations_omitted) ? { renderOmissions: {
              dropped_images: render.dropped_images, ...(render.annotations_omitted && { annotations_omitted: true as const }),
            } } : {}),
            items: vectorItemRecords(reading, location), error: null, anchors, ...(paperAnchors ? { paperAnchors } : {}),
            ...(questions && { questions }), ...memberWord(reading), ...markedNetworks(withoutOmittedViews(prepared.model, sheet), reading) });
        } catch (error) {
          if (run?.jobError) throw run.jobError.error;
          const reason = error instanceof VectorExtractionError ? error.reason : "reading_failed";
          const message = error instanceof Error ? error.message : String(error);
          console.error("takeoff.vector.page_failed", { job_id: options.context?.jobId ?? null, tenant_id: options.context?.tenantId ?? null,
            document: original.document, page, reason, message: message.slice(0, 500) });
          outcomes.push({ document: original.document, fileName: original.fileName, page, record: null, items: [], error: `${reason}: ${message}`.slice(0, 500),
            ...(reason === "incomplete" ? { refusal: message } : {}) });
        } finally {
          take()?.cancel();
        }
      }
    } finally {
      await reader.close();
    }
    if (unreadPages.length) outcomes.push({ document: original.document, fileName: original.fileName, page: unreadPages[0], record: null,
      items: [], error: null, unreadPages });
  }
  if (run) {
    // A local job spends its creator's plan, never the Decisions budget: no ceiling to log.
    const spent = run.budget.snapshot();
    console.info("takeoff.vector.decisions", { job_id: options.context?.jobId ?? null, tenant_id: options.context?.tenantId ?? null,
      provider: run.hook.local ? "chatgpt_local" : "decisions", calls: run.calls, total_tokens: run.hook.local ? run.localTokens : spent.spent_tokens,
      max_tokens: run.hook.local ? null : spent.max_tokens, stop: run.stop?.reason ?? null });
  }
  const budgeted = budgetVectorItems(outcomes, TAKEOFF_VECTOR_READ_LIMITS);
  budgeted.forEach((outcome, index) => {
    if (outcome.items.length === outcomes[index].items.length) return;
    console.error("takeoff.vector.page_items_dropped", { job_id: options.context?.jobId ?? null, tenant_id: options.context?.tenantId ?? null,
      document: outcome.document, page: outcome.page, reason: outcome.error });
  });
  return budgeted;
}
