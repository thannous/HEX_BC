import "server-only";

import { z } from "zod";
import { printedSize } from "@/lib/takeoff/vectors/vocabulary";
import { pairedStrokeHints } from "./parallel-strokes";

import { callOpenAiDecisions, type OpenAiDecisionsResult } from "@/lib/ai/decisions";
import { createDecisionsTokenBudget } from "@/lib/ai/decisions-budget";
import { badRequest, conflict, unprocessableEntity } from "@/lib/http/api-response";
import {
  LAB_VECTOR_MAX_SEGMENTS, LAB_VECTOR_TASK_ID, type LabAnswer, type LabConfigId, type LabConfigResult, type LabElement, type LabRun,
  type LabVectorGroup, type LabVectorPage,
} from "@/lib/takeoff/lab/contracts";
import { assertCropPage, type LabDocument } from "@/lib/takeoff/lab/dataset";
import type { LabAccess } from "@/lib/takeoff/lab/runs";
import { elementIdOf } from "@/lib/takeoff/lab/storage";
import type { LabTask } from "@/lib/takeoff/lab/tasks";
import { sha256Hex } from "@/lib/takeoff/sha256";
import { classifyByKeywords, isVectorClass, type DecisionsAnswer, type GroupClass } from "@/lib/takeoff/vectors/classify";
import { extractVectorPage, VectorExtractionError, type VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import {
  classifyVectorGroups, GROUP_DECISIONS_CALL_ESTIMATE_TOKENS, type GroupDecisionsDecide, type GroupDecisionsRender,
  type GroupDecisionsStop,
} from "@/lib/takeoff/vectors/group-decisions-server";
import type { GroupStats, PageModel } from "@/lib/takeoff/vectors/page-model";
import { prepareVectorPage, type VectorPageReading } from "@/lib/takeoff/vectors/pipeline";

// The vectors page of the takeoff lab (TI-662 L3c) and its task « classe de
// calque », on a document page of the lab (dataset or fixture):
// - the page is extracted (extraction.ts, child process, 15 s) and read with
//   keywords (pipeline.ts readVectorPage); with a « classe de calque » run of
//   that document page, read again with the run's answers (readVectorPage's
//   `decisions`): a Decisions class is applied, classified and measured only
//   under classify.ts rules (network at its accepted margin), a rule's class
//   always, a « hors_liste » proposal shown with the group « à revoir »;
// - the task runs group-decisions-server.ts classifyVectorGroups once, within
//   what TAKEOFF_LAB_DECISIONS_MAX_TOKENS leaves (asked before each call), its
//   images drawn by the server; the first failed or unavailable call stops it,
//   never retried. A stop after answers (the rules', a provider's or the
//   ceiling's) is a partial configuration that keeps them, its message the
//   stop's; an answer's probabilities come from the call that gave it. Its run
//   keeps every call's normalized result (no image, no key) and one question
//   element per asked group, so the verdicts and stats of the lab read it like
//   any choice;
// - the geometry sent to the page is bounded: LAB_VECTOR_MAX_SEGMENTS segments
//   per page, longest groups first, a cut group says so.
// The lab never writes the dataset: « Copier la sélection » gives the JSON of
// truth/groups for a person to write.

type VectorExtract = (bytes: Uint8Array, page: number) => Promise<VectorPageExtraction>;

function round(value: number, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

const width = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });

/** Layer name, else colour, width and dash: how a person finds the group in the PDF. */
export function vectorGroupName(group: Pick<GroupStats, "layer" | "layerName" | "colors" | "width" | "dash">) {
  if (group.layer !== null) return group.layerName?.trim() || `Calque ${group.layer}`;
  return `${group.colors[0] ?? "?"} · ${width.format(group.width)} pt${group.dash ? " · tirets" : ""}`;
}

async function extractOrRefuse(bytes: Uint8Array, page: number, extract: VectorExtract) {
  try {
    return await extract(bytes, page);
  } catch (error) {
    if (error instanceof VectorExtractionError) {
      throw unprocessableEntity(`Lecture vectorielle de la page ${page} impossible : ${error.message}`, { reason: error.reason }, "TAKEOFF_LAB_VECTORS");
    }
    throw error;
  }
}

export function choiceLabel(task: LabTask, value: unknown) {
  return task.question?.choices.find((choice) => choice.value === value)?.label ?? String(value);
}

const StoredAnswerSchema = z.looseObject({
  group: z.string(),
  answer: z.looseObject({ class: z.string().nullable(), confidence: z.number().nullable(), status: z.string(), via: z.string().optional(),
    proposal: z.string().nullable().optional() }),
});

/**
 * The answers of a « classe de calque » run, by group id (what readVectorPage applies): Decisions' classes with their
 * margin, the rules' classes (TI-704, `via` « rule »), and the proposals of groups left « à revoir ».
 */
export function decisionsOfLabRun(run: LabRun): Map<string, DecisionsAnswer> {
  const decisions = new Map<string, DecisionsAnswer>();
  for (const config of run.configs) {
    if (config.provider !== "decisions") continue;
    for (const element of config.elements) {
      const parsed = StoredAnswerSchema.safeParse(element.json);
      if (!parsed.success || parsed.data.answer.status !== "answered") continue;
      const { class: value, confidence, via, proposal } = parsed.data.answer;
      if (value === null) {
        if (proposal) decisions.set(parsed.data.group, { class: null, confidence: null, source: "decisions", proposal });
      } else if (isVectorClass(value) && via === "rule") decisions.set(parsed.data.group, { class: value, confidence: null, source: "rule" });
      else if (isVectorClass(value) && confidence !== null) decisions.set(parsed.data.group, { class: value, confidence, source: "decisions" });
    }
  }
  return decisions;
}

function groupStats(model: PageModel, reading: VectorPageReading, index: number) {
  const group = model.groups[index];
  const denominator = reading.scale.denominator;
  return {
    layer: group.layerName, colors: group.colors.slice(0, 8), width: group.width, dash: group.dash, grey: group.grey, near_white: group.nearWhite,
    hidden: group.hidden, paths: group.paths, segments: group.segments, closed: group.closed, length_pt: round(group.visibleLength_pt, 1),
    length_m: denominator === null ? null : round(pointsToMetres(group.visibleLength_pt, denominator), 2),
    share: model.visibleLength_pt > 0 ? round(group.visibleLength_pt / model.visibleLength_pt, 4) : null,
  };
}

function keywordGuess(entry: GroupClass | undefined): LabVectorGroup["keyword"] {
  if (!entry || entry.class === null) return { class: null, source: null };
  return { class: entry.class, source: entry.source === "legend" ? "legend" : "keyword" };
}

export type VectorGroupsConfig = Pick<LabConfigResult, "status" | "message" | "latency_ms" | "usage" | "raw" | "answers" | "elements">
  & { stop: GroupDecisionsStop | null };

/** The one Decisions configuration of a « classe de calque » essai; never throws for a provider, budget or render failure. */
export async function runVectorGroupsConfig(input: {
  access: LabAccess;
  runId: string;
  configId: LabConfigId;
  task: LabTask;
  document: LabDocument;
  page: number;
  promptVersion: string;
  /** Tokens TAKEOFF_LAB_DECISIONS_MAX_TOKENS still allows (pre-flight: at least 1). */
  remainingTokens: number;
  extract?: VectorExtract;
  /** Tests only: a Decisions fake and a fake drawing (production: callOpenAiDecisions, group-evidence-render-server.ts). */
  decide?: GroupDecisionsDecide;
  render?: GroupDecisionsRender;
}): Promise<VectorGroupsConfig> {
  const { task, document, page } = input;
  const bytes = new Uint8Array(document.bytes);
  const extraction = await extractOrRefuse(bytes, page, input.extract ?? ((source, number) => extractVectorPage(source, number)));
  const { reading, model } = prepareVectorPage(extraction);
  const keywords = classifyByKeywords(model, reading.legend);
  /** Each call's result in the order the calls started (they may end in any order: TI-704); null for one that threw. */
  const results: Array<OpenAiDecisionsResult | null> = [];
  const budget = createDecisionsTokenBudget(Math.max(1, input.remainingTokens), GROUP_DECISIONS_CALL_ESTIMATE_TOKENS);
  const outcome = await classifyVectorGroups({
    bytes, extraction, reading, model, owner: input.access.owner, budget, render: input.render,
    context: { tenantId: input.access.owner.tenantId, projectId: "takeoff-lab",
      preparationFingerprint: sha256Hex(`${document.sha256}\u0000${task.id}\u0000${input.promptVersion}`) },
    decide: async (request) => {
      const slot = results.push(null) - 1;
      const result = await (input.decide ?? callOpenAiDecisions)(request);
      results[slot] = result;
      return result;
    },
  });
  const indexOf = new Map(model.groups.map((group, index) => [group.id, index]));
  const asked = [...outcome.answers].sort(([, left], [, right]) => (left.alias < right.alias ? -1 : left.alias > right.alias ? 1 : 0));
  const answers: LabAnswer[] = [];
  const elements: LabElement[] = [];
  for (const [groupId, entry] of asked) {
    const index = indexOf.get(groupId) as number;
    const name = vectorGroupName(model.groups[index]);
    // The probabilities of the call the answer comes from (group-decisions-server.ts), never a failed call's nor one sent
    // after the stop; a rule's class has none of its own.
    const probabilities = entry.status === "answered" && entry.probabilities ? entry.probabilities.map((option) => ({
      value: String(option.value), label: choiceLabel(task, option.value), probability: option.probability,
    })).sort((left, right) => right.probability - left.probability) : null;
    const answer: LabAnswer = {
      name: entry.alias, label: name, status: entry.status, value: entry.class, value_label: entry.class === null ? null : choiceLabel(task, entry.class),
      confidence: entry.confidence, probabilities,
    };
    answers.push(answer);
    const detail = answer.value_label !== null ? `${answer.value_label}${entry.via === "rule" ? " (règles)" : ""}`
      : entry.status === "answered" ? entry.proposal ?? "À revoir"
      : `Réponse ${entry.status === "refused" ? "refusée" : entry.status === "missing" ? "manquante" : "invalide"}`;
    elements.push({
      id: elementIdOf(input.runId, input.configId, "question", groupId), kind: "question", key: groupId, label: name,
      detail, source_page: page, evidence: null, schema_error: false, answer,
      json: { group: groupId, alias: entry.alias, page, answer: { class: entry.class, confidence: entry.confidence, status: entry.status, via: entry.via,
        ...(entry.rule ? { rule: entry.rule } : {}), ...(entry.proposal ? { proposal: entry.proposal } : {}) },
        stats: groupStats(model, reading, index), keyword: keywordGuess(keywords[index]) },
    });
  }
  const withUsage = outcome.calls.filter((call) => call.usage !== null);
  const usage = withUsage.length === 0 ? null : withUsage.reduce((total, call) => ({
    input: total.input + (call.usage?.input_tokens ?? 0), output: total.output + (call.usage?.output_tokens ?? 0), reasoning: 0,
    total: total.total + (call.usage?.total_tokens ?? 0),
  }), { input: 0, output: 0, reasoning: 0, total: 0 });
  // The time the calls took together (TI-704: they run in parallel), as the other configurations' elapsed time.
  const latency = outcome.calls_ms;
  const stop = outcome.stop;
  const incomplete = answers.some((answer) => answer.status !== "answered");
  // A stop after answers (the rules', a provider's or the ceiling's) keeps them: they are applied and judged.
  const status: LabConfigResult["status"] = stop ? (answers.length > 0 ? "partial" : "failed") : incomplete ? "partial" : "ok";
  const message = stop?.message
    ?? (outcome.candidates === 0 ? (reading.mode === "raster" ? "Page raster : aucun groupe vectoriel à classer." : "Aucun groupe à classer : les mots-clés ont classé toute la page.")
      : incomplete ? "Classement partiel : les groupes sans réponse restent à revoir." : null);
  return {
    status, message, latency_ms: latency, usage, answers, elements: status === "failed" ? [] : elements, stop,
    raw: JSON.stringify({
      page, mode: reading.mode, candidates: outcome.candidates, eligible: outcome.eligible, left_out: outcome.left_out, stop, render: outcome.render,
      calls: outcome.calls, results: results.filter((result) => result !== null),
    }, null, 2),
  };
}

/** Bounded geometry of the groups: their segments, longest groups first, LAB_VECTOR_MAX_SEGMENTS for the page. */
function boundedGeometry(model: PageModel, cap: number) {
  // Reserve the available drawing space before rounding a single coordinate.
  const limits = new Uint32Array(model.groups.length);
  const order = model.groups.map((group, index) => ({ index, length: group.visibleLength_pt })).sort((left, right) => right.length - left.length);
  let left = cap;
  const shown = model.groups.map(() => ({ geometry: [] as number[], capped: false }));
  for (const { index } of order) {
    const group = model.groups[index];
    const count = group.hidden ? 0 : group.segments;
    const take = Math.min(count, left);
    shown[index].capped = take < count;
    limits[index] = take * 4;
    left -= take;
  }
  const drawn = cap - left;
  for (let index = 0, emitted = 0; index < model.segments.length && emitted < drawn; index += 1) {
    const group = model.segmentGroup[index];
    const { geometry } = shown[group];
    if (geometry.length >= limits[group]) continue;
    const segment = model.segments[index];
    geometry.push(round(segment.x0, 1), round(segment.y0, 1), round(segment.x1, 1), round(segment.y1, 1));
    emitted += 1;
  }
  return { shown, total: model.segments.length, drawn };
}

/** The keyword reading of a document page, or, with a « classe de calque » run of that page, the reading with its answers. */
export async function readLabVectorPage(input: { document: LabDocument; page: number; run: LabRun | null; extract?: VectorExtract }): Promise<LabVectorPage> {
  const { document, page, run } = input;
  assertCropPage(document, page);
  if (run) {
    if (run.task.id !== LAB_VECTOR_TASK_ID) throw badRequest("Cet essai n’est pas une « classe de calque ».");
    if (run.document.id !== document.summary.id || (run.crop?.page ?? 1) !== page) throw badRequest("Cet essai porte sur une autre page ou un autre document.");
    if (run.document.sha256 !== document.sha256) {
      throw conflict("Ce document a changé depuis l’essai (SHA-256 différent) : ses réponses ne s’appliquent plus.", undefined, "TAKEOFF_LAB_DOCUMENT_CHANGED");
    }
  }
  const extraction = await extractOrRefuse(new Uint8Array(document.bytes), page, input.extract ?? ((source, number) => extractVectorPage(source, number)));
  const prepared = prepareVectorPage(extraction);
  const { model, reading: keywordReading } = prepared;
  const decisions = run ? decisionsOfLabRun(run) : new Map<string, DecisionsAnswer>();
  const reading = decisions.size > 0 ? prepared.withDecisions(decisions) : keywordReading;
  const keywords = classifyByKeywords(model, keywordReading.legend);
  const geometry = boundedGeometry(model, LAB_VECTOR_MAX_SEGMENTS);
  // Sub-network labels may contain project text. Keep distinct totals using local numbers only.
  const subNetworks = new Map<string, number>();
  function localNumber(label?: string) {
    if (!label) return undefined;
    if (!subNetworks.has(label)) subNetworks.set(label, subNetworks.size + 1);
    return subNetworks.get(label);
  }
  const denominator = reading.scale.denominator;
  const groups: LabVectorGroup[] = model.groups.map((group, index) => {
    const entry = reading.groups[index];
    return {
      id: group.id, name: vectorGroupName(group), layer: group.layer, colors: group.colors.slice(0, 8), width: group.width, dash: group.dash,
      visible: !group.hidden, near_white: group.nearWhite, grey: group.grey,
      class: entry.class, source: entry.source, confidence: entry.confidence, candidates: entry.candidates, proposal: entry.proposal ?? null,
      keyword: keywordGuess(keywords[index]),
      length_pt: round(group.visibleLength_pt, 1),
      length_m: denominator === null ? null : round(pointsToMetres(group.visibleLength_pt, denominator), 2),
      segments: group.segments, geometry: geometry.shown[index].geometry, geometry_capped: geometry.shown[index].capped,
    };
  });
  return {
    document: { id: document.summary.id, sha256: document.sha256, pages: document.summary.pages },
    page, mode: reading.mode, size_pt: reading.size_pt,
    side_hints: reading.scale.status === "zoned" || reading.scale.reason === "dimension_mismatch" || reading.scale.reason === "ambiguous_scale"
      ? [] : pairedStrokeHints(model, [...reading.legend.boxes, ...(reading.networks?.excluded.diagram_frames ?? [])]),
    scale: { status: reading.scale.status, reason: reading.scale.reason, denominator, cartouche: reading.scale.cartouche?.text ?? null,
      cotes: reading.scale.cotes.length, consistent_cotes: reading.scale.cotes.filter((cote) => cote.consistent).length },
    detection: reading.detection,
    groups,
    segments: { total: geometry.total, shown: geometry.drawn, cap: LAB_VECTOR_MAX_SEGMENTS, capped: geometry.drawn < geometry.total },
    networks: (reading.networks?.totals ?? []).filter(total => !total.reviewExtent).map((total) => ({ network: total.network, sub_network: localNumber(total.subNetwork),
      material: total.material, dn: total.dn, printed_size: total.dn == null ? null : printedSize(total.dn, total.notation), runs: total.runs,
      length_pt: total.length_pt, length_m: total.length_m === null ? null : round(total.length_m, 2) })),
    surfaces: reading.surfaces.map((surface) => ({ room: surface.room, printed_m2: surface.printed_m2, polygon_m2: surface.polygon_m2, deviation: surface.deviation })),
    run: run ? { id: run.id, campaign: run.campaign, created_at: run.created_at, answers: decisions.size,
      applied: reading.groups.filter((entry) => entry.source === "decisions" || entry.source === "rule").length } : null,
    timings: { extraction_ms: extraction.timings.total_ms, reading_ms: reading.timings.reading_ms },
  };
}
