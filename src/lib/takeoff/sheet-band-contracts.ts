import { z } from "zod";

/**
 * The common band of two sheets of one level for a poste (sheet-band.ts): GET and POST
 * /api/affaires/{projectId}/takeoff/sheet-bands. The server finds each band at each read from the registration of the
 * sheets an analysis read for the poste; only the member's word is stored (decide_takeoff_sheet_band,
 * separate_takeoff_band_marks).
 */

const uuid = z.string().uuid();
const sha = z.string().regex(/^[0-9a-f]{64}$/);
const page = z.number().int().min(1).max(100_000);
const finite = z.number().finite();
const share = z.number().min(0).max(1);
const box = z.tuple([finite, finite, finite, finite]);

export const SHEET_BAND_STATES = ["automatic", "confirmed", "to_confirm", "to_confirm_again", "rejected", "none"] as const;

export const sheetBandSheetSchema = z.object({
  planLogicalId: uuid,
  planContentSha256: sha,
  page,
  name: z.string(),
  zone: z.string().nullable(),
  jobId: uuid,
  answerId: uuid,
  /** Marks retained for the poste on this sheet. */
  retained: z.number().int().min(0),
}).strict();

const markAt = z.object({ markId: uuid, x: share, y: share }).strict();

export const sheetBandLevelSchema = z.object({
  level: z.string(),
  /** « Z1/Z2 »: the sheets by their zones, else by their names. */
  label: z.string(),
  first: sheetBandSheetSchema,
  second: sheetBandSheetSchema,
  status: z.enum(["registered", "proposed", "same_view", "unregistered"]),
  state: z.enum(SHEET_BAND_STATES),
  /** What brings the second sheet's metres onto the first's; null without a band. */
  translation: z.object({ dx: finite, dy: finite }).strict().nullable(),
  /** The band in the first sheet's metres; null without a band. */
  band: box.nullable(),
  /** Its width across the two views, in metres of the building. */
  width_m: finite.nullable(),
  /** The band as each sheet shows it, in shares of its visible page. */
  shown: z.object({ first: box.nullable(), second: box.nullable() }).strict().nullable(),
  /** The doublons de bande of the poste: a retained mark of each sheet on one object (or kept apart: `distinct`). */
  pairs: z.array(z.object({ first: markAt, second: markAt, distance_m: finite, distinct: z.boolean() }).strict()),
  retained: z.number().int().min(0),
  /** Counted once: only while the band counts (automatic or confirmed). */
  duplicates: z.number().int().min(0),
  counted: z.number().int().min(0),
  sentence: z.string().nullable(),
}).strict();

export const sheetBandsViewSchema = z.object({
  canEdit: z.boolean(),
  levels: z.array(sheetBandLevelSchema),
}).strict();

export type SheetBandsView = z.infer<typeof sheetBandsViewSchema>;
export type SheetBandLevel = z.infer<typeof sheetBandLevelSchema>;
export type SheetBandSheet = z.infer<typeof sheetBandSheetSchema>;

export const sheetBandsQuerySchema = z.object({ poste: uuid, lecture: uuid }).strict();

const sheetRef = z.object({ planLogicalId: uuid, planContentSha256: sha, page }).strict();

export const sheetBandCommandSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("band"),
    first: sheetRef,
    second: sheetRef,
    decision: z.enum(["confirmed", "rejected", "cleared"]),
    translation: z.object({ dx: finite, dy: finite }).strict().nullable(),
    band: box.nullable(),
  }).strict().refine((command) => command.decision === "cleared" || (command.translation !== null && command.band !== null),
    { message: "Une décision sur la bande nomme sa translation et sa bande." }),
  z.object({ kind: z.literal("distinct"), markId: uuid, otherMarkId: uuid, distinct: z.boolean() }).strict()
    .refine((command) => command.markId !== command.otherMarkId, { message: "Deux repères différents sont attendus." }),
]);

export type SheetBandCommand = z.infer<typeof sheetBandCommandSchema>;

export const sheetBandCommandResultSchema = z.object({ done: z.literal(true) }).strict();

export const SHEET_BAND_REFUSALS = {
  TAKEOFF_SHEET_BAND_FORBIDDEN: "Seul un opérateur du métré de l’affaire décide de la bande commune.",
  TAKEOFF_SHEET_BAND_NOT_FOUND: "Ces feuilles ou ces repères ne sont pas ceux d’une lecture de cette affaire.",
  TAKEOFF_SHEET_BAND_INVALID: "Décision illisible sur la bande commune.",
} as const;
