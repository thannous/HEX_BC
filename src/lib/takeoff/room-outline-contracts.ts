import { z } from "zod";

import { surfacePointSchema, type SurfacePoint } from "@/lib/takeoff/surface-deduction-contracts";
import { VectorItemGeometrySchema } from "@/lib/takeoff/vectors/persistence";

export const ROOM_OUTLINE_LIMITS = {
  vertices: 96,
  designation: 200,
  finishTag: 80,
  note: 500,
  proposalsPerPage: 200,
  /** Ceiling of the draft rooms one batch detection returns for a sheet. */
  batchCandidates: 80,
} as const;

export const roomOutlinePointSchema = surfacePointSchema;
export type RoomOutlinePoint = SurfacePoint;

export const roomOutlinePolygonSchema = z
  .array(roomOutlinePointSchema)
  .min(3)
  .max(ROOM_OUTLINE_LIMITS.vertices);

export const roomOutlineOverlapSchema = z.strictObject({
  item_id: z.uuid(),
  designation: z.string(),
  overlap_m2: z.number().positive(),
});
export type RoomOutlineOverlap = z.infer<typeof roomOutlineOverlapSchema>;

const designationSchema = z.string().trim().min(1).max(ROOM_OUTLINE_LIMITS.designation);
const finishTagSchema = z.string().trim().min(1).max(ROOM_OUTLINE_LIMITS.finishTag);
const noteSchema = z.string().trim().min(1).max(ROOM_OUTLINE_LIMITS.note);
/**
 * The saved line's `updated_at` as the client read it: Postgres serves microseconds, and the database compares it
 * exactly, so it is checked as an offset timestamp of any precision and never rounded.
 */
const expectedUpdatedAtSchema = z.iso.datetime({ offset: true });

export const roomOutlineCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("propose"),
    page_id: z.uuid(),
    point: roomOutlinePointSchema.optional(),
    outline: roomOutlinePolygonSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("save"),
    page_id: z.uuid(),
    intent: z.uuid(),
    designation: designationSchema,
    finish_tag: finishTagSchema.nullable().optional(),
    note: noteSchema.nullable().optional(),
    outline: roomOutlinePolygonSchema,
  }),
  z.strictObject({
    action: z.literal("propose_batch"),
    page_id: z.uuid(),
    limit: z.number().int().min(1).max(ROOM_OUTLINE_LIMITS.batchCandidates).optional(),
  }),
  /*
   * Edits a saved room. `intent` makes it replayable: the same intent with the same command completes what an
   * interrupted attempt left undone and answers `replayed: true`; the same intent with another command is refused. A
   * replay that arrives after a later edit recorded another intent is no longer recognised: it is checked against its
   * `expected_updated_at` like a new edit, and refused because the room changed since that read.
   */
  z
    .strictObject({
      action: z.literal("update"),
      page_id: z.uuid(),
      item_id: z.uuid(),
      intent: z.uuid(),
      expected_updated_at: expectedUpdatedAtSchema,
      designation: designationSchema.optional(),
      finish_tag: finishTagSchema.nullable().optional(),
      note: noteSchema.nullable().optional(),
      outline: roomOutlinePolygonSchema.optional(),
    })
    .refine(
      (command) =>
        command.designation !== undefined
        || command.finish_tag !== undefined
        || command.note !== undefined
        || command.outline !== undefined,
      { message: "Indiquez au moins une modification : désignation, repère, note ou contour." },
    ),
  /*
   * Removes (excludes) a saved room. `intent` identifies the client's gesture; the server does not record it, since a
   * removal is idempotent by its state: a room already excluded answers `replayed: true` without writing, whatever
   * excluded it, and an included one is excluded only if it still holds `expected_updated_at`.
   */
  z.strictObject({
    action: z.literal("remove"),
    page_id: z.uuid(),
    item_id: z.uuid(),
    intent: z.uuid(),
    expected_updated_at: expectedUpdatedAtSchema,
    reason: noteSchema.optional(),
  }),
]);
export type RoomOutlineCommand = z.infer<typeof roomOutlineCommandSchema>;

/** One draft room of a batch detection: nothing is saved until the estimator validates it like a single proposal. */
export const roomOutlineBatchCandidateSchema = z.strictObject({
  outline: roomOutlinePolygonSchema,
  area_m2: z.number().positive(),
  designation: z.string().nullable(),
  finish_tag: z.string().nullable(),
  overlaps: z.array(roomOutlineOverlapSchema),
  overlap_m2: z.number().nonnegative(),
});

export const roomOutlineResponseSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("propose"),
    outline: roomOutlinePolygonSchema.nullable(),
    area_m2: z.number().positive().nullable(),
    overlaps: z.array(roomOutlineOverlapSchema),
    overlap_m2: z.number().nonnegative(),
  }),
  z.strictObject({
    action: z.literal("saved"),
    item_id: z.uuid(),
    page_id: z.uuid(),
    designation: z.string(),
    finish_tag: z.string().nullable(),
    area_m2: z.number().positive(),
    geometry: VectorItemGeometrySchema,
    overlaps: z.array(roomOutlineOverlapSchema),
    overlap_m2: z.number().nonnegative(),
    replayed: z.boolean(),
  }),
  z.strictObject({
    action: z.literal("propose_batch"),
    candidates: z.array(roomOutlineBatchCandidateSchema).max(ROOM_OUTLINE_LIMITS.batchCandidates),
    total: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }),
  z.strictObject({
    action: z.literal("updated"),
    item_id: z.uuid(),
    page_id: z.uuid(),
    designation: z.string(),
    finish_tag: z.string().nullable(),
    note: z.string().nullable(),
    area_m2: z.number().positive(),
    geometry: VectorItemGeometrySchema,
    overlaps: z.array(roomOutlineOverlapSchema),
    overlap_m2: z.number().nonnegative(),
    updated_at: z.string(),
    replayed: z.boolean(),
  }),
  z.strictObject({
    action: z.literal("removed"),
    item_id: z.uuid(),
    page_id: z.uuid(),
    updated_at: z.string(),
    replayed: z.boolean(),
  }),
]);
export type RoomOutlineResponse = z.infer<typeof roomOutlineResponseSchema>;
