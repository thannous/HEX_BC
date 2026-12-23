import { z } from "zod";
import { fromFrame, onPage, type Frame, type Point } from "./frame";

export const pageIdentity = z.strictObject({
  source_kind: z.enum(["intake_document", "plan_file"]),
  source_id: z.uuid(),
  content_hash: z.string().regex(/^[a-f0-9]{64}$/),
  page: z.int().positive(),
});
const expectation = z.strictObject({ id: z.uuid(), revision: z.int().positive() });
export const proposalRequest = z.strictObject({
  building: z.string().max(120),
  reference: pageIdentity,
  page: pageIdentity,
  support: expectation,
  expect: expectation.nullable(),
  stack_revision: z.int().positive(),
});
export const sheetReading = z.object({
  width: z.number().positive(),
  height: z.number().positive(),
  denominator: z.number().positive().nullable(),
  scale_source: z.string().nullable(),
  seal: z
    .string()
    .regex(/^\d{13}\.[0-9a-f]{64}$/)
    .nullable(),
});
export type Reading = z.infer<typeof sheetReading>;
export const sheetReadings = z.object({ page: sheetReading.nullable(), reference: sheetReading.nullable() });
export type SheetReadings = z.infer<typeof sheetReadings>;
export const proposalResult = z.discriminatedUnion("status", [
  z.object({ status: z.literal("presumed"), readings: sheetReadings }),
  z.object({ status: z.literal("unregistered"), reason: z.string(), readings: sheetReadings }),
  z.object({ status: z.literal("manual"), reason: z.string(), readings: sheetReadings }),
]);
/** The tronçons a confirmed riser adds to its vertical. */
export const riserHeightsRequest = z
  .array(
    z.strictObject({
      nature: z.string().max(8),
      number: z.string().max(6),
      material: z.string().max(60).nullable(),
      diameter: z.string().max(20).nullable(),
      runs: z
        .array(
          z.strictObject({ bottom: z.uuid(), top: z.uuid().nullable(), typed_height_m: z.number().positive().nullable() }),
        )
        .min(1),
    }),
  )
  .max(400);
export type RiserHeights = z.infer<typeof riserHeightsRequest>[number];
export type Page = z.infer<typeof pageIdentity>;
export type Stamp = z.infer<typeof expectation>;
export const identity = ({ source_kind, source_id, content_hash, page }: Page): Page => ({
  source_kind,
  source_id,
  content_hash,
  page,
});
export const pageKey = (p: Page) => [p.source_kind, p.source_id, p.content_hash, p.page].join("/");
export const stamp = ({ id, revision }: Stamp): Stamp => ({ id, revision });
export type Plan = Page & { document_name: string; zone: string | null; file_id: string | null };
export type Level = { id: string; building: string; level: string; rank: number; plans: Plan[] };
export type Vertical = {
  id: string;
  name: string;
  shaft: number | null;
  buildings: string[];
  intervals: [number, number][];
};
export type Calage = Page &
  Stamp &
  Frame & {
    building: string;
    role: "reference" | "aligned";
    status: "presumed" | "validated";
    method: "reference" | "two_marks" | "registration";
    linked: boolean;
    review: boolean;
    page_width_pt: number;
    page_height_pt: number;
    frame_denominator: number | null;
    evidence: { support?: Stamp; lines?: number; texts?: number; residual_m?: number; page_denominator?: number };
  };
export type Mark = Stamp &
  Point & {
    placed_on?: Page & { calage?: Stamp; point?: Point };
    frame_id: string;
    vertical_id: string;
    level_id: string;
    replace: boolean;
    review: boolean;
  };
export type Reset = { calages: number; marks: number; fingerprint: string };
export type Reperage = {
  levels: Level[];
  verticals: Vertical[];
  calages: Calage[];
  marks: Mark[];
  can_write: boolean;
  resets: Record<string, Reset>;
  stack_revision: number;
  register_revision: number;
};
export const sheetSize = (c: Calage) => ({ width: c.page_width_pt, height: c.page_height_pt });
export const crosses = (v: Vertical, l: Level) =>
  v.buildings.includes(l.building) && v.intervals.some(([lo, hi]) => lo <= l.rank && l.rank <= hi);
export const calageOf = (data: Reperage, l: Level, p: Page) =>
  data.calages.find((c) => c.building === l.building && c.linked && pageKey(c) === pageKey(p));
export const referenceOf = (data: Reperage, building: string) =>
  data.calages.find((c) => c.building === building && c.role === "reference");
export type Proposal = { vertical: Vertical; source: Mark; point: Point; ambiguous: boolean };
export function candidates(data: Reperage, level: Level, calage: Calage): Proposal[] {
  if (calage.status !== "validated") return [];
  const frame = referenceOf(data, level.building);
  const sourceLevels = new Set(
    data.levels
      .filter((l) => l.building === level.building && l.plans.some((p) => calageOf(data, l, p)?.status === "validated"))
      .map((l) => l.id),
  );
  return data.verticals.flatMap((vertical) => {
    if (!crosses(vertical, level) || data.marks.some((m) => m.vertical_id === vertical.id && m.level_id === level.id))
      return [];
    const marks = data.marks.filter(
      (m) => m.vertical_id === vertical.id && !m.replace && m.frame_id === frame?.id && sourceLevels.has(m.level_id),
    );
    // Compare every source before clipping. A divergent position outside this sheet still needs a choice.
    const positions = new Map<string, Mark>();
    for (const mark of marks.sort((a, b) => a.level_id.localeCompare(b.level_id)))
      positions.set([mark.x, mark.y].join(","), mark);
    return [...positions.values()]
      .map((source) => ({
        vertical,
        source,
        ambiguous: positions.size > 1,
        point: fromFrame(source, sheetSize(calage), calage),
      }))
      .filter(({ point }) => onPage(point));
  });
}
