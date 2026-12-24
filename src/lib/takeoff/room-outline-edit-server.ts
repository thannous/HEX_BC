import "server-only";

import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { mapSupabaseError } from "@/lib/http/api-response";
import { columnsOf } from "@/lib/supabase/select-columns";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import type { AuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import {
  ROOM_OUTLINE_LIMITS,
  roomOutlinePolygonSchema,
  type RoomOutlineCommand,
  type RoomOutlinePoint,
} from "@/lib/takeoff/room-outline-contracts";
import type { EditableRoomOutlineSheet } from "@/lib/takeoff/room-outline-server";
import { readRuleInputs, writableRuleInputs } from "@/lib/takeoff/rules/contracts";
import { ruleInputsFromVector } from "@/lib/takeoff/rules/inputs";
import { polygonPoints } from "@/lib/takeoff/rules/rooms";
import { recomputeTakeoffRulesQuietly } from "@/lib/takeoff/rules/recompute-server";
import { sha256Hex } from "@/lib/takeoff/sha256";
import { StoredVectorItemGeometrySchema, type VectorItemGeometry } from "@/lib/takeoff/vectors/persistence";
import { checkAttestedTakeoffPlan } from "@/lib/takeoff/vectors/read-server";
import {
  buildRoomOutlineGeometry,
  measureRoomOutlineArea,
  measureRoomOutlineOverlaps,
  ROOM_OUTLINE_GROUP_ID,
  ROOM_OUTLINE_MAX_PAGE_SHARE,
  ROOM_OUTLINE_MIN_AREA_M2,
  roomOutlineInsidePage,
  roomOutlineScaleUsable,
} from "@/lib/takeoff/vectors/room-outlines";
import { isSimpleSurfaceOutline } from "@/lib/takeoff/vectors/surface-deductions";
import { isRecord } from "@/lib/value-guards";
import type { Json } from "@/types/database";

/** `metadata.source` that write_takeoff_room_outline stamps on every saved room. */
const ROOM_OUTLINE_PROPOSAL_SOURCE = "room_outline_proposal";
const DEFAULT_REMOVAL_REASON = "Pièce retirée du relevé";
/** `takeoff_items.quantity` is numeric(12,3): two areas within half a thousandth are the same stored figure. */
const AREA_TOLERANCE_M2 = 0.0005;
const ROOM_CHANGED_SINCE_READ = "La pièce a changé depuis sa lecture. Rechargez le plan.";
const ROOM_CHANGED_SINCE_REQUEST = "La pièce a changé depuis cette demande. Rechargez le plan.";
const ROOM_ALREADY_REMOVED = "Cette pièce a déjà été retirée du relevé.";
// The previous implementation saved intent, content and geometry in separate requests.
const ROOM_CONTENT_FIELDS = ["designation", "quantity", "evidence"] as const;
const PENDING_MEASURE_KEY = "room_outline_edit_pending";

type UpdateCommand = Extract<RoomOutlineCommand, { action: "update" }>;
type RemoveCommand = Extract<RoomOutlineCommand, { action: "remove" }>;
type RoomOutlineGeometry = VectorItemGeometry & { polygon_m: number[]; area_m2: number };
/** What a saved room's line states: recorded before an edit (base) and as the edit wants it (target). */
type RoomContent = { designation: string; quantity: number; evidence: string | null };

export function roomOutlineErrors(jobId: string) {
  return {
    conflict: (message: string) =>
      new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT, jobId, message, retryable: false }),
    invalid: (message: string) =>
      new TakeoffError({ status: 422, code: TakeoffErrorCode.VALIDATION_ERROR, jobId, message, retryable: false }),
    forbidden: () =>
      new TakeoffError({ status: 403, code: TakeoffErrorCode.FORBIDDEN, jobId, message: "Accès refusé.", retryable: false }),
  };
}
type RoomOutlineErrors = ReturnType<typeof roomOutlineErrors>;

const itemStateSchema = z.object({
  id: z.uuid(),
  designation: z.string(),
  quantity: z.number(),
  unit: z.string(),
  evidence: z.string().nullable(),
  metadata: z.record(z.string(), z.custom<Json>()),
  source_page: z.number().nullable(),
  updated_at: z.string(),
  is_excluded: z.boolean(),
  exclusion_reason: z.string().nullable(),
  is_verified: z.boolean(),
  verified_at: z.string().nullable(),
  verified_by: z.string().nullable(),
  verification_justification: z.custom<Json>(),
  quantity_entered_at: z.string().nullable(),
  quantity_entered_by: z.string().nullable(),
  quantity_entry_category: z.string().nullable(),
  quantity_entry_note: z.string().nullable(),
  quantity_reductions: z.array(z.unknown()),
  rules_stale: z.boolean(),
});
type ItemState = z.infer<typeof itemStateSchema>;
const ROOM_OUTLINE_ITEM_SELECT = columnsOf<"takeoff_items">(itemStateSchema.keyof().options, ",");
const savedEditSchema = z.object({
  item: itemStateSchema,
  geometry: StoredVectorItemGeometrySchema,
  replayed: z.boolean(),
  changed: z.boolean(),
});


export function roomOutlineCommandDigest(command: RoomOutlineCommand) {
  return sha256Hex(JSON.stringify(command));
}

/** The evidence line a saved room carries; an edit rebuilds it exactly as the save wrote it. */
export function roomOutlineEvidence(finishTag: string | null, note: string | null) {
  return ["Contour de pièce validé sur le plan", finishTag ? `Repère ${finishTag}` : null, note]
    .filter(Boolean)
    .join(" · ")
    .slice(0, ROOM_OUTLINE_LIMITS.note);
}

export function roomOutlineRuleInputs(designation: string, areaM2: number) {
  return writableRuleInputs(ruleInputsFromVector({
    kind: "surface",
    network: null,
    material: null,
    dn: null,
    quantity: areaM2,
    room: designation.trim(),
    printed_m2: null,
  }));
}

/** The checks an outline passes before it may become (or replace) a saved room: on the sheet, simple, in bounds. */
export function measureSavableRoomOutline(
  outline: RoomOutlinePoint[],
  boundsM: readonly [number, number],
  errors: RoomOutlineErrors,
) {
  if (!roomOutlineInsidePage(outline, boundsM) || !isSimpleSurfaceOutline(outline)) {
    throw errors.invalid("Le contour doit rester sur la feuille et ses côtés ne doivent pas se croiser.");
  }
  const areaM2 = measureRoomOutlineArea(outline);
  if (areaM2 < ROOM_OUTLINE_MIN_AREA_M2 || areaM2 > boundsM[0] * boundsM[1] * ROOM_OUTLINE_MAX_PAGE_SHARE) {
    throw errors.invalid("La surface du contour est hors limites pour une pièce de cette feuille.");
  }
  return areaM2;
}

/**
 * A measured area is only written from the attested copy the sheet was read from, under the current dossier: returns
 * the stamp and the source hash to record with it.
 */
export async function assertAttestedRoomOutlineSheet(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  loaded: EditableRoomOutlineSheet,
  errors: RoomOutlineErrors,
) {
  const attested = await checkAttestedTakeoffPlan(context.supabase, context.tenantId, jobId, loaded.page.plan_file_id!);
  const sourceHash = loaded.source.content_hash;
  if (!attested.ok || !sourceHash || attested.contentHash !== sourceHash || !loaded.stamp) {
    throw errors.conflict("La copie attestée du plan a changé. Rechargez la lecture du métré.");
  }
  return { stamp: loaded.stamp, sourceHash };
}

function storedText(value: unknown) {
  return typeof value === "string" && value.trim() ? value : null;
}

function samePolygon(outline: readonly RoomOutlinePoint[], polygonM: readonly number[]) {
  const flat = outline.flat();
  return flat.length === polygonM.length && flat.every((value, index) => value === polygonM[index]);
}

function sameArea(left: number, right: number) {
  return Math.abs(left - right) <= AREA_TOLERANCE_M2;
}

function sameContentField(field: (typeof ROOM_CONTENT_FIELDS)[number], left: RoomContent, right: RoomContent) {
  return field === "quantity" ? sameArea(left.quantity, right.quantity) : left[field] === right[field];
}

function roomOutlineGeometry(loaded: EditableRoomOutlineSheet, outline: RoomOutlinePoint[], areaM2: number): RoomOutlineGeometry {
  return { ...buildRoomOutlineGeometry(outline, areaM2, loaded.pageReading), polygon_m: outline.flat(), area_m2: areaM2 };
}

/** A content record an earlier edit left in the metadata, or null when it is missing or was altered. */
function recordedContent(value: Json | undefined): RoomContent | null {
  if (!isRecord(value)) return null;
  const { designation, quantity, evidence } = value;
  if (typeof designation !== "string" || typeof quantity !== "number" || !Number.isFinite(quantity)) return null;
  if (evidence !== null && typeof evidence !== "string") return null;
  return { designation, quantity, evidence };
}

type RoomMetadata = { [key: string]: Json };

/** The measure an outline edit left pending, or null when there is none (or it was altered). */
function pendingMeasure(metadata: RoomMetadata) {
  const pending = metadata[PENDING_MEASURE_KEY];
  if (!isRecord(pending)) return null;
  const value = (key: string) => (pending[key] ?? null) as Json;
  return {
    next: { rule_inputs: value("rule_inputs"), source_hash: value("source_hash"), dossier_stamp: value("dossier_stamp") },
    previous: {
      rule_inputs: value("previous_rule_inputs"),
      source_hash: value("previous_source_hash"),
      dossier_stamp: value("previous_dossier_stamp"),
    },
  };
}

/** Writes one measure (inputs, hash, stamp) into the metadata; a null value removes its key. */
function withMeasure(metadata: RoomMetadata, measure: Record<"rule_inputs" | "source_hash" | "dossier_stamp", Json>) {
  const settled: RoomMetadata = { ...metadata };
  delete settled[PENDING_MEASURE_KEY];
  for (const [key, value] of Object.entries(measure)) {
    if (value === null) delete settled[key];
    else settled[key] = value;
  }
  return settled;
}

/**
 * The metadata every edit starts from, with a pending measure settled: promoted when the stored geometry draws the
 * outline the edit recorded (the new measure is in place), restored to the previous one otherwise (the content save
 * never landed, so the measure never changed). `due` says whether a settlement was made, for the callers that write it.
 */
function settledMetadata(metadata: RoomMetadata, geometry: RoomOutlineGeometry) {
  const pending = pendingMeasure(metadata);
  if (!pending) return metadata;
  const outline = recordedOutline(metadata.room_outline_edit_polygon_m);
  return withMeasure(metadata, outline && samePolygon(outline, geometry.polygon_m) ? pending.next : pending.previous);
}

/** The target outline an earlier edit recorded (flat, in metres), or null when it is missing or not a valid polygon. */
function recordedOutline(value: Json | undefined): RoomOutlinePoint[] | null {
  if (!Array.isArray(value) || value.length % 2 !== 0) return null;
  const points: unknown[] = [];
  for (let index = 0; index + 1 < value.length; index += 2) points.push([value[index], value[index + 1]]);
  const parsed = roomOutlinePolygonSchema.safeParse(points);
  return parsed.success ? parsed.data : null;
}


function isSavedRoomGeometry(geometry: VectorItemGeometry): geometry is RoomOutlineGeometry {
  return geometry.kind === "surface" && geometry.groups.includes(ROOM_OUTLINE_GROUP_ID)
    && Boolean(geometry.polygon_m && geometry.area_m2);
}

async function readRoomItem(context: AuthenticatedTakeoffContext, jobId: string, itemId: string) {
  return context.supabase.from("takeoff_items").select(ROOM_OUTLINE_ITEM_SELECT)
    .eq("tenant_id", context.tenantId).eq("job_id", jobId).eq("id", itemId).maybeSingle();
}

async function readRoomTarget(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  loaded: EditableRoomOutlineSheet,
  rawItemId: string,
  errors: RoomOutlineErrors,
) {
  const itemId = rawItemId.toLowerCase();
  const geometryRow = loaded.surfaceRows.find((row) => row.takeoff_item_id.toLowerCase() === itemId);
  const { data, error } = await readRoomItem(context, jobId, itemId);
  if (error) throw mapSupabaseError(error, "Impossible de relire la pièce.");
  if (!data || !geometryRow) {
    throw new TakeoffError({
      status: 404, code: TakeoffErrorCode.NOT_FOUND, jobId, message: "Cette pièce est introuvable sur cette feuille.", retryable: false,
    });
  }
  const item = itemStateSchema.safeParse(data);
  const stored = StoredVectorItemGeometrySchema.safeParse(geometryRow.geometry);
  if (!item.success || item.data.metadata.source !== ROOM_OUTLINE_PROPOSAL_SOURCE
    || !stored.success || !isSavedRoomGeometry(stored.data)) {
    throw errors.conflict("Cette surface n’a pas été enregistrée comme contour de pièce.");
  }
  return { item: item.data, geometry: stored.data, geometryRow };
}
type RoomTarget = Awaited<ReturnType<typeof readRoomTarget>>;

function roomContent(item: ItemState): RoomContent {
  return { designation: item.designation, quantity: item.quantity, evidence: item.evidence };
}

function matchesContent(left: RoomContent, right: RoomContent | null) {
  return right !== null && ROOM_CONTENT_FIELDS.every((field) => sameContentField(field, left, right));
}

/** Recover a pre-transaction edit only from the line's matching base or target. */
function resolvePreviousEdit(target: RoomTarget, replayed: boolean, errors: RoomOutlineErrors) {
  const current = roomContent(target.item);
  const metadata = target.item.metadata;
  const base = recordedContent(metadata.room_outline_edit_base);
  const wanted = recordedContent(metadata.room_outline_edit_target);
  const atTarget = matchesContent(current, wanted);
  if (replayed && (!wanted || (!atTarget && !matchesContent(current, base)))) {
    throw errors.conflict(ROOM_CHANGED_SINCE_REQUEST);
  }

  const pending = pendingMeasure(metadata);
  const outline = pending && recordedOutline(metadata.room_outline_edit_polygon_m);
  const repairOutline = outline && (replayed || sameArea(current.quantity, measureRoomOutlineArea(outline)))
    && !samePolygon(outline, target.geometry.polygon_m) ? outline : null;
  if (pending && !repairOutline && !sameArea(current.quantity, target.geometry.area_m2)) {
    throw errors.conflict(ROOM_CHANGED_SINCE_REQUEST);
  }
  const content = replayed && wanted ? wanted : current;
  const renameWasInterrupted = metadata.room_outline_edit_atomic !== metadata.room_outline_edit_intent
    && base?.designation === current.designation && wanted !== null && wanted.designation !== current.designation;
  return { content, repairOutline, pending, renameWasInterrupted };
}

function quantityIsEditable(target: RoomTarget, repairOutline: RoomOutlinePoint[] | null) {
  const { item, geometry, geometryRow } = target;
  const overlay = geometryRow.surface_deductions;
  return item.unit === "m2"
    && (sameArea(item.quantity, geometry.area_m2)
      || (repairOutline !== null && sameArea(item.quantity, measureRoomOutlineArea(repairOutline))))
    && item.metadata.surface_deductions == null
    && !(isRecord(overlay) && Array.isArray(overlay.zones) && overlay.zones.length > 0)
    && item.quantity_entry_category === null && item.quantity_reductions.length === 0;
}

function editSnapshot(item: ItemState) {
  const snapshot: Partial<ItemState> = { ...item };
  delete snapshot.updated_at;
  delete snapshot.rules_stale;
  return snapshot;
}

async function refreshedEditToken(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  loaded: EditableRoomOutlineSheet,
  result: z.infer<typeof savedEditSchema>,
  action: UpdateCommand["action"] | RemoveCommand["action"],
) {
  const { item } = result;
  if (!result.changed && !(result.replayed && item.rules_stale)) return item.updated_at;

  await recomputeTakeoffRulesQuietly({
    tenantId: context.tenantId,
    ...(loaded.job.estimate_version_id
      ? { estimateVersionId: loaded.job.estimate_version_id }
      : { projectId: loaded.job.project_id, jobId }),
    context: action === "remove" ? "room_outline_removed" : "room_outline_updated",
  });

  // Rule results may move the token. Never return another editor's token with this edit's payload.
  const { data } = await readRoomItem(context, jobId, item.id);
  const fresh = itemStateSchema.safeParse(data);
  return fresh.success && isDeepStrictEqual(editSnapshot(fresh.data), editSnapshot(item))
    ? fresh.data.updated_at : item.updated_at;
}

export async function editRoomOutline(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  loaded: EditableRoomOutlineSheet,
  command: UpdateCommand | RemoveCommand,
) {
  const errors = roomOutlineErrors(jobId);
  const target = await readRoomTarget(context, jobId, loaded, command.item_id, errors);
  const { item } = target;
  const digest = roomOutlineCommandDigest(command);
  const removal = command.action === "remove";
  const replayed = !removal && item.metadata.room_outline_edit_intent === command.intent;
  if (replayed && item.metadata.room_outline_edit_command_sha256 !== digest) {
    throw errors.conflict("Ce geste a déjà servi à une autre modification de la pièce. Rechargez le plan.");
  }
  if (!removal && item.is_excluded && !replayed) throw errors.conflict(ROOM_ALREADY_REMOVED);
  const alreadySaved = (replayed && item.metadata.room_outline_edit_atomic === command.intent)
    || (removal && item.is_excluded);
  let changes: { designation: string; evidence: string | null; metadata: RoomMetadata } | undefined;
  let geometry: RoomOutlineGeometry | undefined;
  let proof: Json | undefined;
  let repairPolygon: number[] | undefined;

  if (!alreadySaved) {
    const { content, repairOutline, pending, renameWasInterrupted } = resolvePreviousEdit(target, replayed, errors);
    const designation = removal ? content.designation : command.designation ?? content.designation;
    const storedFinish = storedText(item.metadata.finish_tag);
    const storedNote = storedText(item.metadata.note);
    const finishTag = !removal && command.finish_tag !== undefined ? command.finish_tag : storedFinish;
    const note = !removal && command.note !== undefined ? command.note : storedNote;
    const labelsChanged = finishTag !== storedFinish || note !== storedNote;
    const outline = removal ? repairOutline : command.outline ?? repairOutline;
    if (outline && (!samePolygon(outline, target.geometry.polygon_m)
      || (repairOutline && !sameArea(item.quantity, target.geometry.area_m2)))) {
      if (!quantityIsEditable(target, repairOutline)) {
        throw errors.conflict(
          "La quantité de cette pièce ne correspond plus à la surface de son contour (déductions, quantité ou unité modifiées, retraits) : rétablissez-la avant de modifier le contour.",
        );
      }
      const area = measureSavableRoomOutline(outline, loaded.boundsM, errors);
      if (!roomOutlineScaleUsable(loaded.pageReading.scale, outline)) {
        throw errors.conflict("L’échelle de cette zone est à revoir avant d’enregistrer la pièce.");
      }
      const { sourceHash, stamp } = await assertAttestedRoomOutlineSheet(context, jobId, loaded, errors);
      if (repairOutline && samePolygon(outline, repairOutline.flat())
        && (pending?.next.source_hash !== sourceHash || pending.next.dossier_stamp !== stamp)) {
        throw errors.conflict("La copie attestée du plan a changé. Rechargez la lecture du métré.");
      }
      proof = { source_hash: sourceHash, dossier_stamp: stamp, scale: (loaded.page.reading as { scale: Json }).scale };
      geometry = roomOutlineGeometry(loaded, outline, area);
      repairPolygon = repairOutline?.flat();
    }

    const metadata = { ...settledMetadata(item.metadata, geometry ?? target.geometry) };
    const evidence = labelsChanged ? roomOutlineEvidence(finishTag, note) : content.evidence;
    const storedInputs = readRuleInputs(metadata);
    if (removal || geometry || pending || labelsChanged || designation !== item.designation
      || evidence !== item.evidence || renameWasInterrupted) {
      delete metadata.finish_tag;
      delete metadata.note;
      if (finishTag) metadata.finish_tag = finishTag;
      if (note) metadata.note = note;

      if (geometry || designation !== item.designation || renameWasInterrupted) {
        const ruleInputs = storedInputs && !geometry
          ? writableRuleInputs({ ...storedInputs, room: designation.trim() })
          : roomOutlineRuleInputs(designation, geometry?.area_m2 ?? target.geometry.area_m2);
        if (ruleInputs) metadata.rule_inputs = ruleInputs;
        else delete metadata.rule_inputs;
      }
      if (!removal) {
        metadata.room_outline_edit_base = roomContent(item);
        delete metadata.room_outline_edit_polygon_m;
        if (geometry) metadata.room_outline_edit_polygon_m = geometry.polygon_m;
      }
      changes = { designation, evidence, metadata };
    }
  }

  const { data, error } = await loaded.service.rpc("edit_takeoff_room_outline", {
    p_tenant_id: context.tenantId,
    p_job_id: jobId,
    p_page_id: loaded.page.id,
    p_item_id: item.id,
    p_actor_id: context.userId,
    p_expected_updated_at: replayed ? item.updated_at : command.expected_updated_at,
    p_request: {
      action: command.action,
      intent: command.intent,
      digest,
      previous_polygon: target.geometry.polygon_m,
      ...(removal ? { reason: command.reason ?? DEFAULT_REMOVAL_REASON } : {}),
      ...(changes ? { changes } : {}),
      ...(repairPolygon ? { repair_polygon: repairPolygon } : {}),
    },
    ...(geometry && proof ? { p_geometry: geometry as unknown as Json, p_proof: proof } : {}),
  });
  if (error?.message === "TAKEOFF_ROOM_OUTLINE_LIMIT_REACHED") {
    throw errors.invalid("Ce contour dépasserait la limite de segments du métré.");
  }
  if (error?.message === "TAKEOFF_ROOM_OUTLINE_INTENT_CONFLICT") {
    throw errors.conflict("Ce geste a déjà servi à une autre modification de la pièce. Rechargez le plan.");
  }
  if (error?.code === "PT409" || error?.code === "55P03" || (data === null && !error)) {
    throw errors.conflict(ROOM_CHANGED_SINCE_READ);
  }
  if (error) throw mapSupabaseError(error, "Impossible d’enregistrer la modification de la pièce.");
  const saved = savedEditSchema.safeParse(data);
  if (!saved.success || !isSavedRoomGeometry(saved.data.geometry)) {
    throw new TakeoffError({
      status: 500, code: TakeoffErrorCode.INTERNAL_ERROR, jobId, message: "Le contour enregistré est illisible.", retryable: true,
    });
  }
  const updated_at = await refreshedEditToken(context, jobId, loaded, saved.data, command.action);
  const response = {
    item_id: item.id,
    page_id: command.page_id,
    updated_at,
    replayed: saved.data.replayed,
  };
  if (removal) return { action: "removed" as const, ...response };

  const savedGeometry = saved.data.geometry;
  const savedItem = saved.data.item;
  const { overlaps, overlap_m2 } = measureRoomOutlineOverlaps(
    polygonPoints(savedGeometry.polygon_m),
    loaded.existingSurfaces.filter((surface) => surface.itemId.toLowerCase() !== item.id),
  );
  return {
    action: "updated" as const,
    ...response,
    designation: savedItem.designation,
    finish_tag: storedText(savedItem.metadata.finish_tag),
    note: storedText(savedItem.metadata.note),
    area_m2: savedGeometry.area_m2,
    geometry: savedGeometry,
    overlaps,
    overlap_m2,
  };
}
