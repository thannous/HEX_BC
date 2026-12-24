import { isGrey, isNearWhite } from "@/lib/takeoff/vectors/colors";
import type { VectorGroupKey, VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { SegmentGrid, SegmentIndex, emptyBox, extendBox, polylineLength, type Box, type Segment } from "@/lib/takeoff/vectors/geometry";

// Groups of one extracted page (TI-662 step 1): a group is a layer (OCG) when
// the page has layers and the stroke lies in one, otherwise a colour, width and
// dash. Statistics per group, near-white and grey flags, and the segments of
// the page with their group, for the scale, legend, label and measure passes.
// A near-white stroke stays near-white inside a layer of other colours: it is
// never measured nor counted in the detection badge. A layer hidden by the
// document's default configuration (OFF) is not printed: it is not read. Its
// group keeps its statistics, but its strokes give no segment, so no scale
// check, legend, leader or measure ever sees them.

export type GroupStats = {
  id: string;
  index: number;
  key: VectorGroupKey;
  /** Layer id, or null for a colour group. */
  layer: string | null;
  layerName: string | null;
  colors: string[];
  width: number;
  dash: string | null;
  paths: number;
  segments: number;
  length_pt: number;
  closed: number;
  bbox: Box;
  nearWhite: boolean;
  grey: boolean;
  /** Stroke length of the group without its near-white strokes (a layer may mix colours). */
  visibleLength_pt: number;
  /** A layer hidden in the document's default configuration: its content is not printed. */
  hidden: boolean;
};

export type PageModel = {
  extraction: VectorPageExtraction;
  /** One entry per group of the extraction, merged by layer when the page has layers. */
  groups: GroupStats[];
  /** Index in `groups` of each extraction group. */
  groupOf: number[];
  segments: Segment[];
  /** Index in `segments` of the first segment of each extraction path (its count − 1 follow it), −1 when hidden. */
  pathSegment: Int32Array;
  /** Group (index in `groups`) of each segment. */
  segmentGroup: Int32Array;
  /** Original ink (index in extraction.groups) of each visible segment, even on a multicolour layer. */
  segmentStyle: Int32Array;
  /** 1 when the segment's own stroke colour is near-white (inside a layer of other colours too). */
  segmentNearWhite: Uint8Array;
  /** Stroke length of the page without near-white groups (detection badge denominator). */
  visibleLength_pt: number;
};

/** Id of an extraction group: its layer, else its colour, width and dash. */
export function groupId(key: VectorGroupKey) {
  return key.layer !== null ? `oc:${key.layer}` : `c:${key.color}|w:${key.width}|d:${key.dash ?? ""}`;
}

type StrokeGeometry = Pick<VectorPageExtraction, "layers" | "groups" | "paths" | "points">;

function visibleLayout(extraction: StrokeGeometry) {
  const hiddenLayers = new Set(extraction.layers.filter((layer) => !layer.visible).map((layer) => layer.id));
  const keyHidden = extraction.groups.map((key) => key.layer !== null && hiddenLayers.has(key.layer));
  let count = 0;
  for (const path of extraction.paths) if (!keyHidden[path.group]) count += path.count - 1;
  return { hiddenLayers, keyHidden, count };
}

function edgeAt(points: Float32Array, index: number): Segment {
  return { x0: points[2 * index - 2], y0: points[2 * index - 1], x1: points[2 * index], y1: points[2 * index + 1] };
}

// Ordered by visible path, then by vertex, exactly as buildPageModel.
function visibleEnds(extraction: StrokeGeometry) {
  const { keyHidden, count } = visibleLayout(extraction);
  const ends = new Uint32Array(count);
  let next = 0;
  for (const path of extraction.paths) {
    if (keyHidden[path.group]) continue;
    for (let index = path.start + 1; index < path.start + path.count; index++) ends[next++] = index;
  }
  return ends;
}

/** One end-point id per visible stroke instead of a second copy of the geometry. */
export class RevisionSegmentIndex extends SegmentGrid {
  private readonly points: Float32Array;
  private readonly ends: Uint32Array;

  constructor(extraction: StrokeGeometry, ends: Uint32Array = visibleEnds(extraction)) {
    const { points } = extraction;
    super(ends.length, emit => {
      for (let id = 0; id < ends.length; id++) emit(edgeAt(points, ends[id]), id);
    });
    this.points = points;
    this.ends = ends;
  }

  at(id: number) {
    return edgeAt(this.points, this.ends[id]);
  }
}

// Only pages still waiting for a full set of stroke objects have an entry.
const deferredEnds = new WeakMap<PageModel, Uint32Array>();

/** Read coordinates by id. Readers that compare object identity use model.segments. */
export function readStrokes(model: PageModel) {
  const ends = deferredEnds.get(model);
  if (!ends) {
    const { segments } = model;
    return (id: number) => segments[id];
  }
  const { points } = model.extraction;
  return (id: number) => edgeAt(points, ends[id]);
}

/** The extraction path of each visible segment. */
export function pathsOfSegments(model: PageModel) {
  const paths = new Int32Array(model.segmentStyle.length);
  model.pathSegment.forEach((first, path) => { if (first >= 0) paths.fill(path, first, first + model.extraction.paths[path].count - 1); });
  return paths;
}

export function pageScaleIndex(model: PageModel): SegmentGrid {
  const ends = deferredEnds.get(model);
  return ends ? new RevisionSegmentIndex(model.extraction, ends)
    : new SegmentIndex(model.segments, Math.max(model.extraction.width, 1));
}

/** All the strokes of the page, by where they are: those around a point, or along a line. */
export type PageStrokes = () => SegmentGrid;

/** One index for the scale and all the rules of a reading, built when the first of them asks. It never outlives the reading (pipeline.ts). */
export function pageStrokes(model: PageModel): PageStrokes {
  let index: SegmentGrid | undefined;
  return () => index ??= pageScaleIndex(model);
}

export function buildPageModel(extraction: VectorPageExtraction, options?: { deferSegments?: boolean }): PageModel {
  const layerNames = new Map(extraction.layers.map((layer) => [layer.id, layer.name]));
  const { hiddenLayers, keyHidden, count } = visibleLayout(extraction);
  const byId = new Map<string, number>();
  const groups: GroupStats[] = [];
  const groupOf = extraction.groups.map((key) => {
    const id = groupId(key);
    const known = byId.get(id);
    if (known !== undefined) {
      const group = groups[known];
      if (!group.colors.includes(key.color)) group.colors.push(key.color);
      return known;
    }
    byId.set(id, groups.length);
    groups.push({
      id, index: groups.length, key, layer: key.layer, layerName: key.layer === null ? null : layerNames.get(key.layer) ?? null,
      colors: [key.color], width: key.width, dash: key.dash, paths: 0, segments: 0, length_pt: 0, closed: 0, bbox: emptyBox(),
      nearWhite: false, grey: false, visibleLength_pt: 0, hidden: key.layer !== null && hiddenLayers.has(key.layer),
    });
    return groups.length - 1;
  });
  const { points } = extraction;
  const keyNearWhite = extraction.groups.map((key) => isNearWhite(key.color));
  const strokes = options?.deferSegments ? new Uint32Array(count) : new Array<Segment>(count);
  let next = 0;
  const segmentGroup = new Int32Array(count);
  const segmentStyle = new Int32Array(count);
  const segmentNearWhite = new Uint8Array(count);
  const pathSegment = new Int32Array(extraction.paths.length).fill(-1);
  extraction.paths.forEach((path, pathId) => {
    const group = groups[groupOf[path.group]];
    group.paths += 1;
    group.segments += path.count - 1;
    const length = polylineLength(points, path.start, path.count);
    group.length_pt += length;
    if (!keyNearWhite[path.group]) group.visibleLength_pt += length;
    if (path.closed) group.closed += 1;
    for (let index = path.start; index < path.start + path.count; index += 1) extendBox(group.bbox, points[2 * index], points[2 * index + 1]);
    if (keyHidden[path.group]) return;
    pathSegment[pathId] = next;
    for (let index = path.start + 1; index < path.start + path.count; index += 1) {
      if (strokes instanceof Uint32Array) strokes[next] = index;
      else strokes[next] = edgeAt(points, index);
      segmentGroup[next] = groupOf[path.group];
      segmentStyle[next] = path.group;
      segmentNearWhite[next] = keyNearWhite[path.group] ? 1 : 0;
      next++;
    }
  });
  let visibleLength = 0;
  for (const group of groups) {
    // A layer is near-white or grey only when all its colours are.
    group.nearWhite = group.colors.every((color) => isNearWhite(color));
    group.grey = group.colors.every((color) => isGrey(color) || isNearWhite(color));
    if (!group.hidden) visibleLength += group.visibleLength_pt;
  }
  const layout = { extraction, groups, groupOf, pathSegment, segmentGroup, segmentStyle, segmentNearWhite,
    visibleLength_pt: visibleLength };
  if (!(strokes instanceof Uint32Array)) return { ...layout, segments: strokes };

  // Materialize the array once on demand. Leaders can compare segments by
  // identity, so two requests must return the very same objects.
  let drawn: Segment[] | undefined;
  const model: PageModel = { ...layout, get segments(): Segment[] {
    if (drawn) return drawn;
    const all = new Array<Segment>(count);
    const ends = deferredEnds.get(model)!;
    for (let id = 0; id < count; id++) all[id] = edgeAt(points, ends[id]);
    drawn = all;
    deferredEnds.delete(model);
    return all;
  } };
  deferredEnds.set(model, strokes);
  return model;
}
