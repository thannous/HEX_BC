import "server-only";

import { createHash } from "node:crypto";

import { mapSupabaseError } from "@/lib/http/api-response";
import { updateTakeoffItemWithExpectedTimestamp } from "@/lib/takeoff/item-patch-repository";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import type { AuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import {
  ROOM_OUTLINE_LIMITS,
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
import type { Database, Json } from "@/types/database";

/** `metadata.source` that write_takeoff_room_outline stamps on every saved room. */
const ROOM_OUTLINE_PROPOSAL_SOURCE = "room_outline_proposal";
/** Raised by enforce_takeoff_item_mutation_before_apply once the job was sent to the quote. */
const APPLIED_JOB_IMMUTABLE = "TAKEOFF_ITEM_APPLIED_JOB_IMMUTABLE";
const DEFAULT_REMOVAL_REASON = "Pièce retirée du relevé";
const ROOM_OUTLINE_ITEM_SELECT =
  "id,designation,quantity,unit,evidence,metadata,is_excluded,is_verified,updated_at,quantity_entry_category,quantity_reductions";

type TakeoffItemServiceUpdate = Database["public"]["Tables"]["takeoff_items"]["Update"];
type UpdateCommand = Extract<RoomOutlineCommand, { action: "update" }>;
type RemoveCommand = Extract<RoomOutlineCommand, { action: "remove" }>;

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

async function readRoomOutlineTarget(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  loaded: EditableRoomOutlineSheet,
  command: UpdateCommand | RemoveCommand,
  errors: RoomOutlineErrors,
) {
  const itemId = command.item_id.toLowerCase();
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
  const metadata = (isRecord(item.metadata) ? item.metadata : {}) as { [key: string]: Json };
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

  // The intent is checked before the token: a replay carries the token it was first sent with.
  const digest = roomOutlineCommandDigest(command);
  const replayed = metadata.room_outline_edit_intent === command.intent;
  if (replayed && metadata.room_outline_edit_command_sha256 !== digest) {
    throw errors.conflict("Ce geste a déjà servi à une autre modification de la pièce. Rechargez le plan.");
  }
  if (!replayed && item.is_excluded) {
    throw errors.conflict("Cette pièce a déjà été retirée du relevé.");
  }

  return {
    itemId,
    item,
    metadata,
    geometryRow,
    geometry: geometry as VectorItemGeometry & { polygon_m: number[]; area_m2: number },
    digest,
    replayed,
  };
}
type RoomOutlineTarget = Awaited<ReturnType<typeof readRoomOutlineTarget>>;

function editMarkers(command: UpdateCommand | RemoveCommand, digest: string, actorId: string, at: string) {
  return {
    room_outline_edit_intent: command.intent,
    room_outline_edit_command_sha256: digest,
    room_outline_edit_actor: actorId,
    room_outline_edited_at: at,
  } satisfies Record<string, Json>;
}

/**
 * The edit's commit: one service-role statement, conditioned by the database on the token the client read (compared by
 * Postgres to the microsecond) and on the line still being included. The item trigger refuses it on a sent job.
 */
async function writeRoomOutlineItem(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  loaded: EditableRoomOutlineSheet,
  itemId: string,
  expectedUpdatedAt: string,
  payload: TakeoffItemServiceUpdate,
  errors: RoomOutlineErrors,
) {
  const { data, error } = await loaded.service
    .from("takeoff_items")
    .update(payload)
    .eq("id", itemId)
    .eq("tenant_id", context.tenantId)
    .eq("job_id", jobId)
    .eq("updated_at", expectedUpdatedAt)
    .eq("is_excluded", false)
    .select("id,updated_at");
  if (error?.message === APPLIED_JOB_IMMUTABLE) throw errors.conflict("Ce métré a déjà été envoyé au devis.");
  if (error) throw mapSupabaseError(error, "Impossible d’enregistrer la modification de la pièce.");
  const row = (data ?? [])[0];
  if (!row) throw errors.conflict("La pièce a changé depuis sa lecture. Rechargez le plan.");
  return row.updated_at;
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
  if (error || !data?.length) {
    throw new TakeoffError({
      status: 503,
      code: TakeoffErrorCode.INTERNAL_ERROR,
      jobId,
      message: "Le contour de la pièce n’a pas été enregistré entièrement. Renvoyez la même demande pour le terminer.",
      retryable: true,
    });
  }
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
 * Whether the stored quantity is no longer the outline's area: a new outline would then overwrite a figure that rests
 * on something else (deductions, a typed quantity, guided reductions).
 */
function carriesDerivedQuantity(target: RoomOutlineTarget) {
  const deductions = target.geometryRow.surface_deductions;
  const zones = isRecord(deductions) && Array.isArray(deductions.zones) ? deductions.zones : [];
  const reductions = target.item.quantity_reductions;
  return (target.metadata.surface_deductions !== undefined && target.metadata.surface_deductions !== null)
    || zones.length > 0
    || target.item.quantity_entry_category !== null
    || (Array.isArray(reductions) && reductions.length > 0);
}

function updatedAnswer(
  command: UpdateCommand,
  loaded: EditableRoomOutlineSheet,
  target: RoomOutlineTarget,
  values: {
    designation: string;
    finishTag: string | null;
    note: string | null;
    geometry: VectorItemGeometry & { polygon_m: number[]; area_m2: number };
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

/*
 * Without a SQL function, a saved room's item and its geometry cannot change in one transaction. The item row is the
 * commit record (its single optimistic statement carries the intent and the new area); the geometry follows it. When
 * that second write fails, the client sends the same request again: the replay finds the intent recorded, sees the
 * stored geometry lagging behind the command's outline, and completes it without touching the item again.
 */
export async function updateRoomOutline(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  loaded: EditableRoomOutlineSheet,
  command: UpdateCommand,
) {
  const { tenantId, userId } = context;
  const errors = roomOutlineErrors(jobId);
  const target = await readRoomOutlineTarget(context, jobId, loaded, command, errors);
  const stored = target.geometry;

  if (target.replayed) {
    let geometry = stored;
    if (command.outline && !samePolygon(command.outline, stored.polygon_m)) {
      const areaM2 = measureRoomOutlineArea(command.outline);
      geometry = { ...buildRoomOutlineGeometry(command.outline, areaM2, loaded.pageReading), polygon_m: command.outline.flat(), area_m2: areaM2 };
      await writeRoomOutlineGeometry(context, jobId, loaded, target.itemId, geometry);
      // The first attempt stopped before the rules saw the new area.
      await recomputeAfterEdit(loaded, tenantId, jobId, "room_outline_updated");
    }
    return updatedAnswer(command, loaded, target, {
      designation: target.item.designation,
      finishTag: storedText(target.metadata.finish_tag),
      note: storedText(target.metadata.note),
      geometry,
      updatedAt: target.item.updated_at,
      replayed: true,
    });
  }

  const designation = command.designation ?? target.item.designation;
  const finishTag = command.finish_tag === undefined ? storedText(target.metadata.finish_tag) : command.finish_tag;
  const note = command.note === undefined ? storedText(target.metadata.note) : command.note;
  const outline = command.outline && !samePolygon(command.outline, stored.polygon_m) ? command.outline : null;

  let geometry = stored;
  let attested: Awaited<ReturnType<typeof assertAttestedRoomOutlineSheet>> | null = null;
  if (outline) {
    const areaM2 = measureSavableRoomOutline(outline, loaded.boundsM, errors);
    if (!roomOutlineScaleUsable(loaded.pageReading.scale, outline)) {
      throw errors.conflict("L’échelle de cette zone est à revoir avant d’enregistrer la pièce.");
    }
    if (carriesDerivedQuantity(target)) {
      throw errors.conflict(
        "Cette pièce porte des déductions, une quantité saisie ou des retraits : retirez-les d’abord pour modifier son contour.",
      );
    }
    attested = await assertAttestedRoomOutlineSheet(context, jobId, loaded, errors);
    geometry = { ...buildRoomOutlineGeometry(outline, areaM2, loaded.pageReading), polygon_m: outline.flat(), area_m2: areaM2 };
  }

  const now = new Date().toISOString();
  const designationChanged = designation !== target.item.designation;
  // The evidence line is rebuilt only when what it states changes: a rename leaves an evidence the review edited alone.
  const labelsChanged = finishTag !== storedText(target.metadata.finish_tag) || note !== storedText(target.metadata.note);
  const evidence = labelsChanged ? roomOutlineEvidence(finishTag, note) : target.item.evidence;
  const metadata: Record<string, Json> = { ...target.metadata };
  delete metadata.finish_tag;
  delete metadata.note;
  if (finishTag) metadata.finish_tag = finishTag;
  if (note) metadata.note = note;
  if (designationChanged || outline) {
    // A new outline is a new measure: its inputs are rebuilt as the save builds them. A rename only moves the room's
    // name and keeps what the stored inputs already hold.
    const storedInputs = outline ? null : readRuleInputs(target.metadata);
    const ruleInputs = storedInputs
      ? writableRuleInputs({ ...storedInputs, room: designation.trim() })
      : roomOutlineRuleInputs(designation, geometry.area_m2);
    if (ruleInputs) metadata.rule_inputs = ruleInputs as unknown as Json;
    else delete metadata.rule_inputs;
  }
  if (attested) {
    metadata.source_hash = attested.sourceHash;
    metadata.dossier_stamp = attested.stamp;
  }
  Object.assign(metadata, editMarkers(command, target.digest, userId, now));

  // A signed-in client's content edit withdraws the line's acceptance in the database itself
  // (enforce_authenticated_takeoff_item_fields); the service role is not subject to it, so it does the same here.
  const quantityChanged = outline !== null && geometry.area_m2 !== Number(target.item.quantity);
  const withdrawsAcceptance = target.item.is_verified
    && (designationChanged || quantityChanged || evidence !== target.item.evidence);

  const updatedAt = await writeRoomOutlineItem(context, jobId, loaded, target.itemId, command.expected_updated_at, {
    designation,
    ...(outline ? { quantity: geometry.area_m2 } : {}),
    ...(labelsChanged ? { evidence } : {}),
    metadata,
    ...(withdrawsAcceptance
      ? { is_verified: false, verified_at: null, verified_by: null, verification_justification: null }
      : {}),
    rules_stale: true,
    rules_stale_at: now,
  }, errors);
  if (outline) await writeRoomOutlineGeometry(context, jobId, loaded, target.itemId, geometry);
  await recomputeAfterEdit(loaded, tenantId, jobId, "room_outline_updated");

  return updatedAnswer(command, loaded, target, { designation, finishTag, note, geometry, updatedAt, replayed: false });
}

/**
 * A removal is an exclusion with a reason: the row and its geometry stay as the trace, and the outline is free again
 * for a later batch proposal (excluded surfaces are not existing surfaces). The service role only records the intent;
 * the exclusion itself goes through the review's save (row-level security, its locks, the audited decision).
 */
export async function removeRoomOutline(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  loaded: EditableRoomOutlineSheet,
  command: RemoveCommand,
) {
  const { tenantId, userId } = context;
  const errors = roomOutlineErrors(jobId);
  const target = await readRoomOutlineTarget(context, jobId, loaded, command, errors);
  const answer = (updatedAt: string) => ({
    action: "removed" as const,
    item_id: target.item.id,
    page_id: command.page_id,
    updated_at: updatedAt,
    replayed: target.replayed,
  });
  if (target.replayed && target.item.is_excluded) return answer(target.item.updated_at);

  // A replay whose exclusion did not land completes it from the token the recorded intent left.
  const expectedUpdatedAt = target.replayed
    ? target.item.updated_at
    : await writeRoomOutlineItem(context, jobId, loaded, target.itemId, command.expected_updated_at, {
      metadata: { ...target.metadata, ...editMarkers(command, target.digest, userId, new Date().toISOString()) },
    }, errors);

  const excluded = await updateTakeoffItemWithExpectedTimestamp({
    supabase: context.supabase,
    tenantId,
    jobId,
    itemId: target.itemId,
    expectedUpdatedAt,
    updatePayload: {
      is_excluded: true,
      exclusion_reason: command.reason ?? DEFAULT_REMOVAL_REASON,
      updated_at: new Date().toISOString(),
    },
  });
  if (!excluded.success) throw errors.conflict(excluded.error);
  await recomputeAfterEdit(loaded, tenantId, jobId, "room_outline_removed");
  return answer(excluded.item.updated_at);
}
