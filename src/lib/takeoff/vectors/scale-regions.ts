import { isMeasuredNetwork, type GroupClass } from "./classify";
import type { VectorPageExtraction, VectorText } from "./extraction";
import { boxArea, boxContains, boxesOverlap, segmentEntersBox, textCentre, type Box, type Point, type Segment, type SegmentIndex } from "./geometry";
import type { LabelBlock } from "./labels";
import { drawingFrames, measureNetworks, type NetworkMeasure } from "./measure";
import { buildPageModel, type PageModel } from "./page-model";
import { cartoucheScale, CROSSING_PREVIEW_LIMIT, findCotes, SCALE_ZONE_LIMIT, type PageScale, type ScaleZone } from "./scale";

export const DETAIL_TITLE = /^\s*(?:d[ée]tail|agrandissement|enlarged\s+(?:view|plan))\b/iu;

function zoneAt(frames: readonly Box[], point: Point) {
  return 1 + frames.findIndex(frame => boxContains(frame, point));
}

/** A single segment with both ends outside a detail may still pass through it. */
function segmentZone(frames: readonly Box[], line: Segment) {
  const start = zoneAt(frames, { x: line.x0, y: line.y0 });
  if (start !== zoneAt(frames, { x: line.x1, y: line.y1 })) return -1;
  if (start === 0 && frames.some(box => segmentEntersBox(line.x0, line.y0, line.x1, line.y1, box))) return -1;
  return start;
}

function readZones(model: PageModel, classes: readonly GroupClass[], index: SegmentIndex): ScaleZone[] | null {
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

/** Partition printed paths before the length engine joins strokes or propagates a diameter. A polyline is indivisible. */
export function measureAtLocalScales(input: {
  model: PageModel; classes: GroupClass[]; index: SegmentIndex; scale: PageScale; legendBoxes: Box[]; labels: LabelBlock[];
}): { scale: PageScale; networks: NetworkMeasure } | null {
  const { model, classes } = input;
  if (input.scale.reason !== "ambiguous_scale" && !input.scale.calibration?.multiple_scales) return null;
  const zones = readZones(model, classes, input.index);
  if (!zones) return null;
  const frames = zones.flatMap(zone => zone.bounds_pt ? [zone.bounds_pt] : []);
  const paths: VectorPageExtraction["paths"][] = zones.map(() => []);
  const crossings: NonNullable<PageScale["crossings"]> = { paths: 0, networks: [], segments_pt: [] };
  model.extraction.paths.forEach((path, pathId) => {
    const start = model.pathSegment[pathId];
    if (start < 0 || path.count < 2) return;
    const zone = segmentZone(frames, model.segments[start]);
    let crosses = zone < 0;
    for (let j = 1; !crosses && j < path.count - 1; j++) crosses = segmentZone(frames, model.segments[start + j]) !== zone;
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
  const result = zones.map((zone, i) => {
    const localModel = buildPageModel({ ...model.extraction, paths: paths[i] });
    const measured = measureNetworks({ model: localModel, classes, legendBoxes: input.legendBoxes, viewFrame: zone.bounds_pt,
      labels: input.labels.filter(label => zoneAt(frames, label.centre) === i), denominator: zone.status === "verified" ? zone.denominator : null });
    if (zone.status !== "verified") {
      zone.unmeasured_networks = [...new Set(measured.runs.flatMap(run => run.network ? [run.network] : run.candidates))];
    }
    for (const run of measured.runs) run.scale_zone = i;
    for (const total of measured.totals) total.scale_zone = i;
    return measured;
  });
  const networks = result[0];
  for (const other of result.slice(1)) {
    networks.runs = networks.runs.concat(other.runs);
    networks.totals = networks.totals.concat(other.totals);
    networks.excluded.segments += other.excluded.segments;
    networks.excluded.diagram_frames.push(...other.excluded.diagram_frames);
    for (const key of Object.keys(networks.labels) as (keyof NetworkMeasure["labels"])[]) networks.labels[key] += other.labels[key];
  }
  return { scale: { ...input.scale, status: "zoned", reason: null, denominator: null, zones, crossings }, networks };
}
