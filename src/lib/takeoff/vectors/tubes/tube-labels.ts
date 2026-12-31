import { distance, MM_PER_POINT, SegmentIndex, type Point } from "@/lib/takeoff/vectors/geometry";
import { darkLeaderIndex, traceLeaderTips, type LeaderIndex } from "@/lib/takeoff/vectors/label-leaders";
import { inkOf, provenPens, strokesBeside } from "@/lib/takeoff/vectors/label-pens";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { isTubeSize, PRINTED, sewerMaterial, sizeSystems, type SizeSystem } from "@/lib/takeoff/vectors/tubes/outer-diameters";
import { axisPoint, pairOf, PARALLEL_ANGLE, PARALLEL_COS, RailIndex, readPenStrokes, type Rail, type RailPair, type Strokes } from "@/lib/takeoff/vectors/tubes/rails";
import type { PageModel, PageStrokes } from "@/lib/takeoff/vectors/page-model";
import { readRings, type Ring } from "@/lib/takeoff/vectors/tubes/rings";

// What the labels of a page prove: a label's leader ends in a tube, between two strokes of one pen whose spacing is, at
// the scale of the sheet, the outer diameter it prints. One such label may fall on a wall by chance; a page where they
// all do gives its scale, the pen of each network and the way it prints its sizes.

/** A tube of 12 mm at 1/75 to one of 315 mm at 1/40. */
export const GAP_MIN_PT = 0.45;
export const GAP_MAX_PT = 23;
export const OVERLAP_MIN_PT = 1.5;
/** A leader's arrow may stop just beside the tube. */
const TIP_MARGIN_PT = 2;
/** A shorter leader is a mark of the label itself. */
const LEADER_MIN_PT = 3;
/** Denser ink is a hatch. */
const RAILS_AT_TIP = 160;
/** Pairs of one pen as wide as each other at a tip tell the same size: the one the tip is nearest the middle of speaks for them. */
const SAME_GAP_PT = 0.02;

/** How far the drawing rounds a width, in millimetres: the pen's own rounding, or the grid of a page printed to a file. */
export function roundingOf(denominator: number, grid: number) {
  return Math.max(0.034, 1.05 * grid) * MM_PER_POINT * denominator;
}

/** The rounding of the drawing, then the tolerance of a modelled fitting's body. */
export function widthTolerance(outer_mm: number, rounding: number) {
  return Math.max(rounding, 0.022 * outer_mm);
}

/**
 * An edge and the axis printed between the two edges: another stroke lies as far on the other side of one of them.
 * Read as a tube, it would prove half the diameter, and twice the scale. As far on both sides, they are an insulation.
 */
export function isHalfTube({ a, b, gap, from, to }: RailPair, around: readonly Rail[]) {
  const slack = 0.12 + 0.02 * Math.abs(gap);
  let before = false, after = false;
  for (const rail of around) {
    if (rail === a || rail === b || Math.abs(rail.ux * a.ux + rail.uy * a.uy) < PARALLEL_COS) continue;
    const mx = (rail.x0 + rail.x1) / 2 - a.x0, my = (rail.y0 + rail.y1) / 2 - a.y0;
    const offset = my * a.ux - mx * a.uy;
    const first = Math.abs(offset + gap) <= slack;
    if (!first && Math.abs(offset - 2 * gap) > slack) continue;
    const middle = mx * a.ux + my * a.uy;
    if (Math.min(to, middle + rail.length / 2) - Math.max(from, middle - rail.length / 2) <= 0.5 * (to - from)) continue;
    if (first) before = true;
    else after = true;
  }
  return before !== after;
}

/** What a tube carries as its label prints it: a network of the nomenclature, or the plan's own code (« EURH »). */
export const fluidOf = ({ label }: LabelBlock) => label.network ?? label.unlistedFluid ?? null;

/** What a label points at: a tube seen from above (its two edges) or from its end (its circle, without a pair). */
export type LabelledPair = { pen: number; gap: number; pair: RailPair | null; tip: Point; /** The strokes of its pen near the tip. */ around: readonly Rail[] };
export type SizedLabel = { block: LabelBlock; /** The size its tube is drawn at. */ dn: number; pairs: LabelledPair[]; /** Where a leader that carries on from the text ends. */ tips: Point[];
  /** Where the sheet writes its labels in the ink of their pipe, `pairs` are of that ink, and these of the others. */ strays?: LabelledPair[] };

const RISER = { angle: (2 * Math.PI) / 180, aside: 1.5, start: -2, end: 6, length: 6 } as const;

/**
 * The leader of a riser's tag carries on from the text in its own direction, past an arrowhead that says up or down
 * (« EF - Inox DN 28 ▶—— »): it starts beside the text, not at it, and no trace from the label's box reaches its end.
 */
function riserTips(block: LabelBlock, { index }: LeaderIndex): Point[] {
  const { centre, height, angle } = block, ux = Math.cos(angle), uy = Math.sin(angle);
  const half = Math.max(...block.glyphs.map(({ width }) => width)) / 2;
  const tips: Point[] = [];
  for (const side of [1, -1]) {
    const reach = half + ((RISER.start + RISER.end) / 2) * height;
    const near = index.near({ x: centre.x + side * ux * reach, y: centre.y + side * uy * reach }, ((RISER.end - RISER.start) / 2) * height);
    for (const id of near) {
      const { x0, y0, x1, y1 } = index.segments[id];
      const length = Math.hypot(x1 - x0, y1 - y0);
      if (length < RISER.length || Math.abs((x1 - x0) * uy - (y1 - y0) * ux) > RISER.angle * length) continue;
      const along = (x: number, y: number) => side * ((x - centre.x) * ux + (y - centre.y) * uy);
      const [s0, s1] = [along(x0, y0), along(x1, y1)];
      const [start, tip] = s0 < s1 ? [s0, { x: x1, y: y1 }] : [s1, { x: x0, y: y0 }];
      if (start < half + RISER.start * height || start > half + RISER.end * height) continue;
      if (Math.abs((tip.y - centre.y) * ux - (tip.x - centre.x) * uy) > RISER.aside * height) continue;
      tips.push(tip);
    }
  }
  return tips;
}

/** The largest scale pipes are laid out at: the edges of a labelled tube are no further apart there. */
export const DENOMINATOR_MIN = 20;
const reachOf = (dn: number) => Math.min(GAP_MAX_PT, (1.3 * dn + 12) / (MM_PER_POINT * DENOMINATOR_MIN));

/** A stroke near a tip: how far the tip is from its line, and its direction between 0 and half a turn. */
type Near = { rail: Rail; offset: number; angle: number };

function pairsAt(tip: Point, index: RailIndex, pens: readonly number[], reach: number): LabelledPair[] {
  const byPen = new Map<number, Near[]>();
  for (const id of index.near(tip, reach + TIP_MARGIN_PT)) {
    const rail = index.rails[id];
    const dx = tip.x - rail.x0, dy = tip.y - rail.y0;
    const along = dx * rail.ux + dy * rail.uy, offset = dy * rail.ux - dx * rail.uy;
    if (Math.abs(offset) > reach + TIP_MARGIN_PT || along < -reach || along > rail.length + reach) continue;
    const near = { rail, offset, angle: (Math.atan2(rail.uy, rail.ux) + Math.PI) % Math.PI };
    const own = byPen.get(pens[id]);
    if (own) own.push(near);
    else byPen.set(pens[id], [near]);
  }
  const found: LabelledPair[] = [];
  for (const [pen, near] of byPen) {
    if (near.length > RAILS_AT_TIP) continue;
    const byGap = new Map<number, { away: number; pair: LabelledPair }>();
    const around = near.map(({ rail }) => rail);
    near.sort((left, right) => left.angle - right.angle);
    // Strokes of one direction follow each other; those close to half a turn meet those close to none.
    for (let i = 0; i < near.length; i += 1) for (let step = 1; step < near.length; step += 1) {
      const j = (i + step) % near.length, turn = near[j].angle - near[i].angle;
      if ((turn < 0 ? turn + Math.PI : turn) > PARALLEL_ANGLE) break;
      const { rail: left, offset } = near[i], { rail: right, offset: other } = near[j];
      // The tip lies between the two edges, or just beside one.
      const facing = left.ux * right.ux + left.uy * right.uy > 0 ? other : -other;
      if (offset * facing > 0 && Math.min(Math.abs(offset), Math.abs(facing)) > 2 * TIP_MARGIN_PT) continue;
      const pair = pairOf(left, right);
      if (!pair || pair.to - pair.from < OVERLAP_MIN_PT) continue;
      const gap = Math.abs(pair.gap);
      if (gap < GAP_MIN_PT || gap > reach) continue;
      const start = axisPoint(pair, 0), dx = tip.x - start.x, dy = tip.y - start.y;
      const along = dx * pair.a.ux + dy * pair.a.uy, margin = LEADER_MIN_PT + gap, away = Math.abs(dy * pair.a.ux - dx * pair.a.uy);
      if (away > gap / 2 + TIP_MARGIN_PT || along < pair.from - margin || along > pair.to + margin) continue;
      const key = Math.round(gap / SAME_GAP_PT), known = byGap.get(key);
      if ((known && known.away <= away) || isHalfTube(pair, around)) continue;
      byGap.set(key, { away, pair: { pen, gap, pair, tip, around } });
    }
    for (const { pair } of byGap.values()) found.push(pair);
  }
  return found;
}

/** A size printed along its tube, on it or just beside it, needs no leader. */
const BESIDE = { heights: [0, 0.8, -0.8, 1.6, -1.6], cos: Math.cos((3 * Math.PI) / 180) } as const;

function pairsBeside(block: LabelBlock, index: RailIndex, pens: readonly number[], reach: number): LabelledPair[] {
  const { centre, height, angle } = block, ux = Math.cos(angle), uy = Math.sin(angle);
  return besideTips(block).flatMap((tip) => pairsAt(tip, index, pens, reach).filter(({ pair, gap }) => {
    const { a } = pair as RailPair;
    if (Math.abs(a.ux * ux + a.uy * uy) < BESIDE.cos) return false;
    const start = axisPoint(pair as RailPair, 0);
    return Math.abs((centre.y - start.y) * a.ux - (centre.x - start.x) * a.uy) <= gap / 2 + 2 * height;
  }));
}

function besideTips({ centre, height, angle }: LabelBlock): Point[] {
  return BESIDE.heights.map((k) => ({ x: centre.x - k * height * Math.sin(angle), y: centre.y + k * height * Math.cos(angle) }));
}

/** The solid strokes around some points, all that matters when a label is read there. */
function strokesAround(strokes: Strokes, points: readonly Point[]) {
  const cell = 2 * GAP_MAX_PT, cells = new Set<number>();
  const key = (x: number, y: number) => Math.floor(y / cell) * 2097152 + Math.floor(x / cell);
  for (const { x, y } of points) for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) cells.add(key(x + dx * cell, y + dy * cell));
  const rails: Rail[] = [], pens: number[] = [];
  for (let id = 0; id < strokes.penOf.length; id += 1) {
    if (strokes.penOf[id] < 0 || !strokes.solid[id] || strokes.length[id] < OVERLAP_MIN_PT) continue;
    const { x0, y0, x1, y1 } = strokes.at(id);
    const steps = Math.ceil(strokes.length[id] / cell);
    let close = false;
    for (let step = 0; step <= steps && !close; step += 1) close = cells.has(key(x0 + ((x1 - x0) * step) / steps, y0 + ((y1 - y0) * step) / steps));
    if (!close) continue;
    const length = strokes.length[id];
    rails.push({ x0, y0, x1, y1, ux: (x1 - x0) / length, uy: (y1 - y0) / length, length });
    pens.push(strokes.penOf[id]);
  }
  return { index: new RailIndex(rails), pens };
}

/** How far the middle of a text drawn on a narrow tube may be from its axis, in text heights. */
const NAME_ASIDE = 0.4, NAME_TIE_PT = 0.3;
/** A code printed in its tube, without a size (« EFS » all along a cold water pipe): the pairs of edges it stands between. */
export type PrintedName = { fluid: string; pairs: LabelledPair[] };
export function readPrintedNames(strokes: Strokes, labels: readonly LabelBlock[]): PrintedName[] {
  const named = labels.filter((block) => block.label.dn === null && !block.superposed && fluidOf(block) !== null);
  if (!named.length) return [];
  const { index, pens } = strokesAround(strokes, named.map(({ centre }) => centre));
  return named.flatMap((block) => {
    const { centre, height, angle } = block, ux = Math.cos(angle), uy = Math.sin(angle);
    const aside = pairsAt(centre, index, pens, GAP_MAX_PT).flatMap((found) => {
      const { a } = found.pair as RailPair, start = axisPoint(found.pair as RailPair, 0);
      const away = Math.abs((centre.y - start.y) * a.ux - (centre.x - start.x) * a.uy);
      return Math.abs(a.ux * ux + a.uy * uy) >= BESIDE.cos && away <= Math.max(found.gap / 2, NAME_ASIDE * height) ? [{ found, away }] : [];
    });
    // The text sits on its own tube: the one whose axis it follows best.
    const least = Math.min(...aside.map(({ away }) => away));
    const pairs = aside.filter(({ away }) => away <= least + NAME_TIE_PT).map(({ found }) => found);
    return pairs.length ? [{ fluid: fluidOf(block) as string, pairs }] : [];
  });
}

/** « Ø 13/16 », « DN 26/34 »: a tube printed by its two diameters is drawn at the outer one. */
const TWO_DIAMETERS = /(?:\bDN|[Øø⌀∅])\s*(\d{1,2})\s*\/\s*(\d{1,2})(?![\d.,])/;
function drawnSize({ text, label }: LabelBlock) {
  const [, inner, outer] = TWO_DIAMETERS.exec(text)?.map(Number) ?? [];
  return inner === label.dn && outer > inner && outer <= 1.5 * inner ? outer : label.dn as number;
}

/** Every pair of strokes the leaders of the sized labels end in, whatever the scale. */
function readSizedLabels(strokes: Strokes, labels: readonly LabelBlock[], leaders: LeaderIndex, rings: readonly Ring[]): SizedLabel[] {
  const sized = labels.filter((block) => isTubeSize(block.label)).map((block) => {
    const own = riserTips(block, leaders);
    return { block, own, tips: [...traceLeaderTips(block, leaders, "size").filter(({ segments }) =>
      segments.reduce((sum, { x0, y0, x1, y1 }) => sum + Math.hypot(x1 - x0, y1 - y0), 0) >= LEADER_MIN_PT).map(({ tip }) => tip), ...own] };
  });
  if (!sized.length) return [];
  const { index, pens } = strokesAround(strokes, sized.flatMap(({ block, tips }) => [...tips, ...besideTips(block)]));
  const ends = new SegmentIndex(rings.map(({ x, y }) => ({ x0: x, y0: y, x1: x, y1: y })), 1);
  const ringsAt = (tip: Point) => ends.near(tip, GAP_MAX_PT).map((id) => rings[id])
    .filter((ring) => distance(ring, tip) <= ring.diameter / 2 + TIP_MARGIN_PT).map(({ pen, diameter }): LabelledPair => ({ pen, gap: diameter, pair: null, tip, around: [] }));
  return sized.map(({ block, own, tips }) => {
    const dn = drawnSize(block), reach = reachOf(dn);
    const led = tips.flatMap((tip) => [...pairsAt(tip, index, pens, reach), ...ringsAt(tip)]);
    return { block, dn, pairs: led.length ? led : pairsBeside(block, index, pens, reach), tips: own };
  });
}

export type PipeDrawing = { strokes: Strokes; rings: readonly Ring[]; labels: SizedLabel[] };
const drawings = new WeakMap<PageModel, { strokes: Strokes; rings: readonly Ring[]; read: (blocks: readonly LabelBlock[]) => SizedLabel[] }>();

/** The strokes and the sized labels of a page, whatever its scale and the networks its colours stand for: each read once. */
export function readPipeDrawing(model: PageModel, blocks: readonly LabelBlock[], allStrokes: PageStrokes): PipeDrawing {
  let drawing = drawings.get(model);
  if (!drawing) {
    const strokes = readPenStrokes(model), rings = readRings(model, strokes, GAP_MAX_PT);
    const leaders = darkLeaderIndex(model, model.groups.map(() => ({ class: null, candidates: [], confidence: null, source: null })), Math.max(model.extraction.width, 1));
    const known = new Map<LabelBlock, SizedLabel>();
    drawing = { strokes, rings, read(wanted) {
      for (const label of readSizedLabels(strokes, wanted.filter((block) => !known.has(block)), leaders, rings)) known.set(label.block, label);
      return wanted.flatMap((block) => known.get(block) ?? []);
    } };
    drawings.set(model, drawing);
  }
  const { strokes, rings } = drawing;
  return { strokes, rings, labels: pairsOfTheirInk(drawing.read(blocks), provenPens(model, blocks, strokesBeside(model, allStrokes())), strokes) };
}

/** The least share of an ink's labels pointing at two edges of that ink where it draws the edges of its pipes, not only their axis. */
const EDGED_SHARE = 1 / 3;

/**
 * Where the sheet writes its labels in the ink of their pipe and draws the edges of its pipes in it, a label speaks of the
 * pairs of its ink first: kerbs, banks and gravel are as wide apart as many a pipe. Its pipe may still be drawn in another
 * ink, in black for one: those pairs are kept apart, for what they prove (stray-pens.ts).
 */
function pairsOfTheirInk(labels: readonly SizedLabel[], proven: ReadonlySet<string>, { pens }: Strokes): SizedLabel[] {
  const inks = labels.map(({ block, pairs }) => { const ink = inkOf(block); return ink !== null && proven.has(ink) && pairs.length ? ink : null; });
  const edged = new Set([...proven].filter((ink) => {
    const written = labels.filter((_, id) => inks[id] === ink);
    return written.filter(({ pairs }) => pairs.some(({ pen }) => pens[pen].color === ink)).length >= EDGED_SHARE * written.length;
  }));
  return labels.map((label, id) => {
    const ink = inks[id];
    return ink === null || !edged.has(ink) ? label : { ...label,
      pairs: label.pairs.filter(({ pen }) => pens[pen].color === ink), strays: label.pairs.filter(({ pen, pair }) => pair !== null && pens[pen].color !== ink) };
  });
}

/** Whether a label points at two strokes at all, as wide apart as any size. */
export const pointsAtPair = ({ pairs, strays = [] }: SizedLabel) => pairs.length + strays.length > 0;

/** The pairs of a label among some widths. */
const pairsAmong = ({ pairs, strays = [] }: SizedLabel, isWide: (pair: LabelledPair) => boolean) => ({ pairs: pairs.filter(isWide), strays: strays.filter(isWide) });

/** Those that tell the width of its pipe: of its ink, else of the others. */
const widthPairs = ({ pairs, strays }: ReturnType<typeof pairsAmong>) => pairs.length ? pairs : strays;

/** The pairs of a label whose spacing is its size read by a system. */
export function matchingPairs(label: SizedLabel, system: SizeSystem, denominator: number, grid: number) {
  const outer = system.outerDiameter(label.dn);
  if (outer === null) return null;
  const tolerance = widthTolerance(outer, roundingOf(denominator, grid));
  return { outer, ...pairsAmong(label, ({ gap }) => Math.abs(gap * MM_PER_POINT * denominator - outer) <= tolerance) };
}

/** Labels sharing one way of printing sizes: those of a material, or of a fluid when the plan prints none it knows. */
const seriesOf = ({ block }: Pick<SizedLabel, "block">) => block.label.material ?? sewerMaterial(block) ?? `fluid:${fluidOf(block)}`;
export type SizeSystems = { of: (label: Pick<SizedLabel, "block">) => SizeSystem };

/** The wall of a concrete pipe, and the labels of one size that tell it. */
const CONCRETE_WALL = { least: 0.98, most: 1.5, labels: 3 } as const;
/** Concrete drawn at its printed number, for the sizes whose labels point at that width: another concrete pipe may be as wide outside. */
function printedConcrete(labels: readonly SizedLabel[], denominator: number, grid: number): SizeSystem {
  const drawn = new Set(labels.filter((label) => { const match = matchingPairs(label, PRINTED, denominator, grid); return match && widthPairs(match).length; }).map(({ dn }) => dn));
  return { ...PRINTED, outerDiameter: (dn) => (drawn.has(dn) ? dn : null) };
}
/** Concrete has no outer diameters common to its makers: the width at least half of the labels of a size point at is this sheet's. */
function drawnSystem(labels: readonly SizedLabel[], denominator: number, grid: number): SizeSystem {
  const mm = MM_PER_POINT * denominator, outer = new Map<number, number>();
  for (const dn of new Set(labels.map((label) => label.dn))) {
    const own = labels.filter((label) => label.dn === dn && pointsAtPair(label))
      .map((label) => widthPairs(pairsAmong(label, ({ gap }) => gap * mm >= CONCRETE_WALL.least * dn && gap * mm <= CONCRETE_WALL.most * dn)).map(({ gap }) => gap * mm));
    const alike = (at: number) => own.flatMap((widths) => {
      const near = widths.filter((width) => Math.abs(width - at) <= widthTolerance(at, roundingOf(denominator, grid)));
      return near.length ? [near.reduce((best, width) => (Math.abs(width - at) < Math.abs(best - at) ? width : best))] : [];
    });
    const best = own.flat().map(alike).sort((left, right) => right.length - left.length)[0] ?? [];
    if (best.length >= CONCRETE_WALL.labels && best.length >= own.length / 2) outer.set(dn, best.reduce((sum, width) => sum + width, 0) / best.length);
  }
  return { id: "drawn", outerDiameter: (dn) => outer.get(dn) ?? null, sizes: [...outer].map(([dn, width]) => ({ dn, outer: width })) };
}

/** For each series of labels, the size system most of them agree with at this scale: in their own ink, then in another. */
export function chooseSizeSystems(labels: readonly SizedLabel[], denominator: number, grid: number): { systems: SizeSystems } {
  const bySeries = new Map<string, SizedLabel[]>();
  for (const label of labels) {
    const list = bySeries.get(seriesOf(label));
    if (list) list.push(label);
    else bySeries.set(seriesOf(label), [label]);
  }
  const chosen = new Map<string, SizeSystem>();
  for (const [key, list] of bySeries) {
    let best = -1;
    for (const system of sewerMaterial(list[0].block) === "concrete" ? [printedConcrete(list, denominator, grid), drawnSystem(list, denominator, grid)] : sizeSystems(list[0].block)) {
      const hits = list.reduce((sum, label) => {
        const match = matchingPairs(label, system, denominator, grid);
        return sum + (match?.pairs.length ? 1 : match?.strays.length ? 1 / (list.length + 1) : 0);
      }, 0);
      if (hits > best) {
        best = hits;
        chosen.set(key, system);
      }
    }
  }
  return { systems: { of: (label) => chosen.get(seriesOf(label))! } };
}
