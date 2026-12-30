import { isAirNetwork, NETWORKS, PIPE_NETWORK_CODES, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { isNetworkClass } from "@/lib/takeoff/vectors/classify";
import { isGrey, isNearWhite, isPaleColor, lightnessSaturation, PALE, parseHexColor } from "@/lib/takeoff/vectors/colors";
import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { boxContains, distanceToSegment, emptyBox, extendBox, pointsToMetres, SegmentIndex, type Box, type Segment } from "@/lib/takeoff/vectors/geometry";
import { mergeTextLines, readLabelBlocks, readMergedLabelBlocks, type LabelBlock } from "@/lib/takeoff/vectors/labels";
import { commonNetwork, isTintOrShade } from "@/lib/takeoff/vectors/legend";
import { LEADER_REACH_PT, leaderTips } from "@/lib/takeoff/vectors/measure";
import { readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";
import type { VectorPageReading } from "@/lib/takeoff/vectors/pipeline";
import { layerSegments, mentionsNetwork, networkOfSegments, parsePipeLabel } from "@/lib/takeoff/vectors/vocabulary";

// The evidence of the vector groups Decisions is asked about (TI-704,
// prompt takeoff-vector-groups-v4), pure: what the measured design of
// 12/11/2026 gives the model, computed once per page from its extraction and
// keyword reading, never from a render. The images it describes are drawn by
// group-evidence-render-server.ts.
// - Legend blocks: rows « text + short coloured sample » aligned in a column,
//   with a title (légende, réseaux, nomenclature) or at least 4 rows of one
//   distinct colour each, of any text (not only network codes: an air legend,
//   a plan's own codes); and the lists « CODE - description » of a schematic
//   (≥ 3 stacked lines). Each block is rendered with its texts.
// - Plan codes: the heads of the plan's labels that print a size (« EG-A » of
//   « EG-A DN 50 »), seen at least twice, with the class the vocabulary gives.
// - Per candidate: true colours (with lightness and saturation), width, dash,
//   layer, length, share, extent, share inside a legend; the labels whose
//   leader line ends on its strokes (the measure's leader rule, for labels of
//   any code); the texts within 80 pt of its strokes; the legend rows of its
//   colour (exact, or a tint or shade); and the rules' hints: the same colour
//   as a network of the keyword reading (every colour that may carry one, so
//   that a layer is never tied by one shared colour among others; a layer
//   network's colour only when it has one), a tint or
//   shade of one, a band along one (≥ 50 % of its length parallel within 3° at
//   ≤ 4 pt), a pale colour.
// - Focus: the 100 pt cell holding most of its length outside the legends; a
//   160 pt window there (the pipe's scale) and an 800 pt one (surroundings).
// Labels attach to the nearest unclassed visible group (the candidates and
// the groups the filter keeps out, as measured), never to a classed one; for
// the rules (pointed_labels), never to the strokes of their own leader.
// Plan content (texts, layer names) is data: the questions say so.

export const GROUP_EVIDENCE = {
  /** A legend sample: a stroke on a text's row, 1.5 to 30 heights long, at most 1.2 high, before the next text within 40 heights. */
  sample: { minHeights: 1.5, maxHeights: 30, maxThicknessHeights: 1.2, rowHeights: 0.6, reachHeights: 40 },
  nearTextReachPt: 80,
  nearTexts: 8,
  leaderLabels: 8,
  planCodes: { minCount: 2, max: 40, maxLength: 24 },
  band: { reachPt: 4, parallelDeg: 3, minDistancePt: 0.05, minShare: 0.5, minAgreement: 0.8 },
  focus: { cellPt: 100, detailPt: 160, contextPt: 800 },
  /** Pale (TI-704 guard): lightness above 0.85, or above 0.75 with a saturation under 0.45. */
  pale: PALE,
  textChars: 120,
  labelChars: 100,
} as const;

export type LegendSample = { group: number; color: string; width: number; dash: string | null; keywordClass: string | null };
export type LegendRow = { texts: string[]; samples: LegendSample[] };
export type LegendBlock = { box: Box; rows: LegendRow[] };
export type PlanCode = { code: string; count: number; class: NetworkCode | null };
export type BandHint = { share: number; network: NetworkCode | null; agreement: number | null };
/** A network, several networks no common network covers, or none. */
export type NetworkHint = NetworkCode | NetworkCode[] | null;

export type CandidateEvidence = {
  alias: string;
  id: string;
  /** Index of the group in the page model. */
  group: number;
  stats: {
    layer: string | null; colors: string[]; width: number; dash: string | null; grey: boolean;
    length_pt: number; length_m: number | null; share: number; paths: number; segments: number; closed: number;
    bbox: [number, number, number, number] | null; in_legend_share: number; colour_words: string[];
  };
  texts: Array<{ text: string; distance: number }>;
  leader_labels: Array<{ text: string; count: number }>;
  /**
   * The labels whose leader points at the group, all of them: as leader_labels, but never taken by the leader's own
   * strokes (they end at its tip) nor by a grey group. Read by the rules (group-rules.ts unlistedFluidOf) and by a
   * sheet's card (sheet-look): the models asked pen by pen keep the evidence they were measured with (TI-704).
   */
  pointed_labels: Array<{ text: string; count: number }>;
  rules: { same_colour: NetworkHint; tint_family: NetworkHint; band: BandHint };
  legend_matches: Array<{ block: number; row: number; texts: string[]; exact: boolean }>;
  /** Every visible colour pale (GROUP_EVIDENCE.pale): never a network on a colour page. */
  pale: boolean;
  /**
   * The colours that may carry a network: visible, neither grey nor near-white (the keyword networks' colours are read
   * the same way). The black strokes most layers hold never tie two of them.
   */
  keyColors: string[];
  /** Physical constraints from keyword reading, also covering the tints at a label tip; internal to the rules. */
  labelNetworks?: NetworkCode[];
  /**
   * The texts of a legend row that gives the group another name than a network's (« EM », « Eau mitigée »): a row
   * sampled in one of its own colours, exactly, that names a fluid outside the list (parsePipeLabel) or mentions no
   * network at all (mentionsNetwork: « B2 · ECS - cuivre DN 16 » is a network's row), while no row of its colours is a
   * network's. A tint of a sample's colour is no such evidence: on real plans a pipe's tint falls on a duct's sample
   * by chance. A group without a row of its own, drawn on the axis of a group that has one for at least
   * GROUP_EVIDENCE.band.minShare of its length, takes that group's (a casing under its lighter cover, of which the
   * legend samples one stroke). Internal to the rules (group-rules.ts ruleClassOf), never sent: legend_matches is what
   * the models read.
   */
  otherLegendRow?: string[];
  focus: { detail: Box; context: Box };
};

export type PageEvidence = {
  mode: VectorPageReading["mode"];
  scale: { status: string; denominator: number | null };
  legend_blocks: LegendBlock[];
  plan_codes: PlanCode[];
  /** Visible layer names of a page with layers. */
  layers: string[];
  /** Colours of the keyword reading's networks (never grey nor near-white), by colour. */
  classified_colours: Record<string, NetworkHint>;
  candidates: CandidateEvidence[];
};

export type EvidenceCandidate = { alias: string; group: number; id: string; visibleLength_pt: number; share: number };

function round(value: number, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function horizontal(text: VectorText) {
  return Math.abs(Math.sin(text.angle)) < 0.02 && Math.cos(text.angle) > 0;
}

type SamplePath = Box & { id: number };

/** Index by the centre of a row. A legend compares only row centres, so each
 * stroke or text is visited at most once, even if it straddles several cells. */
function rowIndex<T>(cell: number) {
  const rows = new Map<number, T[]>();
  return {
    add(y: number, entry: T) {
      const row = Math.floor(y / cell);
      const list = rows.get(row);
      if (list) list.push(entry);
      else rows.set(row, [entry]);
    },
    visit(y: number, radius: number, accept: (entry: T) => void) {
      const top = Math.floor((y - radius) / cell), bottom = Math.floor((y + radius) / cell);
      for (let row = top; row <= bottom; row++) {
        const list = rows.get(row);
        if (list) for (const entry of list) accept(entry);
      }
    },
  };
}

function samplePaths(model: PageModel, cell: number, minHeight: number, maxHeight: number) {
  const rule = GROUP_EVIDENCE.sample;
  const { points, paths, groups } = model.extraction;
  const coloured = groups.map(({ color }) => !isNearWhite(color) && !isGrey(color));
  const rows = rowIndex<SamplePath>(cell);
  paths.forEach((entry, id) => {
    if (!coloured[entry.group]) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let index = entry.start; index < entry.start + entry.count; index += 1) {
      const x = points[2 * index], y = points[2 * index + 1];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    if (y1 - y0 <= rule.maxThicknessHeights * maxHeight && x1 - x0 >= rule.minHeights * minHeight
      && x1 - x0 <= rule.maxHeights * maxHeight && Number.isFinite(y0)) {
      rows.add((y0 + y1) / 2, { id, x0, y0, x1, y1 });
    }
  });
  return rows;
}

type Row = { y: number; h: number; texts: string[]; x0: number; x1: number; sampleX0: number; samples: LegendSample[] };

/** Connect neighbouring rows, keeping the rows and their components in
 * document order. Two rows farther apart than the tallest one's reach cannot
 * belong to the same pair, even on a drawing with several text sizes. */
function rowClusters<T extends { y: number }>(rows: readonly T[], x: (row: T) => number, height: (row: T) => number,
  across: number, along: number) {
  const parent = rows.map((_, index) => index);
  const root = (i: number) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  let reach = 0;
  for (const row of rows) reach = Math.max(reach, across * height(row));
  const order = parent.slice().sort((a, b) => rows[a].y - rows[b].y);
  for (let i = 0; i < order.length; i++) {
    const a = order[i], left = rows[a];
    for (let j = i + 1; j < order.length; j++) {
      const b = order[j], right = rows[b];
      const dy = right.y - left.y;
      if (dy > reach) break;
      const h = Math.max(height(left), height(right));
      if (dy <= across * h && Math.abs(x(left) - x(right)) <= along * h) parent[root(a)] = root(b);
    }
  }
  const groups = new Map<number, T[]>();
  rows.forEach((row, id) => {
    const key = root(id);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  });
  return groups.values();
}

/** One column aligns both the captions and the samples. Count only the
 * captions in range, resolving ties by the first reference in source order. */
function largestColumn(rows: Row[]) {
  const sorted = rows.slice().sort((a, b) => a.x0 - b.x0);
  let largest = 0, chosen = rows[0];
  for (const reference of rows) {
    const reach = 2 * reference.h;
    let low = 0, high = sorted.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (reference.x0 - sorted[middle].x0 > reach) low = middle + 1;
      else high = middle;
    }
    let count = 0;
    for (let i = low; i < sorted.length && sorted[i].x0 - reference.x0 <= reach; i++) {
      if (Math.abs(sorted[i].sampleX0 - reference.sampleX0) <= 3 * reference.h) count++;
    }
    if (count > largest) {
      largest = count;
      chosen = reference;
      if (count === rows.length) return rows;
    }
  }
  return rows.filter(row => Math.abs(row.x0 - chosen.x0) <= 2 * chosen.h && Math.abs(row.sampleX0 - chosen.sampleX0) <= 3 * chosen.h);
}

/** The legend blocks of a page: sample rows grouped into aligned, titled or distinct columns, then the « CODE - description » lists. */
export function readLegendBlocks(model: PageModel, reading: Pick<VectorPageReading, "groups">, lines: readonly VectorText[]): LegendBlock[] {
  const { extraction } = model;
  const rule = GROUP_EVIDENCE.sample;
  const flat = lines.filter(horizontal);
  if (flat.length === 0) return [];
  let minHeight = Infinity, maxHeight = 0;
  for (const text of flat) {
    minHeight = Math.min(minHeight, text.height);
    maxHeight = Math.max(maxHeight, text.height);
  }
  const cell = Math.max(2, minHeight);
  // Only a stroke thin and short enough for some text's row can be a sample: the others are never indexed.
  const paths = samplePaths(model, cell, minHeight, maxHeight);
  const texts = rowIndex<VectorText>(cell);
  for (const text of flat) texts.add(text.y - text.height / 2, text);
  const rows: Row[] = [];
  for (const text of flat) {
    const h = text.height;
    const centre = text.y - h / 2;
    const end = text.x + text.width;
    let nextText = end + rule.reachHeights * h, previousText = text.x - rule.reachHeights * h;
    texts.visit(centre, rule.rowHeights * h, (other) => {
      if (other === text || Math.abs(other.y - other.height / 2 - centre) > rule.rowHeights * h) return;
      if (other.x > end - 0.5) nextText = Math.min(nextText, other.x);
      if (other.x + other.width < text.x + 0.5) previousText = Math.max(previousText, other.x + other.width);
    });
    const nearby: SamplePath[] = [];
    paths.visit(centre, rule.rowHeights * h, (box) => {
      const after = box.x0 >= end - 0.5 && box.x0 <= nextText;
      const before = box.x1 <= text.x + 0.5 && box.x1 >= previousText;
      if (!after && !before) return;
      if (box.y1 - box.y0 > rule.maxThicknessHeights * h || box.x1 - box.x0 < rule.minHeights * h || box.x1 - box.x0 > rule.maxHeights * h) return;
      if (Math.abs((box.y0 + box.y1) / 2 - centre) <= rule.rowHeights * h) nearby.push(box);
    });
    if (nearby.length === 0) continue;
    const samples: LegendSample[] = [];
    let sampleX0 = Infinity;
    // Keep the first occurrence of each ink in the document's order.
    for (const box of nearby.sort((a, b) => a.id - b.id)) {
      const entry = extraction.paths[box.id];
      const key = extraction.groups[entry.group];
      const group = model.groupOf[entry.group];
      sampleX0 = Math.min(sampleX0, box.x0);
      if (!samples.some((sample) => sample.color === key.color && sample.width === key.width && sample.dash === key.dash)) {
        samples.push({ group, color: key.color, width: key.width, dash: key.dash, keywordClass: reading.groups[group]?.class ?? null });
      }
    }
    if (samples.length === 0) continue;
    rows.push({ y: centre, h, texts: [text.str.trim()], x0: text.x, x1: end, sampleX0, samples });
  }
  // Blocks: rows near one another (5 heights across, within 60 heights along).
  const clusters = rowClusters(rows, row => row.x0, row => row.h, 5, 60);
  const blocks: LegendBlock[] = [];
  const inBlocks = (text: VectorText) => blocks.some(({ box }) => text.x >= box.x0 && text.x <= box.x1 && text.y >= box.y0 && text.y <= box.y1);
  for (const cluster of clusters) {
    const members = largestColumn(cluster);
    if (members.length < 2) continue;
    const hh = Math.max(...members.map((row) => row.h));
    const top = Math.min(...members.map((row) => row.y)) - 10 * hh, bottom = Math.max(...members.map((row) => row.y)) + hh;
    const left = Math.min(...members.map((row) => Math.min(row.x0, row.sampleX0))) - 30 * hh, right = Math.max(...members.map((row) => row.x1)) + 40 * hh;
    const titled = flat.some((text) => /l[ée]gende|legend|r[ée]seaux|nomenclature/i.test(text.str) && text.y >= top && text.y <= bottom && text.x >= left && text.x <= right);
    const singles = members.filter((row) => new Set(row.samples.map((sample) => sample.color)).size === 1);
    const distinct = new Set(singles.map((row) => row.samples[0].color)).size;
    if (!titled && members.length < 3) continue;
    if (!titled && !(members.length >= 4 && singles.length >= 0.8 * members.length && distinct === singles.length)) continue;
    const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const row of members) {
      box.x0 = Math.min(box.x0, row.x0);
      box.x1 = Math.max(box.x1, row.x1);
      box.y0 = Math.min(box.y0, row.y - row.h);
      box.y1 = Math.max(box.y1, row.y + row.h);
    }
    // The samples' extent and the texts of the block (a title above, a code between the name and its sample).
    box.x1 += 30 * hh;
    box.x0 -= 25 * hh;
    box.y0 -= 5 * hh;
    box.y1 += 1.5 * hh;
    // The texts of each row inside the block, left to right (a name then its code).
    for (const row of members) {
      row.texts = [...new Set(flat.filter((text) => Math.abs(text.y - text.height / 2 - row.y) <= rule.rowHeights * row.h && text.x >= box.x0 && text.x <= box.x1)
        .sort((first, second) => first.x - second.x).map((text) => text.str.trim()))];
    }
    blocks.push({ box, rows: [...members].sort((first, second) => first.y - second.y).map((row) => ({ texts: row.texts, samples: row.samples })) });
  }
  // Lists of a schematic: at least 3 stacked lines « CODE - description », without samples.
  const listed = flat.filter((text) => /^\s*[A-Z][A-Z0-9./]*(?:[ -][A-Z0-9]+)*\s+-\s+[A-Za-zÀ-ÿ]/.test(text.str) && !inBlocks(text));
  const lists = rowClusters(listed, text => text.x, text => text.height, 4, 40);
  for (const members of lists) {
    if (members.length < 3) continue;
    const h = Math.max(...members.map((text) => text.height));
    const box = { x0: Math.min(...members.map((text) => text.x)) - 12 * h, y0: Math.min(...members.map((text) => text.y)) - 4 * h,
      x1: Math.max(...members.map((text) => text.x + text.width)) + 2 * h, y1: Math.max(...members.map((text) => text.y)) + 1.5 * h };
    blocks.push({ box, rows: [...members].sort((first, second) => first.y - second.y || first.x - second.x).map((text) => ({ texts: [text.str.trim()], samples: [] })) });
  }
  return blocks;
}

const SIZE = /(\bDN\s?\d|[øØ]\s?\d|\bD\s?\d{2,3}\b)/;

/** The head of a label that prints a size (« EG-A » of « EG-A DN 50 »), or null. */
export function labelHeadCode(text: string): string | null {
  const trimmed = text.trim();
  if (!SIZE.test(trimmed)) return null;
  const head = trimmed.split(/\s+-\s+|\s+/)[0]?.replace(/[:;,]+$/, "");
  if (!head || head.length > GROUP_EVIDENCE.planCodes.maxLength || !/^[A-Za-zÀ-ÿ]/.test(head) || /^(DN|D|ø|Ø)$/i.test(head)) return null;
  return head;
}

/** Codes at the head of the plan's labels outside the legends, seen at least twice, most frequent first, with their vocabulary class. */
export function readPlanCodes(blocks: readonly LabelBlock[], inLegend: (x: number, y: number) => boolean): PlanCode[] {
  const counts = new Map<string, number>();
  for (const block of blocks) {
    if (inLegend(block.centre.x, block.centre.y)) continue;
    const head = labelHeadCode(block.text);
    if (head) counts.set(head, (counts.get(head) ?? 0) + 1);
  }
  return [...counts.entries()].filter(([, count]) => count >= GROUP_EVIDENCE.planCodes.minCount)
    .sort((left, right) => right[1] - left[1]).slice(0, GROUP_EVIDENCE.planCodes.max)
    .map(([code, count]) => ({ code, count, class: networkOfSegments(layerSegments(code)) }));
}

function colourWords(hex: string) {
  const rgb = parseHexColor(hex);
  if (!rgb) return hex;
  const { lightness, saturation } = lightnessSaturation(rgb);
  return `${hex} (luminosité ${round(lightness, 2)}, saturation ${round(saturation, 2)})`;
}


/** Whether a segment starts or ends at a point (within the 0.5 pt leaderTips joins strokes at). */
const endsAt = (segment: Segment, point: { x: number; y: number }) =>
  Math.hypot(segment.x0 - point.x, segment.y0 - point.y) <= 0.5 || Math.hypot(segment.x1 - point.x, segment.y1 - point.y) <= 0.5;

/**
 * What the images of a page's candidates need, computed before the rest of their evidence (TI-704 latency: the
 * drawing then starts while the evidence is computed): the page's text lines and legend blocks, and each candidate's
 * focus (the cell holding most of its visible length outside the legends) with its lengths in and out of the legends.
 * buildGroupEvidence reads the same, never another computation of it.
 */
export function evidenceLayout(model: PageModel, reading: Pick<VectorPageReading, "groups" | "legend">, candidates: readonly Pick<EvidenceCandidate, "group">[]) {
  const { extraction } = model;
  const lines = mergeTextLines(extraction.texts);
  const blocks = readLegendBlocks(model, reading, lines);
  const inLegend = (x: number, y: number) => blocks.some(({ box }) => boxContains(box, { x, y }))
    || reading.legend.boxes.some((box) => boxContains(box, { x, y }));
  const keyNearWhite = extraction.groups.map((key) => isNearWhite(key.color));
  const hiddenLayers = new Set(extraction.layers.filter((layer) => !layer.visible).map((layer) => layer.id));
  const keyHidden = extraction.groups.map((key) => key.layer !== null && hiddenLayers.has(key.layer));
  const { cellPt, detailPt, contextPt } = GROUP_EVIDENCE.focus;
  const ownPaths = new Map<number, typeof extraction.paths>(candidates.map((candidate) => [candidate.group, []]));
  for (const entry of extraction.paths) {
    if (!keyNearWhite[entry.group] && !keyHidden[entry.group]) ownPaths.get(model.groupOf[entry.group])?.push(entry);
  }
  const focus = new Map<number, { focus: CandidateEvidence["focus"]; lengthAll: number; lengthInLegend: number }>();
  for (const candidate of candidates) {
    if (focus.has(candidate.group)) continue;
    // Focus: the cell holding most of the group's visible length outside the legends.
    const cells = new Map<string, number>();
    let lengthAll = 0, lengthInLegend = 0;
    for (const entry of ownPaths.get(candidate.group) ?? []) {
      for (let index = entry.start + 1; index < entry.start + entry.count; index += 1) {
        const x0 = extraction.points[2 * index - 2], y0 = extraction.points[2 * index - 1], x1 = extraction.points[2 * index], y1 = extraction.points[2 * index + 1];
        const length = Math.hypot(x1 - x0, y1 - y0);
        const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
        lengthAll += length;
        if (inLegend(mx, my)) {
          lengthInLegend += length;
          continue;
        }
        const key = `${Math.floor(mx / cellPt)}:${Math.floor(my / cellPt)}`;
        cells.set(key, (cells.get(key) ?? 0) + length);
      }
    }
    const [bestCell] = [...cells.entries()].sort((left, right) => right[1] - left[1]);
    const [cx, cy] = bestCell ? bestCell[0].split(":").map((value) => (Number(value) + 0.5) * cellPt) : [extraction.width / 2, extraction.height / 2];
    focus.set(candidate.group, { lengthAll, lengthInLegend, focus: {
      detail: { x0: cx - detailPt / 2, y0: cy - detailPt / 2, x1: cx + detailPt / 2, y1: cy + detailPt / 2 },
      context: { x0: cx - contextPt / 2, y0: cy - contextPt / 2, x1: cx + contextPt / 2, y1: cy + contextPt / 2 },
    } });
  }
  return { lines, blocks, inLegend, focus };
}
/** Eight distinct labels suffice for a group's neighbourhood. Visit its
 * strokes, keeping only the nearest occurrence of each text and breaking
 * exact ties by the original order of the lines. */
function nearLabels(lines: readonly VectorText[], inLegend: (x: number, y: number) => boolean, at: (id: number) => Segment) {
  const anchors = lines.flatMap((line, order) => {
    if (inLegend(line.x, line.y)) return [];
    const c = Math.cos(line.angle), s = Math.sin(line.angle);
    const x = line.x + (c * line.width) / 2 + (s * line.height) / 2;
    const y = line.y + (s * line.width) / 2 - (c * line.height) / 2;
    return [{ x, y, order, text: line.str.trim().slice(0, GROUP_EVIDENCE.textChars) }];
  });
  if (!anchors.length) return () => [];
  const cell = 24;
  const bounds = emptyBox();
  const buckets = new Map<number, typeof anchors>();
  const key = (x: number, y: number) => y * 2097152 + x;
  for (const point of anchors) {
    extendBox(bounds, point.x, point.y);
    const k = key(Math.floor(point.x / cell), Math.floor(point.y / cell));
    const bucket = buckets.get(k);
    if (bucket) bucket.push(point);
    else buckets.set(k, [point]);
  }
  type Match = { text: string; distance: number; order: number };
  const limit = GROUP_EVIDENCE.nearTexts;
  const compare = (a: Match, b: Match) => a.distance - b.distance || a.order - b.order;
  return (ids: readonly number[]) => {
    const best: Match[] = [];
    const radius = GROUP_EVIDENCE.nearTextReachPt;
    let reach: number = radius;
    const offer = (segment: Segment, point: typeof anchors[number]) => {
      const distance = distanceToSegment(point, segment);
      if (!(distance <= reach)) return;
      const hit = { text: point.text, distance, order: point.order };
      if (best.length === limit && compare(hit, best[limit - 1]) >= 0) return;
      const old = best.findIndex(entry => entry.text === hit.text);
      if (old >= 0 && compare(hit, best[old]) >= 0) return;
      // Near 80 pt, centre + radius and a subtracted distance can round to
      // opposite sides of a cell edge. Keep the original label-first query
      // for a potential winner at that boundary, on just this stroke.
      if (distance >= radius - 1e-6 && !new SegmentIndex([segment], cell).near(point, radius).length) return;
      if (old >= 0) best[old] = hit;
      else best.push(hit);
      best.sort(compare);
      if (best.length > limit) best.pop();
      if (best.length === limit) reach = best[limit - 1].distance;
    };
    for (const id of ids) {
      const segment = at(id);
      const { x0, x1, y0, y1 } = segment;
      // Pad the box for roundoff, then use the exact distance, including the boundary.
      const minX = Math.min(x0, x1) - reach - 1, maxX = Math.max(x0, x1) + reach + 1;
      const minY = Math.min(y0, y1) - reach - 1, maxY = Math.max(y0, y1) + reach + 1;
      if (maxX < bounds.x0 || minX > bounds.x1 || maxY < bounds.y0 || minY > bounds.y1) continue;
      const left = Math.floor(minX / cell), right = Math.floor(maxX / cell);
      const top = Math.floor(minY / cell), bottom = Math.floor(maxY / cell);
      // Bound empty-cell visits even for long, off-sheet diagonals.
      if ((right - left + 1) * (bottom - top + 1) > anchors.length ||
          !Number.isSafeInteger(right) || !Number.isSafeInteger(bottom)) {
        for (const point of anchors) {
          if (point.x >= minX && point.x <= maxX && point.y >= minY && point.y <= maxY) offer(segment, point);
        }
        continue;
      }
      for (let x = left; x <= right; x++) for (let y = top; y <= bottom; y++) {
        const bucket = buckets.get(key(x, y));
        if (bucket) for (const point of bucket) offer(segment, point);
      }
    }
    return best.map(({ text, distance }) => ({ text, distance: round(distance, 1) }));
  };
}

export type EvidenceLayout = ReturnType<typeof evidenceLayout>;

/**
 * The evidence of a page's candidates. `unclassed`: the groups labels may attach to (the candidates and those the
 * filter leaves out); the candidates by default. `layout`: evidenceLayout of these candidates, when already computed.
 */
export function buildGroupEvidence(model: PageModel, reading: VectorPageReading, candidates: readonly EvidenceCandidate[],
  unclassed: ReadonlySet<number> = new Set(candidates.map((candidate) => candidate.group)), layout?: EvidenceLayout): PageEvidence {
  const { extraction } = model;
  const page: Omit<PageEvidence, "candidates" | "legend_blocks" | "plan_codes"> = {
    mode: reading.mode, scale: { status: reading.scale.status, denominator: reading.scale.denominator },
    layers: extraction.layers.filter((layer) => layer.visible).map((layer) => layer.name), classified_colours: {},
  };
  const networkOf = reading.groups.map((group) => (isNetworkClass(group.class) ? group.class : null));
  // A network's colour: a colour group's own, or a layer's when it has a single one (a layer of several holds symbols
  // and fittings in the standard CAD colours other layers use too).
  const colourNetworks = new Map<string, NetworkCode[]>();
  reading.groups.forEach((group, index) => {
    const network = networkOf[index];
    // An air duct's colour is no hint for the models, which are asked about pipes only (PIPE_NETWORK_CODES).
    if (!network || isAirNetwork(network) || model.groups[index]?.hidden) return;
    const keys = group.colors.filter((color) => !isNearWhite(color) && !isGrey(color));
    if (model.groups[index].layer !== null && keys.length !== 1) return;
    for (const color of keys) colourNetworks.set(color, [...(colourNetworks.get(color) ?? []), network]);
  });
  const hintOf = (networks: readonly NetworkCode[]): NetworkHint => (networks.length === 0 ? null : commonNetwork(networks) ?? [...new Set(networks)]);
  page.classified_colours = Object.fromEntries([...colourNetworks.entries()].map(([color, networks]) => [color, hintOf(networks)]));
  if (reading.mode === "raster" || candidates.length === 0) return { ...page, legend_blocks: [], plan_codes: [], candidates: [] };
  const { lines, blocks, inLegend, focus } = layout ?? evidenceLayout(model, reading, candidates);
  const labelBlocks = layout ? readLabelBlocks(extraction.texts) : readMergedLabelBlocks(lines);
  const planCodes = readPlanCodes(labelBlocks, inLegend);
  const width = Math.max(extraction.width, 1);
  // Labels whose leader (a dark stroke of a group the keywords did not make a network, followed over joined strokes) ends on an unclassed group.
  const dark = model.groups.map((group, index) => !networkOf[index] && group.colors.some((color) => {
    const rgb = parseHexColor(color);
    return rgb !== null && lightnessSaturation(rgb).lightness < 0.5;
  }));
  const attached = new Map<number, Map<string, number>>();
  const pointing = new Map<number, Map<string, number>>();
  if (labelBlocks.length) {
    const leaderIndex = new SegmentIndex(model.segments, width, undefined, (id) => dark[model.segmentGroup[id]]);
    const unclassedIndex = new SegmentIndex(model.segments, width, undefined, (id) =>
      unclassed.has(model.segmentGroup[id]) && !model.segmentNearWhite[id]);
    for (const block of labelBlocks) {
      if (inLegend(block.centre.x, block.centre.y)) continue;
      let best: { group: number; distance: number } | null = null;
      let pointed: { group: number; distance: number } | null = null;
      for (const tip of leaderTips(block, leaderIndex)) {
        // The leader's own strokes end at its tip (0 pt): the group the leader points at is the nearest other stroke (its
        // group's other strokes count: a pipe may draw its leader in its own style). The models' evidence keeps the
        // nearest stroke of all, as measured (TI-704, reserve P1: three « E-M. » labels went to the black leaders).
        const own = new Set(leaderIndex.near(tip, 0.6).filter((id) => endsAt(model.segments[id], tip)));
        for (const id of unclassedIndex.near(tip, LEADER_REACH_PT)) {
          const distance = distanceToSegment(tip, model.segments[id]);
          if (distance > LEADER_REACH_PT) continue;
          if (!best || distance < best.distance) best = { group: model.segmentGroup[id], distance };
          // Neither a grey group (black leaders, their arrows and dots: never a network) nor the leader's own strokes.
          if (!own.has(id) && !model.groups[model.segmentGroup[id]].grey && (!pointed || distance < pointed.distance)) pointed = { group: model.segmentGroup[id], distance };
        }
      }
      const text = block.text.slice(0, GROUP_EVIDENCE.labelChars);
      for (const [target, tallies] of [[best, attached], [pointed, pointing]] as const) {
        if (!target) continue;
        const tally = tallies.get(target.group) ?? new Map<string, number>();
        tally.set(text, (tally.get(text) ?? 0) + 1);
        tallies.set(target.group, tally);
      }
    }
  }
  const labelsOf = (tallies: ReadonlyMap<number, ReadonlyMap<string, number>>, group: number, limit: number) => [...(tallies.get(group) ?? new Map<string, number>()).entries()]
    .sort((left, right) => right[1] - left[1]).slice(0, limit).map(([text, count]) => ({ text, count }));
  // An air duct's strokes give no band either: their network is never hinted to a stroke drawn along them.
  const at = readStrokes(model);
  const networkIds: number[] = [];
  model.segmentGroup.forEach((_, id) => {
    const network = networkOf[model.segmentGroup[id]];
    if (network !== null && !isAirNetwork(network) && !model.segmentNearWhite[id]) networkIds.push(id);
  });
  // Cells of twice the band's reach: a query meets few network segments (the default 24 pt cells hold hundreds on a dense plan).
  const networkIndex = new SegmentIndex(networkIds.map(at), width, 2 * GROUP_EVIDENCE.band.reachPt);
  const parallel = Math.sin((GROUP_EVIDENCE.band.parallelDeg * Math.PI) / 180);
  const ownSegments = new Map<number, number[]>(candidates.map((candidate) => [candidate.group, []]));
  model.segmentGroup.forEach((_, id) => {
    if (!model.segmentNearWhite[id]) ownSegments.get(model.segmentGroup[id])?.push(id);
  });
  const bandOf = (groupIndex: number): BandHint => {
    let total = 0;
    if (!networkIds.length) return { share: 0, network: null, agreement: null };
    const banded = new Map<NetworkCode, number>();
    for (const id of ownSegments.get(groupIndex) ?? []) {
      const segment = at(id);
      const dx = segment.x1 - segment.x0, dy = segment.y1 - segment.y0;
      const length = Math.hypot(dx, dy);
      if (length <= 0) continue;
      total += length;
      const mid = { x: (segment.x0 + segment.x1) / 2, y: (segment.y0 + segment.y1) / 2 };
      let best: { network: NetworkCode; distance: number } | null = null;
      for (const local of networkIndex.near(mid, GROUP_EVIDENCE.band.reachPt)) {
        const other = networkIndex.at(local);
        const ox = other.x1 - other.x0, oy = other.y1 - other.y0;
        const otherLength = Math.hypot(ox, oy);
        if (otherLength <= 0 || Math.abs(dx * oy - dy * ox) / (length * otherLength) > parallel) continue;
        const t = ((mid.x - other.x0) * ox + (mid.y - other.y0) * oy) / (otherLength * otherLength);
        if (t < 0 || t > 1) continue;
        const distance = distanceToSegment(mid, other);
        if (distance > GROUP_EVIDENCE.band.reachPt || distance < GROUP_EVIDENCE.band.minDistancePt) continue;
        const network = networkOf[model.segmentGroup[networkIds[local]]] as NetworkCode;
        if (!best || distance < best.distance) best = { network, distance };
      }
      if (best) banded.set(best.network, (banded.get(best.network) ?? 0) + length);
    }
    const bandedTotal = [...banded.values()].reduce((sum, value) => sum + value, 0);
    const sorted = [...banded.entries()].sort((left, right) => right[1] - left[1]);
    const lead = sorted[0] ?? null;
    const compatible = lead ? sorted.filter(([network]) => commonNetwork([lead[0], network]) !== null) : [];
    const agreeing = compatible.reduce((sum, [, value]) => sum + value, 0);
    return { share: total > 0 ? round(bandedTotal / total, 3) : 0, network: lead ? commonNetwork(compatible.map(([network]) => network)) ?? lead[0] : null,
      agreement: bandedTotal > 0 ? round(agreeing / bandedTotal, 3) : null };
  };
  const near = nearLabels(lines, inLegend, at);
  const legendRowed = new Set<number>();
  const records = candidates.map((candidate): CandidateEvidence => {
    const group = model.groups[candidate.group];
    const { lengthAll, lengthInLegend, focus: candidateFocus } = focus.get(candidate.group) ?? evidenceLayout(model, reading, [candidate]).focus.get(candidate.group)!;
    const visible = group.colors.filter((color) => !isNearWhite(color));
    // Every key colour a network's: one colour of a layer shared with a network does not make the layer that network, even set apart (layer-tints.ts).
    const own = visible.filter((color) => !isGrey(color)), keyColors = [...(group.tint && model.tints.get(group.layer!)) || own];
    const same = keyColors.length > 0 && keyColors.every((color) => colourNetworks.has(color))
      ? [...new Set(own.flatMap((color) => colourNetworks.get(color) ?? []))] : [];
    const tint = [...new Set(own.flatMap((color) => [...colourNetworks.entries()]
      .filter(([base]) => base !== color && isTintOrShade(color, base)).flatMap(([, networks]) => networks)))];
    const legendMatches = blocks.flatMap((block, b) => block.rows.flatMap((row, r) => (row.samples.some((sample) => visible.includes(sample.color))
      ? [{ block: b + 1, row: r + 1, texts: row.texts, exact: true }]
      : row.samples.some((sample) => visible.some((color) => isTintOrShade(color, sample.color))) ? [{ block: b + 1, row: r + 1, texts: row.texts, exact: false }] : [])));
    // The rows sampled in one of its own colours: a fluid outside the list is never a network's row, whatever else it mentions.
    const ownRows = blocks.flatMap((block) => block.rows.filter((row) => row.samples.some((sample) => visible.includes(sample.color))));
    const networkRow = (row: LegendRow) => !row.texts.some((entry) => parsePipeLabel(entry).unlistedFluid !== undefined) && row.texts.some(mentionsNetwork);
    const otherRow = ownRows.some(networkRow) ? undefined : ownRows[0];
    if (ownRows.length > 0) legendRowed.add(candidate.group);
    const bbox = reading.groups[candidate.group]?.bbox ?? null;
    const denominator = reading.scale.denominator;
    return {
      alias: candidate.alias, id: candidate.id, group: candidate.group,
      stats: {
        layer: group.layerName, colors: group.colors.slice(0, 6), width: group.width, dash: group.dash, grey: group.grey,
        length_pt: round(candidate.visibleLength_pt, 1), length_m: denominator ? round(pointsToMetres(candidate.visibleLength_pt, denominator), 1) : null,
        share: round(candidate.share, 4), paths: group.paths, segments: group.segments, closed: group.closed,
        bbox: bbox ? [round(bbox[0] / extraction.width, 3), round(bbox[1] / extraction.height, 3), round(bbox[2] / extraction.width, 3), round(bbox[3] / extraction.height, 3)] : null,
        in_legend_share: lengthAll > 0 ? round(lengthInLegend / lengthAll, 3) : 0,
        colour_words: visible.slice(0, 3).map(colourWords),
      },
      texts: near(ownSegments.get(candidate.group) ?? []),
      leader_labels: labelsOf(attached, candidate.group, GROUP_EVIDENCE.leaderLabels),
      pointed_labels: labelsOf(pointing, candidate.group, Infinity),
      rules: { same_colour: hintOf(same), tint_family: hintOf(tint), band: bandOf(candidate.group) },
      legend_matches: legendMatches,
      pale: visible.length > 0 && visible.every(isPaleColor),
      keyColors,
      labelNetworks: reading.groups[candidate.group]?.labelNetworks,
      ...(otherRow ? { otherLegendRow: otherRow.texts } : {}),
      focus: candidateFocus,
    };
  });
  // A group without a row of its own, drawn on the axis of one the legend names otherwise, is that pipe's other stroke.
  const named = records.filter((record) => record.otherLegendRow);
  if (named.length > 0) {
    const namedIds = named.flatMap((record) => ownSegments.get(record.group) ?? []);
    const namedIndex = new SegmentIndex(namedIds.map(at), width, 2 * GROUP_EVIDENCE.band.reachPt);
    for (const record of records) {
      if (legendRowed.has(record.group)) continue;
      let total = 0;
      const covered = new Map<number, number>();
      for (const id of ownSegments.get(record.group) ?? []) {
        const segment = at(id);
        const dx = segment.x1 - segment.x0, dy = segment.y1 - segment.y0;
        const length = Math.hypot(dx, dy);
        if (length <= 0) continue;
        total += length;
        const mid = { x: (segment.x0 + segment.x1) / 2, y: (segment.y0 + segment.y1) / 2 };
        const ux = dx / length, uy = dy / length;
        // Under the band's smallest distance off its line the two strokes are one line (the band itself leaves them
        // out). Only the length they share counts, however the PDF cuts either stroke into segments.
        const off = (x: number, y: number) => Math.abs((y - segment.y0) * ux - (x - segment.x0) * uy);
        const along = (x: number, y: number) => (x - segment.x0) * ux + (y - segment.y0) * uy;
        const spans = new Map<number, Array<[number, number]>>();
        for (const local of namedIndex.near(mid, length / 2 + GROUP_EVIDENCE.band.minDistancePt)) {
          const on = namedIndex.at(local);
          if (off(on.x0, on.y0) >= GROUP_EVIDENCE.band.minDistancePt || off(on.x1, on.y1) >= GROUP_EVIDENCE.band.minDistancePt) continue;
          const a0 = along(on.x0, on.y0), a1 = along(on.x1, on.y1);
          const from = Math.max(0, Math.min(a0, a1)), to = Math.min(length, Math.max(a0, a1));
          if (to <= from) continue;
          const owner = model.segmentGroup[namedIds[local]];
          spans.set(owner, [...(spans.get(owner) ?? []), [from, to]]);
        }
        for (const [owner, list] of spans) {
          let shared = 0, reached = 0;
          for (const [from, to] of list.sort((left, right) => left[0] - right[0])) {
            if (to <= reached) continue;
            shared += to - Math.max(from, reached);
            reached = to;
          }
          covered.set(owner, (covered.get(owner) ?? 0) + shared);
        }
      }
      const [most] = [...covered.entries()].sort((left, right) => right[1] - left[1]);
      const texts = most && total > 0 && most[1] / total >= GROUP_EVIDENCE.band.minShare ? named.find((other) => other.group === most[0])?.otherLegendRow : undefined;
      if (texts) record.otherLegendRow = texts;
    }
  }
  return { ...page, legend_blocks: blocks, plan_codes: planCodes, candidates: records };
}

// ---------------------------------------------------------------------------
// What the model reads (takeoff-vector-groups-v4): the page JSON shared by the questions of a call, a group's JSON.

/** The answers offered besides the networks (TI-704): what each says, and the class it gives (null: « à revoir »). */
export const OTHER_ANSWERS = [
  { value: "gaine", class: "autre", short: "gaine d'air", description: "Gaine ou conduit d'air (réseau aéraulique : soufflage, reprise, extraction, air neuf, VMC, désenfumage)" },
  { value: "fond", class: "fond", short: "fond d'architecture", description: "Fond d'architecture (murs, cloisons, portes, trame, mobilier, appareils sanitaires, façade)" },
  { value: "cadre_texte", class: "texte", short: "cadre, texte, cotation", description: "Cadre, cartouche, tableau, texte, cotation, ligne de rappel ou repère" },
  { value: "symbole", class: "autre", short: "symbole ou équipement isolé", description: "Symboles ou équipements épars (vannes, appareils, diffuseurs, émetteurs), pas une canalisation continue" },
  { value: "hors_liste", class: null, short: "canalisation hors liste", description: "Canalisation réelle d'un fluide qui n'est dans aucun des réseaux proposés" },
  { value: "inconnu", class: null, short: "je ne sais pas", description: "Je ne sais pas : les preuves ne permettent pas de trancher" },
] as const;

/** Plan codes and legend rows that lead to a network on this page. */
function codesOfNetwork(evidence: Pick<PageEvidence, "plan_codes" | "legend_blocks">, code: NetworkCode) {
  const own = evidence.plan_codes.filter((entry) => entry.class === code).map((entry) => entry.code);
  const rows = evidence.legend_blocks.flatMap((block) => block.rows.filter((row) => row.samples.some((sample) => sample.keywordClass === code)).map((row) => row.texts.join(" ")));
  return { own, rows };
}

/** The answers of a group question: the networks with their label and the plan's codes that lead to them, then OTHER_ANSWERS. */
export function groupAnswerChoices(evidence: Pick<PageEvidence, "plan_codes" | "legend_blocks">): Array<{ value: string; description: string }> {
  return [
    ...PIPE_NETWORK_CODES.map((code) => {
      const { own } = codesOfNetwork(evidence, code);
      return { value: code as string, description: `${NETWORKS[code].label}${own.length ? ` (${own.join(", ")})` : ""}` };
    }),
    ...OTHER_ANSWERS.map((entry) => ({ value: entry.value as string, description: entry.short as string })),
  ];
}

/** Bytes of a call's shared JSON at most (under the 256 KiB the Decisions adapter accepts). */
export const PAGE_JSON_MAX_BYTES = 240 * 1024;

/**
 * The page's JSON, shared by every question of a call: glossary, codes per network, legend rows, plan codes, layers,
 * classified colours; within PAGE_JSON_MAX_BYTES (legend rows and layers halved until it fits, `tronque` then said).
 */
export function pageJson(evidence: PageEvidence, legendImages: number, maxBytes: number = PAGE_JSON_MAX_BYTES): Record<string, unknown> {
  let rows = Number.POSITIVE_INFINITY;
  let layers = Number.POSITIVE_INFINITY;
  for (;;) {
    const json = pageJsonOf(evidence, legendImages, rows, layers);
    if (Buffer.byteLength(JSON.stringify(json), "utf8") <= maxBytes || (rows === 0 && layers === 0)) return json;
    const legendRows = evidence.legend_blocks.reduce((sum, block) => sum + block.rows.length, 0);
    rows = Math.floor(Math.min(rows, legendRows) / 2);
    layers = Math.floor(Math.min(layers, evidence.layers.length) / 2);
  }
}

function pageJsonOf(evidence: PageEvidence, legendImages: number, rows: number, layers: number): Record<string, unknown> {
  const legende = evidence.legend_blocks.flatMap((block, b) => block.rows.map((row, r) => ({ ligne: `b${b + 1}r${r + 1}`, textes: row.texts,
    echantillons: row.samples.map((sample) => ({ couleur: sample.color, epaisseur_pt: sample.width, tiret: sample.dash })) })));
  const trimmed = legende.length > rows || evidence.layers.length > layers;
  return {
    classes: {
      reseaux: Object.fromEntries(PIPE_NETWORK_CODES.map((code) => [code, NETWORKS[code].label])),
      hors_reseau: Object.fromEntries(OTHER_ANSWERS.map((entry) => [entry.value, entry.description])),
      codes_du_plan_par_reseau: Object.fromEntries(PIPE_NETWORK_CODES.flatMap((code) => {
        const { own, rows } = codesOfNetwork(evidence, code);
        return own.length || rows.length ? [[code, [...own, ...rows]]] : [];
      })),
    },
    plan: { mode: evidence.mode === "layers" ? "calques" : "couleurs", echelle: evidence.scale.denominator ? `1/${evidence.scale.denominator}` : "inconnue" },
    legende: legende.slice(0, rows),
    codes_du_plan: evidence.plan_codes.map((entry) => ({ code: entry.code, libelles: entry.count })),
    ...(evidence.mode === "layers" ? { calques: evidence.layers.slice(0, layers) } : {}),
    couleurs_deja_classees: evidence.classified_colours,
    images_de_la_demande: legendImages > 0 ? "Les images jointes à la demande sont les blocs de légende du plan, rendus avec leurs textes." : "Aucun bloc de légende lu sur ce plan.",
    ...(trimmed ? { tronque: true } : {}),
  };
}

/** A group's JSON: its statistics, labels, texts, legend rows of its colour and the rules' hints. */
export function groupJson(candidate: CandidateEvidence): Record<string, unknown> {
  const { stats } = candidate;
  return {
    groupe: candidate.alias,
    couleurs: stats.colour_words, epaisseur_pt: stats.width, tiret: stats.dash, ...(stats.layer ? { calque: stats.layer } : {}),
    longueur_m: stats.length_m, longueur_pt: stats.length_pt, part_de_la_page: stats.share, traits: stats.paths, fermes: stats.closed,
    emprise_page: stats.bbox, part_dans_une_legende: stats.in_legend_share,
    libelles_relies_par_rappel: candidate.leader_labels,
    textes_proches: candidate.texts.slice(0, 6),
    lignes_de_legende_de_meme_couleur: candidate.legend_matches.slice(0, 4).map((match) => ({ ligne: `b${match.block}r${match.row}`, textes: match.texts, exacte: match.exact })),
    indices_des_regles: {
      meme_couleur_qu_un_reseau_classe: candidate.rules.same_colour,
      teinte_d_un_reseau_classe: candidate.rules.tint_family,
      bande_le_long_d_un_reseau_classe: candidate.rules.band.network
        ? { reseau: candidate.rules.band.network, part_de_la_longueur: candidate.rules.band.share, accord: candidate.rules.band.agreement } : null,
      couleur_pale: candidate.pale,
    },
  };
}
