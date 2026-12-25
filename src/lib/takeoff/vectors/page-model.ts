import { isGrey, isNearWhite } from "@/lib/takeoff/vectors/colors";
import type { VectorGroupKey, VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { SegmentIndex, emptyBox, extendBox, polylineLength, type Box, type Segment, type SegmentGrid } from "@/lib/takeoff/vectors/geometry";
import { layerTints, tintOf, type LayerTints } from "@/lib/takeoff/vectors/layer-tints";
import { edgeAt, RevisionSegmentIndex, visibleLayout } from "@/lib/takeoff/vectors/visible-strokes";

// Groups of one extracted page (TI-662 step 1): a group is a layer (OCG) when
// the page has layers and the stroke lies in one, otherwise a colour, width and
// dash. A layer that draws two networks in two colours makes two groups
// (layer-tints.ts). Statistics per group, near-white and grey flags, and the segments of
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
  /** The colour that tells it from the other group of its layer (layer-tints.ts). */
  tint?: string;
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
  tints: LayerTints;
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

/** The answers of a page by group: what was said of a whole layer holds for each of its two colours without an answer of its own. */
export function answersByGroup<One>({ groups }: Pick<PageModel, "groups">, answers: ReadonlyMap<string, One>): ReadonlyMap<string, One> {
  const halves = groups.filter(({ id, key, tint }) => tint && !answers.has(id) && answers.has(groupId(key)));
  return halves.length === 0 ? answers : new Map([...answers, ...halves.map(({ id, key }) => [id, answers.get(groupId(key))!] as const)]);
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

/** `whole`: the page these strokes are a part of, whose groups they keep. `named`: the ids of the groups that have an answer (layer-tints.ts). */
export function buildPageModel(extraction: VectorPageExtraction, options?: { deferSegments?: boolean; whole?: PageModel; named?: ReadonlySet<string> }): PageModel {
  const tints = options?.whole?.tints ?? layerTints(extraction, options?.named);
  const layerNames = new Map(extraction.layers.map((layer) => [layer.id, layer.name]));
  const { hiddenLayers, keyHidden, count } = visibleLayout(extraction);
  const byId = new Map<string, number>();
  const groups: GroupStats[] = [];
  const groupOf = extraction.groups.map((key) => {
    const pair = key.layer === null ? undefined : tints.get(key.layer), tint = pair && tintOf(key.color, pair);
    const id = tint ? `${groupId(key)}|${tint}` : groupId(key);
    const known = byId.get(id);
    if (known !== undefined) {
      const group = groups[known];
      if (!group.colors.includes(key.color)) group.colors.push(key.color);
      return known;
    }
    byId.set(id, groups.length);
    groups.push({
      id, index: groups.length, key, layer: key.layer, layerName: key.layer === null ? null : layerNames.get(key.layer) ?? null,
      ...(tint && { tint }), colors: [key.color], width: key.width, dash: key.dash, paths: 0, segments: 0, length_pt: 0, closed: 0, bbox: emptyBox(),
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
  const layout = { extraction, tints, groups, groupOf, pathSegment, segmentGroup, segmentStyle, segmentNearWhite,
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
