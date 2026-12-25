import { zoneCheck, type ZoneSheet } from "../sheet-zones";
import { groupsToReview, isMeasuredNetwork, type GroupClass } from "./classify";
import type { VectorPageExtraction, VectorText } from "./extraction";
import { boxArea, boxContains, boxesOverlap, pointScaleZone as zoneAt, polylineLength, segmentScaleZone as segmentZone, textCentre, type Box, type SegmentGrid } from "./geometry";
import type { LabelBlock } from "./labels";
import type { PageLegend } from "./legend";
import { drawingFrames, measureNetworks, type NetworkMeasure } from "./measure";
import { buildPageModel, type PageModel } from "./page-model";
import { cartoucheScale, CROSSING_PREVIEW_LIMIT, findCotes, OUTSIDE_REVIEWED_FRAMES, reviewedZoneTitle, SCALE_ZONE_LIMIT, type PageScale, type ScaleZone } from "./scale";
import { readRoomSurfaces, type RoomSurface } from "./surfaces";

export const DETAIL_TITLE = /^\s*(?:d[ée]tail|agrandissement|enlarged\s+(?:view|plan))\b/iu;

function readZones(model: PageModel, classes: readonly GroupClass[], index: SegmentGrid): ScaleZone[] | null {
  const { texts } = model.extraction;
  const titles = texts.filter(text => DETAIL_TITLE.test(text.str));
  if (!titles.length || titles.length >= SCALE_ZONE_LIMIT) return null;
  const rectangles = drawingFrames(model, classes, true).sort((a, b) => boxArea(a) - boxArea(b));
  const details: { frame: Box; title: string }[] = [];
  for (const title of titles) {
    const frame = rectangles.find(box => boxContains(box, textCentre(title)));
    if (!frame) continue;
    const named = cartoucheScale(texts.filter(text => boxContains(frame, textCentre(text))));
    if (!named.scale?.labelled) continue;
    if (details.some(detail => boxesOverlap(detail.frame, frame))) return null;
    details.push({ frame, title: title.str.split(/\s*(?:[·|]|[ée]chelle\b|\bscale\b)/iu)[0].trim().slice(0, 120) || "Détail" });
  }
  if (!details.length) return null;
  const frames = details.map(detail => detail.frame);
  const localTexts: VectorText[][] = Array.from({ length: frames.length + 1 }, () => []);
  for (const text of texts) localTexts[zoneAt(frames, textCentre(text))].push(text);
  const zones: ScaleZone[] = [];
  for (const [i, regionTexts] of localTexts.entries()) {
    const { scale, multipleScales } = cartoucheScale(regionTexts);
    if (!scale?.labelled || multipleScales) return null;
    const cotes = findCotes(regionTexts, index, scale.denominator, ([a, b]) =>
      segmentZone(frames, { x0: a.x, y0: a.y, x1: b.x, y1: b.y }) === i);
    const status = cotes.some(cote => !cote.consistent) ? "dimension_mismatch" : cotes.length ? "verified" : "no_dimension";
    zones.push({ title: i === 0 ? "Plan d’ensemble" : details[i - 1].title,
      bounds_pt: i === 0 ? null : frames[i - 1], denominator: scale.denominator, status,
      cotes: cotes.map(({ text, value_m, measured_m, consistent }) => ({ text, value_m, measured_m, consistent })) });
  }
  return new Set(zones.map(zone => zone.denominator)).size > 1 ? zones : null;
}

/** Reviewed rectangles are exclusive. The uncovered paper is never a measured main view. */
export function reviewedScaleZones(sheet: ZoneSheet, extraction: VectorPageExtraction, index: SegmentGrid): ScaleZone[] {
  const outside: ScaleZone = { title: OUTSIDE_REVIEWED_FRAMES, bounds_pt: null, denominator: 1, status: "no_dimension", cotes: [] };
  if (sheet.page !== extraction.page || Math.abs(sheet.width - extraction.width) > .02 ||
    Math.abs(sheet.height - extraction.height) > .02) return [outside];
  const frames = sheet.zones.map(zone => zone.bounds);
  const local = sheet.zones.map((zone, i): ScaleZone => {
    const checked = zoneCheck(zone);
    const printed = findCotes(extraction.texts.filter(t => boxContains(zone.bounds, textCentre(t))), index, zone.ratio,
      ([a, b]) => segmentZone(frames, { x0: a.x, y0: a.y, x1: b.x, y1: b.y }) === i + 1);
    const cotes = printed.map(({ text, value_m, measured_m, consistent }) => ({ text, value_m, measured_m, consistent }));
    if (checked && zone.reference) cotes.unshift({ text: "Cote pointée", value_m: zone.reference.metres,
      measured_m: checked.measured, consistent: checked.consistent });
    return { title: reviewedZoneTitle(i + 1, zone.include), bounds_pt: zone.bounds, denominator: zone.ratio,
      status: cotes.some(c => !c.consistent) ? "dimension_mismatch" : zone.include && checked?.consistent ? "verified" : "no_dimension",
      cotes };
  });
  return [outside, ...local];
}

/** The view a path lies in (0: outside every frame), or −1 when it crosses from one into another. */
function pathZone(model: PageModel, frames: readonly Box[], path: VectorPageExtraction["paths"][number], start: number) {
  const zone = segmentZone(frames, model.segments[start]);
  let crosses = zone < 0;
  for (let j = 1; !crosses && j < path.count - 1; j++) crosses = segmentZone(frames, model.segments[start + j]) !== zone;
  return crosses ? -1 : zone;
}

/** The page without the views its preparation leaves out: the ink a review counts (`toReview` below), its groups unchanged. */
export function withoutOmittedViews(model: PageModel, sheet: ZoneSheet | undefined): PageModel {
  const { extraction } = model;
  if (!sheet?.zones.some(zone => !zone.include) || sheet.page !== extraction.page ||
    Math.abs(sheet.width - extraction.width) > .02 || Math.abs(sheet.height - extraction.height) > .02) return model;
  const frames = sheet.zones.map(zone => zone.bounds), omitted = (zone: number) => sheet.zones[zone - 1]?.include === false;
  return buildPageModel({ ...extraction, texts: extraction.texts.filter(text => !omitted(zoneAt(frames, textCentre(text)))),
    paths: extraction.paths.filter((path, id) => model.pathSegment[id] < 0 || path.count < 2 || !omitted(pathZone(model, frames, path, model.pathSegment[id]))) }, { whole: model });
}

/** A second measure, with the groups a card names (measure.ts `proposed`), in the views the first one read. */
export type SecondMeasure = { proposed: ReadonlySet<number>; zones: readonly ScaleZone[] };

/** Partition printed paths before the length engine joins strokes or propagates a diameter. A polyline is indivisible. */
export function measureAtLocalScales(input: {
  sheet?: ZoneSheet;
  model: PageModel; classes: GroupClass[]; index: SegmentGrid; scale: PageScale; legend: PageLegend; labels: LabelBlock[];
  /** Labels held at a detached tint (label-votes.ts), offered to the runs as fallback evidence of their size. */
  tintHeldLabels?: readonly LabelBlock[];
  /** The rooms are then left to the first measure. */
  again?: SecondMeasure;
  /** measure.ts `spoken`, over every view measured. */
  spoken?: Set<number>;
}): { scale: PageScale; networks: NetworkMeasure; surfaces?: RoomSurface[]; toReview?: number } | null {
  const { model, classes } = input;
  if (!input.sheet && input.scale.reason !== "ambiguous_scale" && !input.scale.calibration?.multiple_scales) return null;
  // A card may name the pen of a frame: read again, the views would change place, and a length its scale.
  const zones = input.again?.zones.map((zone) => ({ ...zone })) ?? (input.sheet ? reviewedScaleZones(input.sheet, model.extraction, input.index) : readZones(model, classes, input.index));
  if (!zones) return null;
  const frames = zones.flatMap(zone => zone.bounds_pt ? [zone.bounds_pt] : []);
  const paths: VectorPageExtraction["paths"][] = zones.map(() => []);
  const excluded = (i: number) => i > 0 && input.sheet?.zones[i - 1]?.include === false;
  const scope = zones.some((_, i) => excluded(i)) ? { ...model, visibleLength_pt: 0,
    groups: model.groups.map(group => ({ ...group, visibleLength_pt: 0 })) } : undefined;
  const crossings: NonNullable<PageScale["crossings"]> = { paths: 0, networks: [], segments_pt: [] };
  model.extraction.paths.forEach((path, pathId) => {
    const start = model.pathSegment[pathId];
    if (start < 0 || path.count < 2) return;
    const zone = pathZone(model, frames, path, start), crosses = zone < 0;
    if (excluded(zone)) return;
    // Unknown ink still counts outside the frames and on crossings, even when a detail was discarded.
    if (scope && !model.segmentNearWhite[start]) {
      const length = polylineLength(model.extraction.points, path.start, path.count);
      scope.visibleLength_pt += length;
      scope.groups[model.segmentGroup[start]].visibleLength_pt += length;
    }
    if (!crosses) {
      paths[zone].push(path);
    } else if (!model.segmentNearWhite[start]) {
      const group = classes[model.segmentGroup[start]];
      const affected = isMeasuredNetwork(group) ? [group.class] : group.candidates;
      if (!affected.length) return;
      for (const network of affected) if (!crossings.networks.includes(network)) crossings.networks.push(network);
      crossings.paths++;
      const take = Math.min(path.count - 1, CROSSING_PREVIEW_LIMIT - crossings.segments_pt.length);
      for (let j = 0; j < take; j++) crossings.segments_pt.push(model.segments[start + j]);
    }
  });
  const surfaces: RoomSurface[] | undefined = input.sheet && !input.again ? [] : undefined;
  const result = zones.flatMap((zone, i) => {
    // Intentionally omitted details contribute neither quantities nor missing-network warnings.
    // Keep zone zero and unresolved included frames for the partial-coverage check.
    if (excluded(i)) return [];
    const texts = input.sheet ? model.extraction.texts.filter(t => zoneAt(frames, textCentre(t)) === i) : model.extraction.texts;
    const localModel = buildPageModel({ ...model.extraction, paths: paths[i], texts }, { whole: model });
    const denominator = zone.status === "verified" ? zone.denominator : null;
    if (surfaces) {
      for (const room of readRoomSurfaces(localModel.extraction, denominator, { model: localModel, classes })) {
        surfaces.push({ ...room, scale_zone: i });
      }
    }
    const measured = measureNetworks({ model: localModel, classes, legend: input.legend, viewFrame: zone.bounds_pt, proposed: input.again?.proposed, spoken: input.spoken,
      labels: input.labels.filter(label => zoneAt(frames, label.centre) === i), denominator,
      tintHeldLabels: input.tintHeldLabels?.filter(label => zoneAt(frames, label.centre) === i) });
    if (zone.status !== "verified") {
      zone.unmeasured_networks = [...new Set([...measured.runs.flatMap(run => run.network ? [run.network] : run.candidates), ...(measured.settledNetworks ?? [])])];
    }
    for (const run of measured.runs) run.scale_zone = i;
    for (const total of measured.totals) total.scale_zone = i;
    return [measured];
  });
  const networks = result[0];
  for (const other of result.slice(1)) {
    networks.runs = networks.runs.concat(other.runs);
    networks.totals = networks.totals.concat(other.totals);
    networks.excluded.segments += other.excluded.segments;
    networks.excluded.diagram_frames.push(...other.excluded.diagram_frames);
    for (const key of Object.keys(networks.labels) as (keyof NetworkMeasure["labels"])[]) networks.labels[key] += other.labels[key];
  }
  const scopeReview = new Set(result.flatMap(view => view.scopeReviewNetworks ?? []));
  if (scopeReview.size) networks.scopeReviewNetworks = [...scopeReview].sort();
  const settled = new Set(result.flatMap(view => view.settledNetworks ?? []));
  if (settled.size) networks.settledNetworks = [...settled].sort();
  surfaces?.sort((a, b) => a.anchor.y - b.anchor.y || a.anchor.x - b.anchor.x);
  return { scale: { ...input.scale, status: "zoned", reason: null, denominator: null, zones, crossings }, networks, surfaces,
    toReview: scope ? groupsToReview(scope, classes) : undefined };
}
