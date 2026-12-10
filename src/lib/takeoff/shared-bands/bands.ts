import { z } from "zod";

import { planTracePointSchema, type PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { PlanTracesView } from "@/lib/takeoff/plan-traces/api-contracts";
import type { PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { formatHandQuantity, HAND_MEASURE_UNIT, type HandMeasure } from "@/lib/takeoff/plan-traces/hand-measures";
import type { PlanTraceSum } from "@/lib/takeoff/plan-traces/values";
import { plural } from "@/lib/text/plural";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";

import { outlinesMeet, pointInAnyOutline, polylineInRegion, polylineInside, surfaceInside, type BandOutline } from "./geometry";

/**
 * A shared band (« bande commune »): the part of a building that two sheets of the same level both draw (Z1 and Z2 cover
 * the level with a strip drawn on both). Adding what each sheet measures counts that strip twice, so the metreur says,
 * once, which of the two sheets counts it; on the other one, what falls inside the band is left out of the poste's total
 * and said, never deleted.
 *
 * A band has two sides, one per sheet: the sheet it was declared on (its outline drawn there) and the other one, named by
 * the metreur, whose outline is drawn when they place it on that sheet (the two sheets do not share coordinates: each
 * draws the strip where its own layout puts it). A sheet is one page of one exact copy of a plan: the digest of the
 * plan's bytes and the page, as a tracé's page is (plan-traces/contracts.ts).
 */

export const SHARED_BAND_LIMITS = { bands: 200, outlinePoints: 200, name: 60 } as const;

/** One page of one exact copy of a plan. */
export const sharedBandSheetKey = (planContentSha256: string, page: number) => `${planContentSha256.toLowerCase()}#${page}`;

const nameSchema = z.string().trim().min(1).max(SHARED_BAND_LIMITS.name);
const keySchema = z.string().regex(/^[0-9a-f]{64}#[1-9][0-9]{0,5}$/);
const outlineSchema = z.array(planTracePointSchema).min(3).max(SHARED_BAND_LIMITS.outlinePoints);

const sideSchema = z.strictObject({
  /** The sheet as the metreur names it (« Z1 »). */
  name: nameSchema,
  /** The sheet, once the band is drawn on it; null while the band is only named there. */
  key: keySchema.nullable(),
  outline: outlineSchema.nullable(),
}).refine((side) => (side.key === null) === (side.outline === null), { message: "Une feuille de la bande a un contour sans page." });

export const sharedBandSchema = z.strictObject({
  id: z.string().uuid(),
  /** [the sheet it was declared on, the other sheet of the level]. */
  sides: z.tuple([sideSchema.refine((side) => side.key !== null), sideSchema]),
  /** The side whose sheet counts the band: its tracés inside it stay in the total. */
  counted: z.union([z.literal(0), z.literal(1)]),
  createdAt: z.string().datetime(),
}).refine((band) => band.sides[0].key !== band.sides[1].key, { message: "Une bande commune relie deux feuilles différentes." });
export type SharedBand = z.infer<typeof sharedBandSchema>;
export type SharedBandSide = SharedBand["sides"][number];

export const sharedBandsStateSchema = z.strictObject({
  version: z.literal(1),
  bands: z.array(sharedBandSchema).max(SHARED_BAND_LIMITS.bands),
  /** The short name the metreur gave each sheet (« Z2 »), proposed again when they declare a band there. */
  sheetNames: z.record(keySchema, nameSchema),
});
export type SharedBandsState = z.infer<typeof sharedBandsStateSchema>;
export const EMPTY_SHARED_BANDS: SharedBandsState = { version: 1, bands: [], sheetNames: {} };

/** « Bande commune avec Z1 : comptée sur Z1 », « Bande commune avec Z1 : comptée ici ». */
export const sharedBandLabel = (other: string, countedHere: boolean) =>
  `Bande commune avec ${other} : comptée ${countedHere ? "ici" : `sur ${other}`}`;

/** A band as one sheet shows it: its outline there, the other sheet's name, and whether this sheet counts it. */
export type SharedBandHere = { band: SharedBand; side: 0 | 1; outline: PlanTracePoint[]; other: string; countedHere: boolean; label: string };

export function sharedBandsHere(bands: readonly SharedBand[], key: string): SharedBandHere[] {
  return bands.flatMap((band) => band.sides.flatMap((side, index) => {
    if (side.key !== key || !side.outline) return [];
    const at = index as 0 | 1;
    const other = band.sides[at === 0 ? 1 : 0].name;
    const countedHere = band.counted === at;
    return [{ band, side: at, outline: side.outline, other, countedHere, label: sharedBandLabel(other, countedHere) }];
  }));
}

/** The bands declared on another sheet and not drawn on any other one yet: each may be drawn on this sheet. */
export const sharedBandsToPlace = (bands: readonly SharedBand[], key: string) =>
  bands.filter((band) => band.sides[1].key === null && band.sides[0].key !== key);

/** « Bande de Z2 avec Z1, comptée sur Z2 », as a band still to place is offered. */
export const sharedBandToPlaceLabel = (band: SharedBand) =>
  `Bande de ${band.sides[0].name} avec ${band.sides[1].name}, comptée sur ${band.sides[band.counted].name}`;

/** The outlines this sheet leaves out of its totals, with the name of the sheet that counts each. */
export type SharedBandExclusionZone = { outline: BandOutline; countedOn: string };

export const exclusionZones = (bands: readonly SharedBand[], key: string): SharedBandExclusionZone[] =>
  sharedBandsHere(bands, key).flatMap((here) => (here.countedHere ? [] : [{ outline: here.outline, countedOn: here.other }]));

/** A zone as an entry computed under it names it (item-table-contracts.ts, itemTracesSeen): its outline and the sheet. */
export const sharedBandExclusionZoneSchema = z.strictObject({ outline: outlineSchema, countedOn: nameSchema });

/** « Z1 », « Z1 et Z3 », « Z1, Z3 et Z4 »; beyond three, « Z1, Z3 et 2 autres », so a note keeps room for its figure. */
export function joinNames(names: readonly string[]) {
  const unique = [...new Set(names)];
  if (unique.length > 3) return `${unique.slice(0, 2).join(", ")} et ${unique.length - 2} autres`;
  return unique.length <= 1 ? unique[0] ?? "" : `${unique.slice(0, -1).join(", ")} et ${unique.at(-1)}`;
}

/** An entry's note holds 500 characters (the entry's own limit). */
export const ENTRY_NOTE_LIMIT = 500;

/**
 * The note an entry is opened with, the bands' sentence after it: the sentence is always kept, as the only record of why
 * the quantity is less than what was measured (the bands live in this browser only); the note before it is shortened,
 * with « … », when both pass the entry's limit.
 */
export function noteWithBandSentence(note: string, sentence: string) {
  const tail = `${sentence}.`;
  if (note.length + 1 + tail.length <= ENTRY_NOTE_LIMIT) return `${note} ${tail}`;
  const room = ENTRY_NOTE_LIMIT - tail.length - 2;
  return room > 0 ? `${note.slice(0, room).trimEnd()}… ${tail}` : tail.slice(0, ENTRY_NOTE_LIMIT);
}

/** A tracé of a poste on a page, with its value as the reader derived it (a value refused carries none). */
export type BandedTrace = {
  id: string;
  page: number;
  kind: HandMeasure;
  points: readonly PlanTracePoint[];
  value: number | null;
};

/**
 * What the bands leave out of a poste's total of one measure on a plan: for each tracé of that measure with a value on
 * a page the bands of a sheet cover, the share of its length (or of its area) inside them, at the tracé's own value.
 * A surface that meets a band whose outline is not convex is not cut: it is counted whole and said (`flagged`).
 */
export type SharedBandExclusion = {
  measure: HandMeasure;
  /** In metres or square metres. */
  excluded: number;
  /** Each tracé cut, with what it leaves out. */
  traces: Array<{ id: string; page: number; excluded: number }>;
  /** Surfaces that meet a band and could not be cut: counted whole. */
  flagged: number;
  countedOn: string[];
  planAreaCut?: true;
  planAreaSurface?: true;
};

export function sharedBandExclusion(input: {
  measure: HandMeasure;
  traces: readonly BandedTrace[];
  /** The outlines each page leaves out, and its size in points. */
  pages: ReadonlyMap<number, { zones: readonly SharedBandExclusionZone[]; size: PlanPageSize; areas?: readonly TakeoffPlanArea[] }>;
}): SharedBandExclusion | null {
  let excluded = 0, flagged = 0;
  let planAreaCut = false, planAreaSurface = false;
  const cut: SharedBandExclusion["traces"] = [];
  const countedOn = new Set<string>();
  for (const trace of input.traces) {
    const page = input.pages.get(trace.page);
    if (trace.kind !== input.measure || trace.value === null || !page || (!page.zones.length && !page.areas?.length)) continue;
    const outlines = page.zones.map((zone) => zone.outline);
    let share: number | "flagged";
    if (trace.kind === "length" && page.areas?.length) {
      const included = page.areas.filter((area) => area.mode === "include").map((area) => area.outline);
      const excluded = page.areas.filter((area) => area.mode === "exclude").map((area) => area.outline);
      const kept = polylineInRegion(trace.points, included, [...excluded, ...outlines], page.size);
      share = kept.total > 0 ? Math.max(0, 1 - kept.inside / kept.total) : 0;
      planAreaCut ||= share > lengthShare(trace.points, outlines, page.size) + 1e-9;
    } else if (trace.kind === "surface" && page.areas?.length) {
      planAreaSurface = true;
      share = "flagged";
    } else {
      share = trace.kind === "length" ? lengthShare(trace.points, outlines, page.size) : surfaceShare(trace.points, outlines, page.size);
    }
    if (share !== "flagged" && !(share > 0)) continue;
    // Only the bands the tracé itself meets are named: another band of the page says nothing of this quantity.
    for (const zone of page.zones) {
      const meets = trace.kind === "length" ? polylineInside(trace.points, [zone.outline], page.size).inside > 0 : outlinesMeet(trace.points, zone.outline);
      if (meets) countedOn.add(zone.countedOn);
    }
    if (share === "flagged") {
      flagged += 1;
      continue;
    }
    const part = trace.value * share;
    excluded += part;
    cut.push({ id: trace.id, page: trace.page, excluded: part });
  }
  return cut.length || flagged ? { measure: input.measure, excluded, traces: cut, flagged, countedOn: [...countedOn],
    ...(planAreaCut && { planAreaCut: true }), ...(planAreaSurface && { planAreaSurface: true }) } : null;
}

function lengthShare(points: readonly PlanTracePoint[], outlines: readonly BandOutline[], size: PlanPageSize) {
  const { inside, total } = polylineInside(points, outlines, size);
  return total > 0 ? Math.min(1, inside / total) : 0;
}

function surfaceShare(points: readonly PlanTracePoint[], outlines: readonly BandOutline[], size: PlanPageSize): number | "flagged" {
  const { inside, total, exact, meets } = surfaceInside(points, outlines, size);
  if (!meets) return 0;
  if (!exact) return "flagged";
  return total > 0 ? Math.min(1, inside / total) : 0;
}

/**
 * What the bands leave out of a poste's total of one measure on a view of a copy, and the total less it: what the hand
 * measures' total, « Retenir » and « Tracer puis choisir » show, and what the server reads again under the zones an entry
 * names (`zonesOf`; null without bands).
 */
export function viewBandExclusion(view: PlanTracesView | null, itemId: string, measure: HandMeasure, total: PlanTraceSum | null,
  zonesOf: ((page: number) => readonly SharedBandExclusionZone[]) | null, areas?: readonly TakeoffPlanArea[]):
  { total: PlanTraceSum | null; excluded: SharedBandExclusion | null } {
  if (!view || (!zonesOf && !areas?.length) || !total || "refused" in total) return { total, excluded: null };
  const pages = new Map(view.pages.map((page) => [page.page, { zones: zonesOf?.(page.page) ?? [], size: page.size,
    areas: areas?.filter((area) => area.page === page.page && area.source_sha256 === view.planContentSha256) }]));
  const excluded = sharedBandExclusion({ measure, pages, traces: view.pages.flatMap((page) => page.traces
    .filter((trace) => trace.itemId === itemId)
    .map((trace) => ({ id: trace.id, page: page.page, kind: trace.kind, points: trace.points,
      value: "refused" in trace.value ? null : trace.value.measure === "length" ? trace.value.metres : trace.value.squareMetres }))) });
  if (!excluded) return { total, excluded: null };
  return { total: { ...total, total: Math.max(0, total.total - excluded.excluded) }, excluded };
}

/** « 12,40 m exclus : bande commune comptée sur Z1 ». */
export function exclusionSentence(exclusion: Pick<SharedBandExclusion, "excluded" | "measure" | "countedOn" | "planAreaCut">) {
  if (exclusion.planAreaCut) {
    return `${formatHandQuantity(exclusion.excluded, HAND_MEASURE_UNIT[exclusion.measure])} écartés selon le périmètre confirmé`
      + (exclusion.countedOn.length ? ` et les bandes communes comptées sur ${joinNames(exclusion.countedOn)}` : "");
  }
  return `${formatHandQuantity(exclusion.excluded, HAND_MEASURE_UNIT[exclusion.measure])} exclus : bande commune comptée sur ${joinNames(exclusion.countedOn)}`;
}

/**
 * Why « Retenir » is refused while a surface meets a band its part in which cannot be told exactly (a band with a re-entrant
 * angle, or more bands over it than SURFACE_BANDS_EXACT_LIMIT): no total is offered that might count the band twice.
 */
export const flaggedSentence = (count: number) =>
  `${plural(count, "surface touche", "surfaces touchent")} une bande commune à angle rentrant ou trop de bandes à la fois : `
  + `${count > 1 ? "leur" : "sa"} part dans la bande ne se calcule pas exactement. Retracez la bande sans angle rentrant avant de retenir.`;

/** The marks (counted pieces, symbols) of a page inside the bands this sheet does not count. */
export function marksInBands<T extends { x: number; y: number }>(marks: readonly T[], zones: readonly SharedBandExclusionZone[]): T[] {
  if (!zones.length) return [];
  const outlines = zones.map((zone) => zone.outline);
  return marks.filter((mark) => pointInAnyOutline(mark, outlines));
}

/** The zones a vector run's segments pass through, in the order of the zones. */
export function zonesCrossedBySegments(segments: ReadonlyArray<{ x0: number; y0: number; x1: number; y1: number }>,
  zones: readonly SharedBandExclusionZone[], size: PlanPageSize) {
  return zones.filter((zone) => segments.some((segment) =>
    polylineInside([{ x: segment.x0, y: segment.y0 }, { x: segment.x1, y: segment.y1 }], [zone.outline], size).inside > 0));
}

/**
 * The share of a vector run inside the bands, its segments normalised on the page as a tracé's points: what the
 * automatic reading's length leaves out on a sheet that does not count the band. Each segment is taken on its own.
 */
export function segmentsShareInBands(segments: ReadonlyArray<{ x0: number; y0: number; x1: number; y1: number }>,
  zones: readonly SharedBandExclusionZone[], size: PlanPageSize) {
  if (!zones.length || !segments.length) return 0;
  const outlines = zones.map((zone) => zone.outline);
  let inside = 0, total = 0;
  for (const segment of segments) {
    const measured = polylineInside([{ x: segment.x0, y: segment.y0 }, { x: segment.x1, y: segment.y1 }], outlines, size);
    inside += measured.inside;
    total += measured.total;
  }
  return total > 0 ? Math.min(1, inside / total) : 0;
}
