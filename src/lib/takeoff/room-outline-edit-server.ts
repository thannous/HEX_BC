import "server-only";

import { createHash } from "node:crypto";

import { mapSupabaseError } from "@/lib/http/api-response";
import { TAKEOFF_ITEM_CONCURRENCY_ERROR, type TakeoffItemPatchUpdate } from "@/lib/takeoff/item-patch-preparation";
import { updateTakeoffItemWithExpectedTimestamp } from "@/lib/takeoff/item-patch-repository";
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
/** Raised by enforce_takeoff_item_mutation_before_apply once the job was sent to the quote. */
const APPLIED_JOB_IMMUTABLE = "TAKEOFF_ITEM_APPLIED_JOB_IMMUTABLE";
const DEFAULT_REMOVAL_REASON = "Pièce retirée du relevé";
/** `takeoff_items.quantity` is numeric(12,3): two areas within half a thousandth are the same stored figure. */
const AREA_TOLERANCE_M2 = 0.0005;
const ROOM_CHANGED_SINCE_READ = "La pièce a changé depuis sa lecture. Rechargez le plan.";
const ROOM_CHANGED_SINCE_REQUEST = "La pièce a changé depuis cette demande. Rechargez le plan.";
const ROOM_ALREADY_REMOVED = "Cette pièce a déjà été retirée du relevé.";
const ROOM_OUTLINE_ITEM_SELECT =
  "id,designation,quantity,unit,evidence,metadata,is_excluded,is_verified,updated_at,quantity_entry_category,quantity_reductions";
/** The columns an edit changes through the review's save, so that the database journals and guards each of them. */
const ROOM_CONTENT_FIELDS = ["designation", "quantity", "evidence"] as const;
/**
 * The metadata key holding a new outline's measure (rule inputs, source hash, dossier stamp) and the one it replaces
 * while the edit is under way: the comparison prices `rule_inputs.model_quantity` when present, so the new area may
 * only be published once the quantity and the geometry both carry it.
 */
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

export function roomOutlineCommandDigest(command: RoomOutlineCommand) {
  return createHash("sha256").update(JSON.stringify(command)).digest("hex");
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
  if (!pending) return { metadata, due: false };
  const outline = recordedOutline(metadata.room_outline_edit_polygon_m);
  const promote = outline !== null && samePolygon(outline, geometry.polygon_m);
  return { metadata: withMeasure(metadata, promote ? pending.next : pending.previous), due: true };
}

/** The target outline an earlier edit recorded (flat, in metres), or null when it is missing or not a valid polygon. */
function recordedOutline(value: Json | undefined): RoomOutlinePoint[] | null {
  if (!Array.isArray(value) || value.length % 2 !== 0) return null;
  const points: unknown[] = [];
  for (let index = 0; index + 1 < value.length; index += 2) points.push([value[index], value[index + 1]]);
  const parsed = roomOutlinePolygonSchema.safeParse(points);
  return parsed.success ? parsed.data : null;
}

async function readRoomOutlineTarget(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  loaded: EditableRoomOutlineSheet,
  rawItemId: string,
  errors: RoomOutlineErrors,
) {
  const itemId = rawItemId.toLowerCase();
  const geometryRow = loaded.surfaceRows.find((row) => row.takeoff_item_id.toLowerCase() === itemId);
  const { data: item, error } = await context.supabase
    .from("takeoff_items")
    .select(ROOM_OUTLINE_ITEM_SELECT)
    .eq("tenant_id", context.tenantId)
    .eq("job_id", jobId)
    .eq("id", itemId)
    .maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de relire la pièce.");
  if (!item || !geometryRow) {
    throw new TakeoffError({
      status: 404, code: TakeoffErrorCode.NOT_FOUND, jobId, message: "Cette pièce est introuvable sur cette feuille.", retryable: false,
    });
  }

  // Engine-measured surfaces stay out of reach on purpose: only what the estimator drew and saved is edited here.
  const metadata = (isRecord(item.metadata) ? item.metadata : {}) as RoomMetadata;
  const parsed = StoredVectorItemGeometrySchema.safeParse(geometryRow.geometry);
  const geometry = parsed.success ? parsed.data : null;
  if (
    metadata.source !== ROOM_OUTLINE_PROPOSAL_SOURCE
    || !geometry
    || geometry.kind !== "surface"
    || !geometry.groups.includes(ROOM_OUTLINE_GROUP_ID)
    || !geometry.polygon_m
    || !geometry.area_m2
  ) {
    throw errors.conflict("Cette surface n’a pas été enregistrée comme contour de pièce.");
  }

  return { itemId, item, metadata, geometryRow, geometry: geometry as RoomOutlineGeometry };
}
type RoomOutlineTarget = Awaited<ReturnType<typeof readRoomOutlineTarget>>;

/**
 * The outline an edit recorded and whose area the line already holds, while the stored geometry still draws another
 * one: the content save landed, the geometry write did not.
 */
function unfinishedRoomOutline(quantity: number, metadata: RoomOutlineTarget["metadata"], stored: RoomOutlineGeometry) {
  const outline = recordedOutline(metadata.room_outline_edit_polygon_m);
  if (!outline || samePolygon(outline, stored.polygon_m)) return null;
  const areaM2 = measureRoomOutlineArea(outline);
  return sameArea(quantity, areaM2) ? { outline, areaM2 } : null;
}

/** An edit stopped after its first write: the same request, sent again, completes it from what was recorded. */
function unfinishedEditError(jobId: string) {
  return new TakeoffError({
    status: 503,
    code: TakeoffErrorCode.INTERNAL_ERROR,
    jobId,
    message: "Le contour de la pièce n’a pas été enregistré entièrement. Renvoyez la même demande pour le terminer.",
    retryable: true,
  });
}

async function writeRoomOutlineGeometry(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  loaded: EditableRoomOutlineSheet,
  itemId: string,
  geometry: VectorItemGeometry,
) {
  const { data, error } = await loaded.service
    .from("takeoff_item_geometries")
    .update({ geometry: geometry as unknown as NonNullable<Json> })
    .eq("takeoff_item_id", itemId)
    .eq("tenant_id", context.tenantId)
    .eq("job_id", jobId)
    .eq("vector_page_id", loaded.page.id)
    .select("takeoff_item_id");
  if (error || !data?.length) throw unfinishedEditError(jobId);
}

/**
 * Every command on a saved room first finishes an outline an earlier edit left half-written, whatever that command
 * asks: it was validated when it was recorded, and a later command must never bury it under another change.
 */
async function completeUnfinishedRoomOutline(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  loaded: EditableRoomOutlineSheet,
  target: RoomOutlineTarget,
) {
  const unfinished = unfinishedRoomOutline(Number(target.item.quantity), target.metadata, target.geometry);
  if (!unfinished) return { ...target, completedOutline: false };
  const geometry = roomOutlineGeometry(loaded, unfinished.outline, unfinished.areaM2);
  await writeRoomOutlineGeometry(context, jobId, loaded, target.itemId, geometry);
  return { ...target, geometry, completedOutline: true };
}
type CompletedRoomOutlineTarget = Awaited<ReturnType<typeof completeUnfinishedRoomOutline>>;

function editMarkers(command: UpdateCommand, digest: string, actorId: string, at: string) {
  return {
    room_outline_edit_intent: command.intent,
    room_outline_edit_command_sha256: digest,
    room_outline_edit_actor: actorId,
    room_outline_edited_at: at,
  } satisfies Record<string, Json>;
}

/**
 * The service role touches `metadata` only, conditioned by the database on a token (compared by Postgres to the
 * microsecond) and on the line still being included. Nothing it writes is journaled, and while a measure is pending
 * nothing it writes is priced, so it takes no lock on the version and marks no rule stale; the item trigger refuses
 * it on a sent job. `opening` is the edit's first write, checked against the client's token: a refusal is a conflict.
 * Any later one completes an edit already under way: a refusal asks to send the same request again.
 */
async function writeRoomOutlineMetadata(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  loaded: EditableRoomOutlineSheet,
  itemId: string,
  expectedUpdatedAt: string,
  metadata: Record<string, Json>,
  errors: RoomOutlineErrors,
  role: "opening" | "completing",
) {
  const { data, error } = await loaded.service
    .from("takeoff_items")
    .update({ metadata })
    .eq("id", itemId)
    .eq("tenant_id", context.tenantId)
    .eq("job_id", jobId)
    .eq("updated_at", expectedUpdatedAt)
    .eq("is_excluded", false)
    .select("id,updated_at");
  const row = (data ?? [])[0];
  if (role === "completing" && (error || !row)) throw unfinishedEditError(jobId);
  if (error?.message === APPLIED_JOB_IMMUTABLE) throw errors.conflict("Ce métré a déjà été envoyé au devis.");
  if (error) throw mapSupabaseError(error, "Impossible d’enregistrer la modification de la pièce.");
  if (!row) throw errors.conflict(ROOM_CHANGED_SINCE_READ);
  return row.updated_at;
}

/**
 * A change of what the line states, through the review's save with the caller's client: row-level security, the
 * version lock before the row, the acceptance withdrawn on a content edit, rule peers marked stale, a job that is not
 * `completed` refused, and each change journaled by audit_takeoff_item_decisions. Verification columns are never
 * sent: the database withdraws acceptance itself. Returns the new token. A stale token is always a conflict; any other
 * refusal is one for a removal (`refusal: "conflict"`), and for an edit under way (`refusal: "retry"`) asks to send the
 * same request again, since its replay completes it.
 */
async function saveThroughReview(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  itemId: string,
  expectedUpdatedAt: string,
  fields: Omit<TakeoffItemPatchUpdate, "updated_at">,
  errors: RoomOutlineErrors,
  refusal: "conflict" | "retry",
) {
  const saved = await updateTakeoffItemWithExpectedTimestamp({
    supabase: context.supabase,
    tenantId: context.tenantId,
    jobId,
    itemId,
    expectedUpdatedAt,
    updatePayload: { ...fields, updated_at: new Date().toISOString() },
  });
  if (!saved.success) {
    if (saved.error === TAKEOFF_ITEM_CONCURRENCY_ERROR) throw errors.conflict(ROOM_CHANGED_SINCE_READ);
    throw refusal === "retry" ? unfinishedEditError(jobId) : errors.conflict(saved.error);
  }
  return saved.item.updated_at;
}

/** The fields among designation, quantity and evidence whose wanted value differs from the line's. */
function contentChanges(current: RoomContent, wanted: RoomContent) {
  const changes: Partial<RoomContent> = {};
  for (const field of ROOM_CONTENT_FIELDS) {
    if (!sameContentField(field, current, wanted)) Object.assign(changes, { [field]: wanted[field] });
  }
  return Object.keys(changes).length > 0 ? changes : null;
}

function recomputeAfterEdit(loaded: EditableRoomOutlineSheet, tenantId: string, jobId: string, context: string) {
  return recomputeTakeoffRulesQuietly({
    tenantId,
    ...(loaded.job.estimate_version_id
      ? { estimateVersionId: loaded.job.estimate_version_id }
      : { projectId: loaded.job.project_id, jobId }),
    context,
  });
}

/**
 * Whether the line's stored quantity is still its outline's area, the only figure a new outline may replace: in m², equal
 * to the stored geometry's area, with no deduction, typed quantity or guided reduction resting on it. The review lets
 * an estimator change a line's quantity or unit alone; a new outline must not overwrite that figure.
 */
function storedQuantityIsOutlineArea(target: CompletedRoomOutlineTarget) {
  const deductions = target.geometryRow.surface_deductions;
  const zones = isRecord(deductions) && Array.isArray(deductions.zones) ? deductions.zones : [];
  const reductions = target.item.quantity_reductions;
  return target.item.unit === "m2"
    && sameArea(Number(target.item.quantity), target.geometry.area_m2)
    && (target.metadata.surface_deductions === undefined || target.metadata.surface_deductions === null)
    && zones.length === 0
    && target.item.quantity_entry_category === null
    && !(Array.isArray(reductions) && reductions.length > 0);
}

function updatedAnswer(
  command: UpdateCommand,
  loaded: EditableRoomOutlineSheet,
  target: CompletedRoomOutlineTarget,
  values: {
    designation: string;
    finishTag: string | null;
    note: string | null;
    geometry: RoomOutlineGeometry;
    updatedAt: string;
    replayed: boolean;
  },
) {
  const { overlaps, overlap_m2 } = measureRoomOutlineOverlaps(
    polygonPoints(values.geometry.polygon_m),
    loaded.existingSurfaces.filter((surface) => surface.itemId.toLowerCase() !== target.itemId),
  );
  return {
    action: "updated" as const,
    item_id: target.item.id,
    page_id: command.page_id,
    designation: values.designation,
    finish_tag: values.finishTag,
    note: values.note,
    area_m2: values.geometry.area_m2,
    geometry: values.geometry,
    overlaps,
    overlap_m2,
    updated_at: values.updatedAt,
    replayed: values.replayed,
  };
}

/**
 * The same command sent again: completes from the recorded base and target what the first attempt left undone. The
 * content save is one statement, so the fields the edit changes all hold their target (done) or all their base (saved
 * now), and those it leaves alone still hold their value; anything else means somebody changed the line since, and
 * nothing is written. Then the geometry, then the pending measure, are completed.
 */
async function replayRoomOutlineUpdate(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  loaded: EditableRoomOutlineSheet,
  command: UpdateCommand,
  target: CompletedRoomOutlineTarget,
  errors: RoomOutlineErrors,
) {
  const base = recordedContent(target.metadata.room_outline_edit_base);
  const wanted = recordedContent(target.metadata.room_outline_edit_target);
  if (!base || !wanted) throw errors.conflict(ROOM_CHANGED_SINCE_REQUEST);
  const current: RoomContent = {
    designation: target.item.designation,
    quantity: Number(target.item.quantity),
    evidence: target.item.evidence,
  };
  const changed = ROOM_CONTENT_FIELDS.filter((field) => !sameContentField(field, base, wanted));
  const kept = ROOM_CONTENT_FIELDS.filter((field) => sameContentField(field, base, wanted));
  const atTarget = changed.every((field) => sameContentField(field, current, wanted));
  const atBase = changed.every((field) => sameContentField(field, current, base));
  if (!kept.every((field) => sameContentField(field, current, wanted)) || (!atTarget && !atBase)) {
    throw errors.conflict(ROOM_CHANGED_SINCE_REQUEST);
  }

  let wrote = target.completedOutline;
  let updatedAt = target.item.updated_at;
  let content = current;
  const pending = atTarget ? null : contentChanges(current, wanted);
  if (pending) {
    if (target.item.is_excluded) throw errors.conflict(ROOM_ALREADY_REMOVED);
    // The area still to write replaces the stored quantity: the line must still carry its outline's area (a unit or a
    // deduction changed since the first attempt leaves the quantity at its base and would otherwise be overwritten).
    if (pending.quantity !== undefined && !storedQuantityIsOutlineArea(target)) {
      throw errors.conflict(ROOM_CHANGED_SINCE_REQUEST);
    }
    updatedAt = await saveThroughReview(context, jobId, target.itemId, updatedAt, pending, errors, "retry");
    content = { ...current, ...pending };
    wrote = true;
  }

  let geometry = target.geometry;
  const unfinished = unfinishedRoomOutline(content.quantity, target.metadata, geometry);
  if (unfinished) {
    geometry = roomOutlineGeometry(loaded, unfinished.outline, unfinished.areaM2);
    await writeRoomOutlineGeometry(context, jobId, loaded, target.itemId, geometry);
    wrote = true;
  }
  // A removed line leaves the takeoff: its pending measure is no longer priced nor read, and stays as recorded.
  const settled = settledMetadata(target.metadata, geometry);
  if (settled.due && !target.item.is_excluded) {
    updatedAt = await writeRoomOutlineMetadata(
      context, jobId, loaded, target.itemId, updatedAt, settled.metadata, errors, "completing",
    );
    wrote = true;
  }
  if (wrote) await recomputeAfterEdit(loaded, context.tenantId, jobId, "room_outline_updated");

  return updatedAnswer(command, loaded, target, {
    designation: content.designation,
    finishTag: storedText(target.metadata.finish_tag),
    note: storedText(target.metadata.note),
    geometry,
    updatedAt,
    replayed: true,
  });
}

/*
 * Without a SQL function, a saved room's line and its geometry are never committed together. A new outline takes four
 * writes, in order (a rename or a label edit takes the first two only):
 *   1. the service role's metadata: labels, the intent and a record of the edit (the content before it, the content it
 *      wants, the target outline). For a new outline it also removes `rule_inputs` and keeps the new measure (inputs,
 *      source hash, dossier stamp) and the previous one aside as pending. If the request stops here, the line has no
 *      rule inputs: the priced figure is its stored quantity, which still agrees with the geometry, and the rules do
 *      not read the line until it is settled;
 *   2. the content (designation, quantity, evidence) through the review's audited save: the priced figure changes
 *      once, here. If the request stops here, the quantity is ahead of the geometry;
 *   3. the geometry, with the service role. If the request stops here, the measure is in place but its inputs, hash
 *      and stamp are still pending;
 *   4. the service role's metadata again: the pending measure is promoted.
 * The same command sent again completes what is missing from the record. Any later command on the room, the same one
 * or another, first writes a geometry left behind its quantity, then settles a pending measure (promoted when the
 * geometry draws the recorded outline, restored otherwise); until then the line stays out of the rules' reach.
 * The geometry write is guarded against a sent job only by the status read at load (takeoff_item_geometries has no
 * trigger refusing it), and the sheet's scale and the dossier stamp are read, not locked, for the length of the edit.
 */
export async function updateRoomOutline(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  loaded: EditableRoomOutlineSheet,
  command: UpdateCommand,
) {
  const { tenantId, userId } = context;
  const errors = roomOutlineErrors(jobId);
  const target = await completeUnfinishedRoomOutline(
    context, jobId, loaded, await readRoomOutlineTarget(context, jobId, loaded, command.item_id, errors),
  );

  // The intent is checked before the token: a replay carries the token it was first sent with.
  const digest = roomOutlineCommandDigest(command);
  if (target.metadata.room_outline_edit_intent === command.intent) {
    if (target.metadata.room_outline_edit_command_sha256 !== digest) {
      throw errors.conflict("Ce geste a déjà servi à une autre modification de la pièce. Rechargez le plan.");
    }
    return replayRoomOutlineUpdate(context, jobId, loaded, command, target, errors);
  }
  if (target.item.is_excluded) throw errors.conflict(ROOM_ALREADY_REMOVED);

  // The edit starts from the settled measure; a no-op writes the settlement alone, an edit carries it in its write 1.
  const settled = settledMetadata(target.metadata, target.geometry);
  const stored = settled.metadata;
  const storedFinishTag = storedText(stored.finish_tag);
  const storedNote = storedText(stored.note);
  const designation = command.designation ?? target.item.designation;
  const finishTag = command.finish_tag === undefined ? storedFinishTag : command.finish_tag;
  const note = command.note === undefined ? storedNote : command.note;
  const outline = command.outline && !samePolygon(command.outline, target.geometry.polygon_m) ? command.outline : null;
  const designationChanged = designation !== target.item.designation;
  const labelsChanged = finishTag !== storedFinishTag || note !== storedNote;

  // Nothing to change (an outline sent back as stored, a name already held): the stored row answers, untouched.
  if (!outline && !designationChanged && !labelsChanged) {
    const updatedAt = settled.due
      ? await writeRoomOutlineMetadata(context, jobId, loaded, target.itemId, target.item.updated_at, stored, errors, "completing")
      : target.item.updated_at;
    if (target.completedOutline || settled.due) await recomputeAfterEdit(loaded, tenantId, jobId, "room_outline_updated");
    return updatedAnswer(command, loaded, target, {
      designation, finishTag, note, geometry: target.geometry, updatedAt, replayed: false,
    });
  }

  let geometry = target.geometry;
  let attested: Awaited<ReturnType<typeof assertAttestedRoomOutlineSheet>> | null = null;
  if (outline) {
    const areaM2 = measureSavableRoomOutline(outline, loaded.boundsM, errors);
    if (!roomOutlineScaleUsable(loaded.pageReading.scale, outline)) {
      throw errors.conflict("L’échelle de cette zone est à revoir avant d’enregistrer la pièce.");
    }
    if (!storedQuantityIsOutlineArea(target)) {
      throw errors.conflict(
        "La quantité de cette pièce ne correspond plus à la surface de son contour (déductions, quantité ou unité modifiées, retraits) : rétablissez-la avant de modifier le contour.",
      );
    }
    attested = await assertAttestedRoomOutlineSheet(context, jobId, loaded, errors);
    geometry = roomOutlineGeometry(loaded, outline, areaM2);
  }

  const now = new Date().toISOString();
  const base: RoomContent = {
    designation: target.item.designation,
    quantity: Number(target.item.quantity),
    evidence: target.item.evidence,
  };
  // The evidence line is rebuilt only when what it states changes: a rename leaves an evidence the review edited alone.
  // A quantity is written only with a new outline: a rename or a label never touches it.
  const wanted: RoomContent = {
    designation,
    quantity: outline ? geometry.area_m2 : base.quantity,
    evidence: labelsChanged ? roomOutlineEvidence(finishTag, note) : base.evidence,
  };

  const metadata: RoomMetadata = { ...stored };
  delete metadata.finish_tag;
  delete metadata.note;
  if (finishTag) metadata.finish_tag = finishTag;
  if (note) metadata.note = note;
  if (outline && attested) {
    // A new outline is a new measure, rebuilt as the save builds it. It stays pending, and the line without rule
    // inputs, until the quantity and the geometry both carry it: the comparison prices `rule_inputs.model_quantity`.
    delete metadata.rule_inputs;
    metadata[PENDING_MEASURE_KEY] = {
      rule_inputs: (roomOutlineRuleInputs(designation, geometry.area_m2) ?? null) as Json,
      source_hash: attested.sourceHash,
      dossier_stamp: attested.stamp,
      previous_rule_inputs: stored.rule_inputs ?? null,
      previous_source_hash: stored.source_hash ?? null,
      previous_dossier_stamp: stored.dossier_stamp ?? null,
    };
  } else if (designationChanged) {
    // A rename only moves the room's name and keeps what the stored inputs already hold: no figure changes.
    const storedInputs = readRuleInputs(stored);
    const ruleInputs = storedInputs
      ? writableRuleInputs({ ...storedInputs, room: designation.trim() })
      : roomOutlineRuleInputs(designation, geometry.area_m2);
    if (ruleInputs) metadata.rule_inputs = ruleInputs as unknown as Json;
    else delete metadata.rule_inputs;
  }
  metadata.room_outline_edit_base = base;
  metadata.room_outline_edit_target = wanted;
  if (outline) metadata.room_outline_edit_polygon_m = outline.flat();
  else delete metadata.room_outline_edit_polygon_m;
  Object.assign(metadata, editMarkers(command, digest, userId, now));

  let updatedAt = await writeRoomOutlineMetadata(
    context, jobId, loaded, target.itemId, command.expected_updated_at, metadata, errors, "opening",
  );
  const changes = contentChanges(base, wanted);
  if (changes) updatedAt = await saveThroughReview(context, jobId, target.itemId, updatedAt, changes, errors, "retry");
  if (outline) {
    await writeRoomOutlineGeometry(context, jobId, loaded, target.itemId, geometry);
    updatedAt = await writeRoomOutlineMetadata(
      context, jobId, loaded, target.itemId, updatedAt, settledMetadata(metadata, geometry).metadata, errors, "completing",
    );
  }
  await recomputeAfterEdit(loaded, tenantId, jobId, "room_outline_updated");

  return updatedAnswer(command, loaded, target, { designation, finishTag, note, geometry, updatedAt, replayed: false });
}

/**
 * A removal is an exclusion with a reason: the row and its geometry stay as the trace, and the outline is free again
 * for a later batch proposal (excluded surfaces are not existing surfaces). It is one write, the review's audited save
 * with the client's token, so it fails closed. It is idempotent by its state, not by its intent: a room already
 * excluded answers `replayed: true` and nothing is written, whatever gesture excluded it.
 */
export async function removeRoomOutline(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  loaded: EditableRoomOutlineSheet,
  command: RemoveCommand,
) {
  const { tenantId } = context;
  const errors = roomOutlineErrors(jobId);
  const target = await completeUnfinishedRoomOutline(
    context, jobId, loaded, await readRoomOutlineTarget(context, jobId, loaded, command.item_id, errors),
  );
  const answer = (updatedAt: string, replayed: boolean) => ({
    action: "removed" as const,
    item_id: target.item.id,
    page_id: command.page_id,
    updated_at: updatedAt,
    replayed,
  });
  if (target.item.is_excluded) {
    if (target.completedOutline) await recomputeAfterEdit(loaded, tenantId, jobId, "room_outline_updated");
    return answer(target.item.updated_at, true);
  }

  const updatedAt = await saveThroughReview(context, jobId, target.itemId, command.expected_updated_at, {
    is_excluded: true,
    exclusion_reason: command.reason ?? DEFAULT_REMOVAL_REASON,
  }, errors, "conflict");
  await recomputeAfterEdit(loaded, tenantId, jobId, "room_outline_removed");
  return answer(updatedAt, false);
}
