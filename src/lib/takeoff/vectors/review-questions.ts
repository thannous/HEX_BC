import type { NetworkCode, PipeNetworkCode } from "@/lib/takeoff/trade-keys";
import { isAirNetwork, NETWORK_CODES } from "@/lib/takeoff/trade-keys";
import { candidateFilterReasons, type CandidateFilterReason } from "@/lib/takeoff/vectors/candidate-filter";
import { acceptedConfidence, dismissedGroups, isMarked, isMeasuredNetwork, LABEL_AGREEMENT, undecidedGroups } from "@/lib/takeoff/vectors/classify";
import { areFrankColors, hueOf, isGrey, isPen } from "@/lib/takeoff/vectors/colors";
import { boxContains, distanceToSegment, emptyBox, extendBox, orientation, orientationGap, polylineLength, SegmentIndex, segmentLength, textFrame, type Box, type Segment } from "@/lib/takeoff/vectors/geometry";
import { mergeTextLines, readMergedLabelBlocks, type LabelBlock } from "@/lib/takeoff/vectors/labels";
import { commonNetwork, isTintOrShade, networksJoin } from "@/lib/takeoff/vectors/legend";
import { readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";
import type { VectorPageReading } from "@/lib/takeoff/vectors/pipeline";
import { besideName } from "@/lib/takeoff/vectors/pipe-names";
import { airMayBePipes, networksNamedAnywhere, normalizeToken, ownLayer, saysNotToLay } from "@/lib/takeoff/vectors/vocabulary";

// What a member is asked of a sheet, and in what order: the pens (or layers) the reading leaves without a network. The
// member's answer is a correspondence (user-correspondence.ts): a group of the page, and its network, or « Ne pas compter ».
// - One question per convention of the office: a layer copied by floor, a legend row drawn with several widths, and across
//   sheets the same pen or layer (officeQuestions).
// - Ranked by the pipe an answer probably frees, not by the ink: the length drawn in straight runs, times how much of the
//   evidence of a pipe the pen carries. A pen that is almost surely no pipe is no question: it is told in `aside`, pen by
//   pen, with its reason, and a member may still answer it. So is a pen a model said to be no pipe.
// - What the legend or a layer says nobody has to lay (classify.ts isMarked) is set aside too, whatever its length, with the
//   network it names. Where the layer's words may speak of the place, the member is asked.
// - A colour printed as wide filled lines is asked however little it covers: a pipe drawn at its true width, or the arrows
//   of a flow, or a fire wall. Only the member can tell.
// - With the likeliest network and what says so, for the member to confirm. Nothing is chosen for them.
// The sheet is read WITHOUT the member's own answers (pipeline.ts `withoutMember`): what was asked or set aside before an
// answer still is after it, whatever the answer. The screen takes the answered ones out.
// Nothing here classes or measures anything: an unanswered question stays « à revoir ».

/** What a member says of a group: its network, or « Ne pas compter » (« autre »). */
export type ReviewAnswer = NetworkCode | "autre";
/** What the questions read of a page: its groups as classed without the member, never its measure. */
export type ReviewedSheet = { model: PageModel; reading: Pick<VectorPageReading, "mode" | "legend" | "groups"> };

export const PIPE_SIGNS = ["status", "labels", "layer", "legend", "tint", "same", "few"] as const;
/** One thing the plan says of these strokes: a pipe, and its network when it names one. `count`: how many labels say it.
 *  `few`: labels too few to prove anything; they are said to the member, and rank nothing. `status`: its layer, which may also
 *  say that nobody has to lay it. */
export type PipeSign = { kind: (typeof PIPE_SIGNS)[number]; network: NetworkCode | null; count: number };
/** What the sheet says of these strokes: the network it proves, or null (« du tuyau, mais lequel ? »), and the networks to offer first. */
export type ReviewProposal = { network: NetworkCode | null; evidence: PipeSign[]; choices: NetworkCode[] };
export type ReviewQuestion = {
  /** The groups one answer names, the longest first. */
  ids: string[];
  /** The office's convention: the same on every sheet that draws it. */
  convention: string;
  /** Ink of the groups, and the pipe an answer probably frees, in page points. */
  length_pt: number;
  probable_pt: number;
  proposal: ReviewProposal | null;
  /** Where its strokes stand and how long they are, the same on every sheet for a frame or a title block; null when it does not
   *  stand where they do (`aroundPlan`), or when one thing on the sheet says it is a pipe. */
  print: string | null;
  /** Its colour is that of several networks in the legend: the strokes a label names keep that network, whatever the answer. */
  shared: boolean;
};
export type ReviewAside = {
  id: string;
  convention: string;
  reason: string;
  length_pt: number;
  /** False where an answer would not count: labels already say its strokes, one by one. */
  answerable: boolean;
  /** The plan says nobody has to lay it: the pipe networks it names. */
  existing?: PipeNetworkCode[];
};

export const ASIDE_REASONS = {
  tail: "très peu de tuyau possible", model: "l’IA a répondu : pas du tuyau", labels: "ses étiquettes nomment plusieurs réseaux", title: "même dessin sur plusieurs feuilles : cadre ou cartouche",
  backdrop: "gris ou noir, sans plus d’étiquettes que le reste du plan", small: "moins d’un millième des traits de la feuille",
  layer: "dit par le calque", legend: "dit par la légende",
} as const;

/** Shortest straight run that counts as drawing, in points. */
const RUN_MIN_PT = 14;
/** Longest blank inside a run, in points: a short one, or one no longer than the dash before it (a dashed pipe is one run). */
const RUN_GAP_PT = 6, DASH_GAP_PT = 20;
/** A label names the run it lies along, within this many text heights. */
const LABEL_REACH_HEIGHTS = 2.5;
/** Labels a pen needs, and how many times more than its share of the drawing, to be a labelled pipe and no backdrop. */
const LABELS_MIN = 2, LABELS_LIFT = 4;
/** Straight runs that wide filled lines of one colour need to be asked, and not taken for a mark. */
const WIDE_RUNS = 3;

/**
 * The coloured pens drawn mostly as wide filled lines (extraction.ts `body`): pipes at their true width, and also arrows and
 * fire walls. A layer is none: its name speaks for it.
 */
function widePens({ extraction: { groups: styles, paths, points }, groups, groupOf }: PageModel): ReadonlySet<number> {
  const wide = groups.map(() => 0);
  if (styles.some(({ body }) => body)) for (const { group, start, count } of paths) if (styles[group].body) wide[groupOf[group]] += polylineLength(points, start, count);
  return new Set(groups.flatMap(({ layer, grey, length_pt }, group) => (layer === null && !grey && wide[group] > length_pt / 2 ? [group] : [])));
}

/** The straight runs of each group, pieces on one line joined over short blanks. */
function straightRuns(model: PageModel, reading: ReviewedSheet["reading"]) {
  const lines = new Map<number, Map<number, [number, number][]>>();
  const strokeAt = readStrokes(model);
  model.segmentGroup.forEach((group, id) => {
    const segment = strokeAt(id), { x0, y0, x1, y1 } = segment;
    if (model.segmentNearWhite[id] || segmentLength(segment) < 0.05) return;
    if (reading.legend.boxes.some((box) => boxContains(box, { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }))) return;
    const turn = Math.round(orientation(segment) / DEGREE) % 180, cos = Math.cos(turn * DEGREE), sin = Math.sin(turn * DEGREE);
    const line = turn + 180 * (Math.round(((y0 + y1) * cos - (x0 + x1) * sin) / 2 / LINE_PT) + LINES);
    const from = x0 * cos + y0 * sin, to = x1 * cos + y1 * sin;
    let own = lines.get(group);
    if (!own) lines.set(group, own = new Map());
    const pieces = own.get(line);
    if (pieces) pieces.push([Math.min(from, to), Math.max(from, to)]);
    else own.set(line, [[Math.min(from, to), Math.max(from, to)]]);
  });
  const runs: Segment[] = [], owner: number[] = [];
  for (const [group, own] of lines) for (const [line, pieces] of own) {
    const turn = line % 180, cos = Math.cos(turn * DEGREE), sin = Math.sin(turn * DEGREE), across = (Math.floor(line / 180) - LINES) * LINE_PT;
    pieces.sort((left, right) => left[0] - right[0]);
    let [from, to] = pieces[0], dash = to - from;
    const close = () => {
      if (to - from < RUN_MIN_PT) return;
      runs.push({ x0: from * cos - across * sin, y0: from * sin + across * cos, x1: to * cos - across * sin, y1: to * sin + across * cos });
      owner.push(group);
    };
    for (const [start, end] of pieces) {
      if (start - to > Math.max(RUN_GAP_PT, Math.min(DASH_GAP_PT, dash))) {
        close();
        from = start;
        to = end;
      } else to = Math.max(to, end);
      dash = end - start;
    }
    close();
  }
  return { runs, owner };
}
const DEGREE = Math.PI / 180, LINE_PT = 0.8, LINES = 100_000;

type Evidence = {
  /** The straight runs of the pen, as the plan draws them back. */
  runs: Segment[];
  /** Straight length, each pipe drawn by its two edges counted once. */
  straight: number;
  /** Labels lying along the pen: how many, and the networks they name; then the networks of those a leader anchors on it. */
  labels: number; named: NetworkCode[]; led: NetworkCode[];
  /** The networks its line writes in its own gaps (« — EU Ø 200 — »), and how many labels along it print the size of a pipe to lay. */
  written: NetworkCode[]; sized: number;
  /** Whether it carries far more labels than its share of the drawing. */
  labelled: boolean;
  /** Whether one of its labels is there by no chance: enough to ask what the pen is, not to say it (`fewLabels`). */
  spoken: boolean;
};

/**
 * The pens whose line writes this name in its gap: a stroke ends on each side of the name, on its axis, and none goes on
 * under it, as the lines of a hatch or of a ceiling do.
 */
function writersOf(block: LabelBlock, strokes: SegmentIndex, penOf: readonly number[]): number[] {
  const { left, right } = besideName(block, strokes), after = new Set(right.map((id) => penOf[id]));
  const both = [...new Set(left.map((id) => penOf[id]))].filter((group) => after.has(group));
  if (both.length === 0) return [];
  const { centre, height, glyphs: [{ width }] } = block, { cos, sin } = textFrame(block.angle), half = (width - height) / 2;
  const under = new Set(strokes.near(centre, width / 2).filter((id) => {
    const { x0, y0, x1, y1 } = strokes.segments[id], ends = [[x0 - centre.x, y0 - centre.y], [x1 - centre.x, y1 - centre.y]];
    const along = ends.map(([x, y]) => x * cos + y * sin);
    return ends.every(([x, y]) => Math.abs(y * cos - x * sin) <= height) && Math.min(...along) < half && Math.max(...along) > -half;
  }).map((id) => penOf[id]));
  return both.filter((group) => !under.has(group));
}

function evidenceOf(model: PageModel, reading: ReviewedSheet["reading"], wanted: ReadonlySet<number>) {
  const { runs, owner } = straightRuns(model, reading), index = new SegmentIndex(runs, model.extraction.width);
  const found = new Map<number, Evidence>([...wanted].map((group) => [group, { straight: 0, labels: 0, named: [], led: reading.groups[group].labelNetworks ?? [], written: [], sized: 0, labelled: false, spoken: false, runs: [] }]));
  let drawn = 0, attached = 0, written = 0;
  runs.forEach((run, id) => {
    const length = segmentLength(run), entry = found.get(owner[id]);
    drawn += length;
    if (!entry) return;
    const middle = { x: (run.x0 + run.x1) / 2, y: (run.y0 + run.y1) / 2 };
    const beside = index.near(middle, EDGES_PT).filter((other) => other !== id && owner[other] === owner[id] && segmentLength(runs[other]) > length / 2
      && orientationGap(orientation(run), orientation(runs[other])) < 0.05 && distanceToSegment(middle, runs[other]) <= EDGES_PT);
    entry.runs.push(run);
    entry.straight += beside.length === 1 ? length / 2 : length;
  });
  // The dashes between two names may be shorter than a run: the writer of a name is sought among all the strokes.
  const strokeAt = readStrokes(model), strokes: Segment[] = [], penOf: number[] = [];
  model.segmentGroup.forEach((group, id) => { if (wanted.has(group) && !model.segmentNearWhite[id]) penOf[strokes.push(strokeAt(id)) - 1] = group; });
  const ends = new SegmentIndex(strokes, model.extraction.width);
  for (const block of readMergedLabelBlocks(mergeTextLines(model.extraction.texts), { air: true })) {
    if ((!block.label.network && !block.label.dn) || reading.legend.boxes.some((box) => boxContains(box, block.centre))) continue;
    const writers = block.label.network ? writersOf(block, ends, penOf) : [];
    if (writers.length > 0) written += 1;
    for (const group of writers) found.get(group)!.written.push(block.label.network!);
    const reach = LABEL_REACH_HEIGHTS * block.height;
    let nearest = -1, gap = reach;
    for (const id of index.near(block.centre, reach)) {
      if (orientationGap(block.angle, orientation(runs[id])) > 0.17) continue;
      const distance = distanceToSegment(block.centre, runs[id]);
      if (distance < gap) [nearest, gap] = [id, distance];
    }
    if (nearest < 0) continue;
    attached += 1;
    const entry = found.get(owner[nearest]);
    if (!entry) continue;
    entry.labels += 1;
    if (block.label.network) entry.named.push(block.label.network);
    if (block.label.dn !== null && !saysNotToLay(block.text)) entry.sized += 1;
  }
  for (const [group, entry] of found) {
    const lifted = (count: number, all: number, length: number) => count * drawn >= LABELS_LIFT * all * Math.max(length, RUN_MIN_PT);
    entry.labelled = entry.led.length >= LABELS_MIN || (entry.labels >= LABELS_MIN && lifted(entry.labels, attached, entry.straight))
      || (entry.written.length >= LABELS_MIN && lifted(entry.written.length, written, entry.straight));
    // The backdrop, long and everywhere, lies beside some names of any sheet: a name speaks for a line as long as the sheet
    // is wide, no more.
    const own = Math.max(entry.straight, STRAIGHT_FLOOR * model.groups[group].visibleLength_pt, RUN_MIN_PT);
    const speak = (names: number, all: number) => names > 0 && lifted(names, all, own) && own <= names * model.extraction.width;
    entry.spoken = entry.labelled || speak(entry.written.length, written) || speak(entry.named.length, attached);
  }
  return found;
}
/** Widest gap between the two edges of one drawn pipe, in points. */
const EDGES_PT = 16;

// What a layer's own name says of its strokes (its last segment past a referenced drawing), wider than vocabulary.ts,
// which gives a class: this only ranks a question. What is written or set beside a pipe is no pipe, though its layer
// names one (« Textes eaux usées »); a word of the building only counts without a word of the pipe trade.
const BESIDE_PIPE_WORDS = /(?:\bTE?XTE?S?\b|\bCOT(?:E|ES|ATION|AS)\b|\bANNOT|\bLEGEND|\bETIQUETTE|\bCARTOUCHE|\bTITRE|\bCADRE|\bHACHUR|\bHATCH|\bARCHI|\bEQUIP|\bAPPAREIL|\bAPP\b|\bFIXT|\bSANR|\bRESERVATION|\bREGARD|\bSYMBOL|\bMOBIL|\bFURN|\bMENUIS)/;
const PIPE_WORDS = /(?:\bEAUX?\b|\bEVACU|\bTU[BY]|\bCANALIS|\bRESEAU|\bCOLLECT|\bASSAINI|\bCHAUFFAGE|\bALIMENT|\bCONDENSAT|\bPIPE|\bFLUIDE|\bAIR COMPR)/;
const BUILDING_WORDS = /(?:\bMURS?\b|\bWALL|\bCLOISON|\bPORTES?\b|\bDOOR|\bFENET|\bWINDOW|\bGLAZ|\bFLO?OR|\bSERRUR|^SANITAIRES?$|\bTOPO|\bFONCIER|\bAXES?\b|\bGRID|\bSTRUCT|\bPOUTRE|\bPOTEAU|\bDALLE|\bLONGRINE|\bFDP\b|\bFOND\b|\bPLAN MASSE|\bVEGET|\bARBRE|\bELEC)/;
const AIR_WORDS = /(?:\bSOUFFL|\bREPRISE|\bGAINE|\bVENTIL|\bVMC\b|\bEXTRACTION|\bAIR\b(?! COMPR))/;

function layerSays(name: string | null): "pipe" | "none" | "air" | null {
  if (name === null) return null;
  const own = ownLayer(name), whole = normalizeToken(name).replace(/[_\-./|$]+/g, " ");
  if (BESIDE_PIPE_WORDS.test(own)) return "none";
  if (AIR_WORDS.test(own) && !airMayBePipes(own)) return "air";
  if (PIPE_WORDS.test(own) || networksNamedAnywhere(own).length > 0) return "pipe";
  return BUILDING_WORDS.test(own) || BESIDE_PIPE_WORDS.test(whole) || BUILDING_WORDS.test(whole) ? "none" : null;
}

const FILTERED: Record<CandidateFilterReason, string> = {
  grey: "gris ou noir, sans étiquette sûre", pattern: "hachures", frame_layer: "calque de cadre ou de cartouche",
  architecture_layer: "calque d’architecture", legend_sample: "échantillon de légende", air_duct: "couleur de gaine d’air dans la légende",
};

/** The network most of these name, when LABEL_AGREEMENT of them agree. */
export function agreed(networks: readonly NetworkCode[]): NetworkCode | null {
  const common = networks.length > 0 ? commonNetwork(networks) : null;
  if (common) return common;
  const [network] = mostNamed(networks);
  return network && networks.filter((other) => networksJoin(network, other)).length / networks.length >= LABEL_AGREEMENT ? network : null;
}

/** Networks offered at once: as many buttons whatever the question, so that one alone never looks like the answer advised. */
export const CHOICES = 3;
/** The straight share of a pen's ink under which it only draws symbols. */
const SYMBOLS_BELOW = 0.03;
/** What the sheet is: drawn in black only (its pipes are black too), or with its networks on layers of their own. */
type Sheet = { black: boolean; named: boolean };

/** Ink that no straight run accounts for (dots, tiny dashes, bends) counts for this share. */
const STRAIGHT_FLOOR = 0.2;
type Pen = { group: number; evidence: Evidence; probable: number; aside: string | null; proposal: ReviewProposal | null;
  /** One thing on the sheet says it is a pipe, however little: a label, the legend, a colour close to it or already read, its layer. */
  signed: boolean;
  /** Set aside because the plan says nobody has to lay it: the networks it names. */
  existing?: PipeNetworkCode[] };

/** Signs of several pens or sheets, each once: the labels that say the same add up, and so do the sheets. */
function allSigns<Sign extends PipeSign & { pages?: readonly number[] }>(signs: readonly Sign[]): Sign[] {
  const all = new Map<string, Sign>();
  for (const sign of signs) {
    const key = `${sign.kind} ${sign.network}`, known = all.get(key);
    all.set(key, known ? { ...known, count: known.count + sign.count, ...(known.pages && { pages: [...known.pages, ...(sign.pages ?? [])] }) } : sign);
  }
  return [...all.values()];
}

/** Usual colours of the trade, only to offer a network before another: they prove nothing. */
const USUAL_COLOURS: Array<{ from: number; to: number; networks: NetworkCode[] }> = [
  { from: 345, to: 375, networks: ["ECS", "HW"] }, { from: 15, to: 45, networks: ["EUV", "EU"] }, { from: 45, to: 70, networks: ["GAZ"] },
  { from: 170, to: 250, networks: ["EF"] },
];
function usualNetworks(color: string): NetworkCode[] {
  const hue = isGrey(color) ? null : hueOf(color);
  return hue === null ? [] : USUAL_COLOURS.find(({ from, to }) => (hue >= from && hue < to) || (hue + 360 >= from && hue + 360 < to))?.networks ?? [];
}

function mostNamed(networks: readonly NetworkCode[]) {
  const counts = new Map<NetworkCode, number>();
  for (const network of networks) counts.set(network, (counts.get(network) ?? 0) + 1);
  return [...counts].sort((left, right) => right[1] - left[1]).map(([network]) => network);
}

/** Labels name different fluids along one style: they say its strokes run by run, an answer for the whole style cannot. */
const readByLabels = (reading: ReviewedSheet["reading"], { group }: Pick<Pen, "group">) => reading.groups[group].sharedLabelStyle === true;

/** Labels too few to say the pen is a labelled pipe, by network, then those that name none. */
function fewLabels({ labels, named, led, written }: Evidence): PipeSign[] {
  const saying = (networks: readonly NetworkCode[], network: NetworkCode) => networks.filter((other) => other === network).length;
  const signs: PipeSign[] = mostNamed([...named, ...led, ...written]).map((network) => ({ kind: "few", network, count: Math.max(saying(named, network), saying(led, network), saying(written, network)) }));
  return labels > named.length ? [...signs, { kind: "few", network: null, count: labels - named.length }] : signs;
}

function readPen(reading: ReviewedSheet["reading"], group: number, evidence: Evidence, filtered: CandidateFilterReason | null, sheet: Sheet): Pen {
  const pen = reading.groups[group], says = pen.unclearStatus ? "pipe" : layerSays(pen.layerName), length = Math.max(evidence.straight, STRAIGHT_FLOOR * pen.length_pt);
  const named = [...evidence.named, ...evidence.led, ...evidence.written], labels = evidence.labelled ? agreed(named) : null;
  // A label may both lie along the pen, or in its line, and point at it: it is one label.
  const saying = (networks: readonly NetworkCode[]) => networks.filter((other) => labels !== null && networksJoin(labels, other)).length;
  const words = pen.unclearStatus ? pen.legendReviewNetworks ?? [] : pen.layerName !== null && says === "pipe" ? networksNamedAnywhere(ownLayer(pen.layerName)) : [];
  const byLayer = pen.source === "keyword", layer = agreed(words), legend = agreed(pen.unclearStatus && !byLayer ? words : pen.candidates), tint = pen.legendReview === "detached_tint" ? agreed(pen.legendReviewNetworks ?? []) : null;
  const same = pen.grey ? null : agreed(reading.groups.flatMap((other, id) => (id !== group && isMeasuredNetwork(other) && !other.grey
    && pen.colors.some((own) => other.colors.includes(own) || other.colors.some((color) => isTintOrShade(own, color))) ? [other.class] : [])));
  const proofs = [
    ...(labels ? [{ kind: "labels" as const, network: labels, count: Math.max(saying(evidence.named), saying(evidence.led), saying(evidence.written)) }] : []),
    ...(layer ? [{ kind: pen.unclearStatus ? "status" as const : "layer" as const, network: layer, count: 0 }] : []), ...(legend ? [{ kind: "legend" as const, network: legend, count: 0 }] : []),
  ];
  // A shade of a legend colour, or a colour already read, is as often a wall's or a frame's: said, and offered first, never a proof.
  // Nor is a colour the legend gives to several networks: each is said.
  const signs: PipeSign[] = [
    ...(evidence.labelled && !labels ? [{ kind: "labels" as const, network: null, count: Math.max(evidence.labels, evidence.led.length, evidence.written.length) }] : []),
    ...(says === "pipe" && !layer ? [{ kind: pen.unclearStatus ? "status" as const : "layer" as const, network: null, count: 0 }] : []),
    ...(tint ? [{ kind: "tint" as const, network: tint, count: 0 }] : []), ...(same && !legend ? [{ kind: "same" as const, network: same, count: 0 }] : []),
    ...(legend ? [] : pen.candidates.map((network) => ({ kind: "legend" as const, network, count: 0 }))),
    ...(evidence.labelled ? [] : fewLabels(evidence)),
  ];
  const network = proofs[0]?.network ?? null, said = [...proofs.map((proof) => proof.network), tint, same].filter((one) => one !== null);
  const proven = network !== null && !isAirNetwork(network) && said.every((other) => networksJoin(network, other))
    && (words.length === 0 || words.some((word) => networksJoin(network, word)));
  const choices = [...new Set([...(proven ? [network] : []), ...mostNamed(named), ...words, ...pen.candidates, ...said,
    ...pen.colors.flatMap(usualNetworks)])].filter((one) => !isAirNetwork(one)).slice(0, CHOICES);
  const proposal = proofs.length + signs.length > 0 || choices.length > 0
    ? { network: proven ? network : null, evidence: [...proofs, ...signs], choices } : null;

  const kept = { chance: pen.grey ? (sheet.black ? 0.1 : 0) : 0.2, aside: pen.grey ? (evidence.labels > 0 ? ASIDE_REASONS.backdrop : FILTERED.grey) : "" };
  if (says === "pipe" || evidence.labelled || (pen.grey && evidence.spoken)) kept.chance = pen.grey && says !== "pipe" ? 0.4 : 0.8;
  else if (!pen.grey && (proofs.length > 0 || tint || same || pen.legendReview === "non_project")) kept.chance = 0.4;
  else if (!pen.grey && evidence.straight < SYMBOLS_BELOW * pen.length_pt) Object.assign(kept, { chance: 0, aside: "petits traits et symboles, aucun tracé droit" });
  // The legend gives a colour to the pipes already there; the pen of that colour that prints the sizes of pipes to lay may
  // draw them (« Réseau EP existant » in thick dashes, « Réseau EP à créer » by its two edges, both blue). A layer has one name.
  const existing = isMarked(pen) && !pen.unclearStatus && (byLayer || evidence.sized === 0);
  const mark = byLayer ? ASIDE_REASONS.layer : ASIDE_REASONS.legend;
  const reason = readByLabels(reading, { group }) ? ASIDE_REASONS.labels : filtered && filtered !== "grey" ? FILTERED[filtered]
    : says === "air" ? `calque « ${pen.layerName} » : gaine d’air` : existing ? mark
    : says === "none" ? `calque « ${pen.layerName} » : pas du tuyau`
    : sheet.named && pen.layerName?.trim() === "0" ? "calque « 0 » : tout y est mêlé, les réseaux ont leurs calques" : null;
  if (reason) Object.assign(kept, { chance: 0, aside: reason });
  return { group, evidence, probable: length * kept.chance, aside: kept.chance === 0 ? kept.aside : null, proposal,
    signed: proofs.length + signs.length + (pen.legendReviewNetworks?.length ?? 0) > 0,
    ...(existing && reason === mark && { existing: (pen.legendReviewNetworks ?? []).filter((one): one is PipeNetworkCode => !isAirNetwork(one)) }) };
}
/** Share of the sheet's probable pipe under which a question is not worth asking. */
const TAIL_SHARE = 0.005;

/** The groups the reading leaves to a person: `undecidedGroups` (classify.ts), those the legend leaves between networks, and the
 *  marks (isMarked), however little they draw. */
function openGroups({ model, reading }: ReviewedSheet) {
  if (reading.mode === "raster") return [];
  const undecided = new Set(undecidedGroups(model, reading.groups));
  return reading.groups.flatMap((group, id) => {
    const { hidden, nearWhite, visibleLength_pt } = model.groups[id];
    const kept = group.class === null && ((group.candidates.length > 0 && !group.sharedLabelStyle) || isMarked(group)) && !hidden && !nearWhite && visibleLength_pt > 0;
    return kept || undecided.has(id) ? [id] : [];
  });
}

/** The pens without a network drawn too little to be asked (DECISIONS_MIN_SHARE): `openGroups` leaves them out, `aside` tells them. */
function smallPens({ model, reading }: ReviewedSheet, open: readonly number[]) {
  if (reading.mode === "raster") return [];
  const known = new Set(open);
  return reading.groups.flatMap(({ class: network, source, confidence }, id) => {
    const { hidden, nearWhite, visibleLength_pt } = model.groups[id], needed = acceptedConfidence(source);
    const undecided = network === null || (needed !== null && (confidence ?? 0) < needed);
    return undecided && !known.has(id) && !hidden && !nearWhite && visibleLength_pt > 0 ? [id] : [];
  });
}

/** Words of a layer that say how its pipes are drawn, not what they carry. */
const DRAWING_WORDS = /\b(?:TUBES?|TUBOS?|TUBULURES?|TUYAUX?|CANALISATIONS?|RESEAUX?|SECTIONS?|SECAO|DETAILS?|DETALHE|CONTOURS?|AXES?|TRAITS?|GENERAL|\d+)\b/g;

/** The office's convention of a group: its pen, or its layer whatever the referenced drawing it comes from, with its colour where the layer draws in two. */
export function conventionOf(pen: Pick<VectorPageReading["groups"][number], "id" | "layer" | "layerName" | "tint" | "colors" | "width" | "dash">) {
  if (pen.layerName !== null) {
    const own = ownLayer(pen.layerName) || pen.id, bare = layerSays(pen.layerName) === "pipe" ? own.replace(DRAWING_WORDS, " ").replace(/\s+/g, " ").trim() : "";
    return `calque:${[bare || own, pen.tint].filter(Boolean).join(" ")}`;
  }
  if (pen.layer !== null) return `calque:${pen.id}`;
  const dash = pen.dash?.split("@", 1)[0] ?? "";
  return `${PEN}${pen.colors.join("+")}|${pen.width}|${dash}`;
}
/** How the convention of a pen starts, and that of a question asked only because its pen is printed wide: officeQuestions joins these. */
const PEN = "stylo:", WIDE_PEN = "large:";
/** The convention of a pen without its width. */
const colourOf = (convention: string) => convention.split("|").filter((_, part) => part !== 1).join("|");

/** The bands along the edges of a sheet where a frame stands, and where a title block starts, in shares of its sides. */
const EDGE = 0.08, TITLE = 2 / 3;
/** A line stands on the side of a box within this, in points. */
const ON_LINE_PT = 2;

/**
 * Of these pens, those that draw nothing but the frame of the sheet or its title block. The floors of a building may carry
 * the very same pipes, along walls that reach the edges of the sheet, so what three sheets repeat has to look like one:
 * - a frame runs along the four edges, and nothing that draws in the plan passes it;
 * - a title block is a box closed on its four sides, down to the bottom right corner: small, or all the way down the right
 *   or along the bottom.
 * One stroke of the pen elsewhere, or a side missing, and it is asked. But a pen that draws too little to be asked, were its
 * lines not wide (`slight`), may be a logo when they are all in that corner: it needs no box, and has a colour near the
 * legend's as often as another.
 */
function aroundPlan(model: PageModel, pens: readonly Pen[], slight: ReadonlySet<number>) {
  const { width, height } = model.extraction, strokeAt = readStrokes(model);
  const left = EDGE * width, right = width - left, top = EDGE * height, bottom = height - top;
  const beside = ({ x0, y0, x1, y1 }: Segment) => Math.max(x0, x1) <= left || Math.min(x0, x1) >= right || Math.max(y0, y1) <= top || Math.min(y0, y1) >= bottom;
  // A run that stays in this band and goes from here, at the latest, to there.
  const down = (runs: readonly Segment[], [in0, in1]: readonly [number, number], from: number, to: number) => runs.some(({ x0, y0, x1, y1 }) =>
    Math.min(x0, x1) >= in0 && Math.max(x0, x1) <= in1 && Math.min(y0, y1) <= from && Math.max(y0, y1) >= to);
  const across = (runs: readonly Segment[], [in0, in1]: readonly [number, number], from: number, to: number) => runs.some(({ x0, y0, x1, y1 }) =>
    Math.min(y0, y1) >= in0 && Math.max(y0, y1) <= in1 && Math.min(x0, x1) <= from && Math.max(x0, x1) >= to);
  const frame = (runs: readonly Segment[]) => down(runs, [0, left], height / 3, (2 * height) / 3) && down(runs, [right, width], height / 3, (2 * height) / 3)
    && across(runs, [0, top], width / 3, (2 * width) / 3) && across(runs, [bottom, height], width / 3, (2 * width) / 3);
  const on = (line: number) => [line - ON_LINE_PT, line + ON_LINE_PT] as const;
  const title = (runs: readonly Segment[], { x0, y0 }: Box) => (x0 >= TITLE * width ? y0 >= TITLE * height || y0 <= top : y0 >= TITLE * height && x0 <= left)
    && down(runs, on(x0), y0 + ON_LINE_PT, bottom) && down(runs, [right, width], y0 + ON_LINE_PT, bottom)
    && across(runs, on(y0), x0 + ON_LINE_PT, right) && across(runs, [bottom, height], x0 + ON_LINE_PT, right);

  // All each pen draws, and what it draws away from the edges.
  const drawn = model.groups.map(() => ({ all: emptyBox(), away: emptyBox() }));
  if (pens.length > 0) model.segmentGroup.forEach((group, id) => {
    if (model.segmentNearWhite[id] || model.groups[group].hidden) return;
    const stroke = strokeAt(id);
    for (const box of beside(stroke) ? [drawn[group].all] : [drawn[group].all, drawn[group].away]) {
      extendBox(box, stroke.x0, stroke.y0);
      extendBox(box, stroke.x1, stroke.y1);
    }
  });
  const nothing = (box: Box) => box.x0 > box.x1;
  const passes = (all: Box) => drawn.some((other) => !nothing(other.away)
    && (other.all.x0 < all.x0 - ON_LINE_PT || other.all.y0 < all.y0 - ON_LINE_PT || other.all.x1 > all.x1 + ON_LINE_PT || other.all.y1 > all.y1 + ON_LINE_PT));
  return new Set(pens.flatMap(({ group, evidence: { runs } }) => {
    const { all, away } = drawn[group];
    if (slight.has(group) && all.x0 >= TITLE * width && all.y0 >= TITLE * height) return [group];
    return (frame(runs) && !passes(all) ? nothing(away) || title(runs, away) : title(runs, all)) ? [group] : [];
  }));
}

function printOf(model: PageModel, group: number) {
  const { bbox, visibleLength_pt } = model.groups[group];
  return [bbox.x0, bbox.y0, bbox.x1, bbox.y1, visibleLength_pt].map(Math.round).join(",");
}

export type ReviewPlan = {
  /** The most useful first. */
  questions: ReviewQuestion[];
  /** What is set aside without a question, the most ink first. */
  aside: ReviewAside[];
  /** The straight runs of every group above, by its id. */
  strokes: ReadonlyMap<string, readonly Segment[]>;
};

/** What a sheet asks and what it sets aside: every group the reading leaves open is in one of the two, once. */
export function reviewPlan({ model, reading }: ReviewedSheet): ReviewPlan {
  const open = openGroups({ model, reading }), few = smallPens({ model, reading }, open), dismissed = reading.mode === "raster" ? [] : dismissedGroups(model, reading.groups);
  if (open.length + few.length + dismissed.length === 0) return { questions: [], aside: [], strokes: new Map() };
  const wide = widePens(model), slight = few.filter((group) => wide.has(group)), wanted = new Set([...open, ...slight]);
  const evidence = evidenceOf(model, reading, wanted), filtered = candidateFilterReasons(model, reading, wanted);
  // A class a rule spreads (same colour, band) never tells a sheet apart: it may come from a member's own answer.
  const opened = new Set(open), sheet = { black: !reading.groups.some((group, id) => !group.grey && !model.groups[id].hidden && (opened.has(id) || isMeasuredNetwork(group))),
    named: reading.groups.some((group) => group.layerName !== null && group.source !== "rule" && isMeasuredNetwork(group)) };
  const read = (group: number) => readPen(reading, group, evidence.get(group)!, filtered[group], sheet);
  const convention = ({ group }: Pick<Pen, "group">) => conventionOf(reading.groups[group]);
  const idOf = (pen: Pen) => model.groups[pen.group].id, ink = (pen: Pen) => model.groups[pen.group].visibleLength_pt, runs = (pen: Pen) => pen.evidence.runs.length;
  const total = (list: readonly Pen[], of: (pen: Pen) => number) => list.reduce((sum, pen) => sum + of(pen), 0);
  // Drawn too little to be asked, but as wide lines: a pipe changes size along its way, so the runs of its widths add up.
  const widths = Map.groupBy(slight.map(read).filter(({ aside }) => aside === null), (pen) => colourOf(convention(pen)));
  const widened = [...widths.values()].filter((list) => total(list, runs) >= WIDE_RUNS).flat(), onlyWide = new Set(widened.map(({ group }) => group));
  const usual = open.map(read), pens = [...usual, ...widened];
  // Two pens of one convention whose evidence names two networks are two questions.
  const asked = new Map<string, Pen[]>();
  for (const pen of pens) {
    if (pen.aside !== null) continue;
    const key = `${convention(pen)}§${pen.evidence.labelled ? pen.proposal?.network ?? "" : ""}`;
    asked.set(key, [...(asked.get(key) ?? []), pen]);
  }
  const least = TAIL_SHARE * total(usual, (pen) => (pen.aside === null ? pen.probable : 0));
  // The two colours of a layer (layer-tints.ts) are worth asking when the layer is.
  const halves = Map.groupBy(pens.filter(({ group, aside }) => aside === null && model.groups[group].tint), ({ group }) => model.groups[group].layer);
  const worth = (list: readonly Pen[]) => total([...new Set(list.flatMap((pen) => (model.groups[pen.group].tint && halves.get(model.groups[pen.group].layer)) || [pen]))], (pen) => pen.probable);
  // A pen that carries a label stays a question, however little it draws.
  const tail = new Set([...asked.values()].filter((list) => worth(list) < least && !list.some(({ evidence: { spoken } }) => spoken)));
  const little = new Set([...onlyWide, ...[...tail].flat().map(({ group }) => group)]);
  // The colour of the pipes the plan reads is more than a logo's.
  const drawsRead = (group: number) => reading.groups.some((other, id) => id !== group && isMeasuredNetwork(other) && other.colors.some((color) => reading.groups[group].colors.includes(color)));
  const colourOnly = ({ group, proposal }: Pen) => little.has(group) && !drawsRead(group) && (proposal?.evidence ?? []).every(({ kind }) => kind === "tint" || kind === "same");
  const around = aroundPlan(model, pens.filter((pen) => pen.aside === null && (!pen.signed || colourOnly(pen))), little);
  const set = (pen: Pen, reason: string): ReviewAside => ({ id: idOf(pen), convention: convention(pen), reason, length_pt: ink(pen), answerable: !readByLabels(reading, pen),
    ...(pen.existing && { existing: pen.existing }) });
  const questions: ReviewQuestion[] = [], aside = pens.flatMap((pen) => (pen.aside === null ? [] : [set(pen, pen.aside)]));
  for (const list of asked.values()) {
    list.sort((left, right) => ink(right) - ink(left));
    const probable_pt = total(list, (pen) => pen.probable), { group: longest } = list[0];
    // A pen printed as wide lines stays a question too.
    if (tail.has(list) && !onlyWide.has(longest) && !list.some((pen) => wide.has(pen.group) && runs(pen) >= WIDE_RUNS)) {
      aside.push(...list.map((pen) => set(pen, ASIDE_REASONS.tail)));
      continue;
    }
    // The sign of labels that disagree names no network: a wide pen that carries them joins no other width.
    const torn = list.some(({ evidence: { labelled, named, led, written } }) => labelled && named.length + led.length + written.length > 0 && !agreed([...named, ...led, ...written]));
    const proposals = list.flatMap((pen) => (pen.proposal ? [pen.proposal] : [])), network = agreed(proposals.flatMap((proposal) => proposal.network ?? []));
    questions.push({
      ids: list.map(idOf), convention: onlyWide.has(longest) && !torn ? convention(list[0]).replace(PEN, WIDE_PEN) : convention(list[0]), length_pt: total(list, ink), probable_pt,
      print: list.every((pen) => around.has(pen.group)) ? list.map((pen) => printOf(model, pen.group)).join(";") : null,
      proposal: proposals.length > 0 ? { network, evidence: allSigns(proposals.flatMap((proposal) => proposal.evidence)),
        choices: [...new Set([...(network ? [network] : []), ...proposals.flatMap((proposal) => proposal.choices)])].slice(0, CHOICES) } : null,
      shared: list.some((pen) => reading.groups[pen.group].candidates.length > 0),
    });
  }
  for (const [groups, reason] of [[few.filter((group) => !onlyWide.has(group)), ASIDE_REASONS.small], [dismissed, ASIDE_REASONS.model]] as const) for (const group of groups) {
    const { id, visibleLength_pt } = model.groups[group];
    aside.push({ id, convention: convention({ group }), reason, length_pt: visibleLength_pt, answerable: !readByLabels(reading, { group }) });
  }
  questions.sort((left, right) => right.probable_pt - left.probable_pt);
  aside.sort((left, right) => right.length_pt - left.length_pt);
  return { questions, aside, strokes: new Map(pens.map((pen) => [idOf(pen), pen.evidence.runs])) };
}

/** The order of the trade: water, then what drains it, then the others. */
const byTrade = (left: NetworkCode, right: NetworkCode) => NETWORK_CODES.indexOf(left) - NETWORK_CODES.indexOf(right);
/** The networks most plumbing plans draw. */
const COMMON_NETWORKS: readonly NetworkCode[] = ["EF", "ECS", "EU", "EV", "EP"];

/**
 * The three networks a member is offered: those the plan's signs name or hint at, then those the document already reads,
 * the longest first, then the most common ones. In the order of the trade, so that no place says which one the plan proves:
 * its signs say it, in words.
 */
export function offeredNetworks(hinted: readonly NetworkCode[], read: readonly NetworkCode[]): NetworkCode[] {
  return [...new Set([...hinted, ...read, ...COMMON_NETWORKS])].filter((network) => !isAirNetwork(network)).slice(0, CHOICES).sort(byTrade);
}

type Sheets = Array<{ page: number; ids: string[] }>;
/** A sign, and the sheets whose strokes it is said of. */
export type OfficeSign = PipeSign & { pages: number[] };
export type OfficeQuestion = Omit<ReviewQuestion, "ids" | "print" | "proposal"> & { sheets: Sheets;
  proposal: Omit<ReviewProposal, "evidence"> & { evidence: OfficeSign[] } | null;
  /** Other sheets where the same pen is set aside: it only draws their frame or their title block. */
  framed: number };
export type OfficeAside = Omit<ReviewAside, "id"> & { sheets: Sheets };
/** Sheets drawing the very same strokes from which these are the title block's. */
const SAME_DRAWING_SHEETS = 3;

function draw(sheets: Sheets, page: number, ids: readonly string[]) {
  const known = sheets.find((sheet) => sheet.page === page);
  if (known) known.ids.push(...ids);
  else sheets.push({ page, ids: [...ids] });
}

const asideKey = ({ convention, reason, answerable, existing }: Pick<ReviewAside, "convention" | "reason" | "answerable" | "existing">) => `${convention}§${reason}§${answerable}§${existing ?? ""}`;

/** What a sheet asks and sets aside; `pens`: the colours of its groups, by id. */
type AskedSheet = { page: number; questions: readonly ReviewQuestion[]; aside: readonly ReviewAside[]; pens?: ReadonlyArray<{ id: string; colors: readonly string[] }> };

/** A layer that one sheet draws in two colours (layer-tints.ts) is asked by its colour where another sheet draws it in that one alone. */
function withTints(sheets: readonly AskedSheet[]): readonly AskedSheet[] {
  const halves = [...new Set(sheets.flatMap(({ questions, aside }) => [...questions, ...aside].map(({ convention }) => convention)))]
    .flatMap((convention) => { const [, layer, color] = /^(calque:.*) (#[0-9a-f]{6})$/.exec(convention) ?? []; return layer ? [{ convention, layer, color }] : []; });
  if (halves.length === 0) return sheets;
  return sheets.map((sheet) => {
    const inks = new Map(sheet.pens?.map(({ id, colors }) => [id, colors.filter(isPen)]));
    const named = <One extends { convention: string }>(one: One, ids: readonly string[]): One => {
      const own = ids.flatMap((id) => inks.get(id) ?? []);
      const same = halves.filter(({ layer, color }) => layer === one.convention && own.length > 0 && own.every((ink) => !areFrankColors(ink, color)));
      return same.length === 1 ? { ...one, convention: same[0].convention } : one;
    };
    return { ...sheet, questions: sheet.questions.map((one) => named(one, one.ids)), aside: sheet.aside.map((one) => named(one, [one.id])) };
  });
}

/**
 * One question for all the sheets of a file that draw one convention: the same pen, or the same layer. Two sheets whose
 * evidence proves different networks stay two questions: a pen may change its meaning from a sheet to another. A sheet
 * that draws too little of a pen to ask it still takes the answer given on the others. What draws the very same strokes
 * on several sheets, around the plan and without a sign of a pipe, is the title block's: it is set aside.
 * The widths asked only because they are printed wide are one question, colour by colour. A width a sheet asks alone keeps
 * its own, and so do those that labels name, were it one label, but with the widths they name alike: the same red may be hot
 * water and a fire wall.
 */
export function officeQuestions(given: readonly AskedSheet[]): { questions: OfficeQuestion[]; aside: OfficeAside[] } {
  const sheets = withTints(given);
  const questions: OfficeQuestion[] = [], alone = new Set<OfficeQuestion>(), aside = new Map<string, OfficeAside>(), drawn = new Map<string, number>();
  const setAside = (page: number, ids: readonly string[], pen: Omit<ReviewAside, "id">) => {
    const key = asideKey(pen), known = aside.get(key);
    if (known) known.length_pt += pen.length_pt;
    else aside.set(key, { ...pen, sheets: [] });
    draw(aside.get(key)!.sheets, page, ids);
  };
  const join = (same: OfficeQuestion, { sheets: on, proposal, ...question }: OfficeQuestion) => {
    for (const { page, ids } of on) draw(same.sheets, page, ids);
    same.length_pt += question.length_pt;
    same.probable_pt += question.probable_pt;
    same.shared ||= question.shared;
    if (!proposal) return;
    const before = same.proposal ?? { network: null, evidence: [], choices: [] }, network = before.network ?? proposal.network;
    same.proposal = { network, evidence: allSigns([...before.evidence, ...proposal.evidence]),
      choices: [...new Set([...(network ? [network] : []), ...before.choices, ...proposal.choices])].slice(0, CHOICES) };
  };
  const printed = ({ convention, print }: ReviewQuestion) => `${convention.replace(WIDE_PEN, PEN)}§${print}`;
  for (const question of sheets.flatMap((sheet) => sheet.questions)) if (question.print) drawn.set(printed(question), (drawn.get(printed(question)) ?? 0) + 1);
  // A pen printed wide that another sheet draws in its plan is no title block's.
  const inPlan = new Set(sheets.flatMap((sheet) => sheet.questions.flatMap(({ convention, print }) => (print ? [] : [convention.replace(WIDE_PEN, PEN)]))));
  for (const { page, questions: own } of sheets) for (const asked of own) {
    const { ids, print, proposal, ...rest } = asked, convention = rest.convention.replace(WIDE_PEN, PEN), proven = proposal?.network ?? null;
    if (print && !(rest.convention !== convention && inPlan.has(convention)) && drawn.get(printed(asked))! >= SAME_DRAWING_SHEETS) {
      setAside(page, ids, { convention, reason: ASIDE_REASONS.title, length_pt: rest.length_pt, answerable: true });
      continue;
    }
    const question: OfficeQuestion = { ...rest, convention, framed: 0, sheets: [{ page, ids: [...ids] }],
      proposal: proposal && { ...proposal, evidence: proposal.evidence.map((sign) => ({ ...sign, pages: [page] })) } };
    const same = questions.find((other) => other.convention === convention && (proven === null || !other.proposal?.network || networksJoin(proven, other.proposal.network)));
    if (same) join(same, question);
    else questions.push(question);
    if (rest.convention === convention) alone.add(same ?? question);
  }
  for (const { page, aside: own } of sheets) for (const { id, ...pen } of own) {
    const asked = pen.reason === ASIDE_REASONS.tail || (pen.reason === ASIDE_REASONS.small && pen.answerable) ? questions.filter(({ convention }) => convention === pen.convention) : [];
    if (asked.length !== 1) {
      setAside(page, [id], pen);
      continue;
    }
    draw(asked[0].sheets, page, [id]);
    asked[0].length_pt += pen.length_pt;
  }
  const named = ({ proposal }: OfficeQuestion) => {
    const networks = proposal?.evidence.flatMap(({ kind, network }) => ((kind === "labels" || kind === "few") && network ? [network] : [])) ?? [];
    return networks.length > 0 ? [...new Set(networks)] : [proposal?.network ?? ""];
  };
  // A width whose labels change from a sheet to another says nothing of the next width.
  const single = questions.filter((question) => !alone.has(question) && named(question).length === 1);
  for (const [first, ...others] of Map.groupBy(single, (question) => `${colourOf(question.convention)}§${named(question)[0]}`).values()) {
    for (const other of others) {
      join(first, other);
      questions.splice(questions.indexOf(other), 1);
    }
  }
  for (const question of questions) {
    question.sheets.sort((left, right) => left.page - right.page);
    question.framed = aside.get(asideKey({ convention: question.convention, reason: ASIDE_REASONS.title, answerable: true }))?.sheets.length ?? 0;
  }
  questions.sort((left, right) => right.probable_pt - left.probable_pt);
  return { questions, aside: [...aside.values()].sort((left, right) => right.length_pt - left.length_pt) };
}

const SENTENCES = 2, AND = new Intl.ListFormat("fr");
/** What the member reads of a question's signs, and the sheets that say it: two sentences at most, what names a network first,
 *  labels before all, those too few last; the networks one legend, layer or colour names, in one sentence. */
export function signSentences(signs: readonly OfficeSign[]): Array<{ text: string; pages: number[] }> {
  const rank = ({ kind, network }: PipeSign) => PIPE_SIGNS.indexOf(kind) + (network === null ? 2.5 : 0);
  const sorted = signs.filter(({ kind, network }) => kind !== "few" || !signs.some((other) => other.kind === "labels" && other.network === network))
    .sort((left, right) => rank(left) - rank(right) || right.count - left.count);
  return [...Map.groupBy(sorted, ({ kind, network }) => `${kind} ${kind === "labels" || kind === "few" ? network : network !== null}`).values()].slice(0, SENTENCES).map((alike) => {
    const [{ kind, count }] = alike, network = alike[0].network && AND.format(alike.flatMap((sign) => sign.network ?? []).sort(byTrade));
    const text = kind === "status" ? `${network === null ? "Le plan" : signs.some((sign) => sign.kind === "legend") ? "La légende" : "Le nom du calque"} ne dit pas clairement si ce réseau est à poser` : kind === "labels" || kind === "few" ? `${count} étiquette${count > 1 ? "s" : ""} ${network ?? "de tuyau"}${kind === "few" ? ", à vérifier" : " le long de ces traits"}`
      : kind === "layer" ? network ? `Le nom du calque dit ${network}` : "Le nom du calque parle de tuyaux"
      : kind === "legend" ? `Même couleur que ${network} dans la légende`
      : kind === "tint" ? `Couleur proche de celle de ${network} dans la légende` : `Même couleur que des traits ${network} déjà reconnus`;
    return { text, pages: [...new Set(alike.flatMap(({ pages }) => pages))].sort((left, right) => left - right) };
  });
}
