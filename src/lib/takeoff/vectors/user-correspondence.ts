import { isGrey } from "@/lib/takeoff/vectors/colors";
import { NETWORKS, PIPE_NETWORK_CODES, type NetworkCode } from "@/lib/takeoff/trade-keys";
import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { distanceToSegment, pointsToMetres, SegmentIndex, type Point } from "@/lib/takeoff/vectors/geometry";
import { buildPageModel, type GroupStats, type PageModel } from "@/lib/takeoff/vectors/page-model";
import { compareNetworkReadings, isScannedPage, type VectorPageReading } from "@/lib/takeoff/vectors/pipeline";
import type { PageCalibration } from "@/lib/takeoff/vectors/scale";
import type { VectorClass } from "@/lib/takeoff/vectors/vocabulary";

/**
 * « Cette couleur est l’EF » (TI-662, correspondence source « user »): a member says which network the strokes of one
 * pen draw on one page, for a page whose legend cannot be read and whose pipes carry no label. Nothing is guessed:
 * - the pen is the one under the member's tap (its group: a layer, else a colour, width and dash), never a colour read
 *   from a legend;
 * - the page is read again by the vector reading with the page's correspondences already kept and this one
 *   (readVectorPage `correspondences`, source « user »), so the length shown is the one the reading measures (axes of
 *   two-edged pipes, dashes joined, legend samples and diagram frames left out), not the raw stroke length;
 * - near-white, grey (black included) and hidden pens are refused, as the reading never makes the background a network;
 * - a pen whose labels print several networks is refused: the colour alone does not tell its runs apart.
 * The length is in metres at the page's own scale, the one kept by its reading (never re-derived here).
 */

export const USER_CORRESPONDENCE_LIMITS = {
  /** Pens said of one page: a busy sheet draws a few dozen networks, one of them with as many pens again. */
  perPage: 1_000,
  /** How far from a stroke a tap still picks it, in page points (the client sends a few screen pixels' worth). */
  toleranceMinPt: 0.5,
  toleranceMaxPt: 24,
  /** Segments drawn back on the plan for the length shown: a dense page keeps them readable as a light SVG. */
  segments: 4_000,
} as const;

/** The networks a member may say of a pen: the pipes' (the table's check); an air duct's is not offered (air ducts, lot 1). */
export const USER_CORRESPONDENCE_NETWORKS: readonly NetworkCode[] = PIPE_NETWORK_CODES;

/** « EF — Eau froide », as the choice lists a network. */
export function networkChoiceLabel(network: NetworkCode) {
  return `${network} — ${NETWORKS[network].label}`;
}

export type UserCorrespondencePen = {
  group_id: string;
  /** The pen's colours (a layer may hold several), as « #0000ff ». */
  colors: string[];
  width: number;
  dash: string | null;
  /** The layer's name when the page draws in layers. */
  layer_name: string | null;
};

export type UserCorrespondencePreview = {
  kind: "preview";
  pen: UserCorrespondencePen;
  network: NetworkCode;
  /** The class the reading gave the pen before (another network, a wall…), or null. */
  previous: VectorClass | null;
  /** Length of the network on the page with the correspondence, and the part it adds, in page points. */
  network_pt: number;
  added_pt: number;
  /** What the length leaves out: the network's runs that wait for a person, the grey of the background first (measure.ts ReviewExtent), in page points. */
  background_pt: number;
  /** The network's runs on the page with the correspondence, in [0, 1] of the visible page (x0, y0, x1, y1). */
  segments: Array<[number, number, number, number]>;
  /** Whether segments were left out of the drawing (never of the length). */
  segments_cut: boolean;
  /** Every run the length counts, in page points (x0, y0, x1, y1): the scale's checks read them all, never the drawing's. */
  runs_pt: Array<[number, number, number, number]>;
  /** The visible page the segments are a share of, in points (width, height). */
  page_size_pt: [number, number];
};

export type UserCorrespondenceRefusal = { kind: "refused"; message: string };

export const USER_CORRESPONDENCE_SENTENCES = {
  raster: "Cette page est une image : ses traits ne se lisent pas. Tracez la longueur à la main.",
  nothing: "Aucun trait sous ce point. Touchez un trait de la couleur du réseau.",
  background: "Ce trait est noir, gris ou presque blanc, comme le fond du plan : sa couleur ne peut pas désigner un réseau. Tracez la longueur à la main.",
  hidden: "Ce trait est sur un calque masqué du plan.",
  shared: "Les étiquettes de ce trait nomment plusieurs réseaux : la couleur seule ne suffit pas à les séparer. Tracez la longueur à la main.",
  nothingAdded: "Ce trait ne donne aucune longueur de réseau sur la page (déjà lu ainsi, ou hors du dessin mesuré).",
  unknownPen: "Cette couleur n’est plus sur la page lue. Rechargez le plan.",
} as const;

type Segment4 = [number, number, number, number];

function round(value: number) {
  return Math.round(value * 100) / 100;
}

/** The pen under a tap (page points): the group of the nearest visible stroke within the tolerance. */
export function penAtPoint(extraction: VectorPageExtraction, point: Point, tolerancePt: number) {
  return penFromModel(buildPageModel(extraction), point, tolerancePt);
}

function penFromModel(model: PageModel, point: Point, tolerancePt: number) {
  // A single tap needs only its neighbourhood. Keep grid traversal order for equidistant pens.
  const pad = 2 * tolerancePt + 1;
  const index = new SegmentIndex(model.segments, Math.max(model.extraction.width, 1), undefined, (id) => {
    if (model.segmentNearWhite[id]) return false;
    const { x0, y0, x1, y1 } = model.segments[id];
    return Math.min(x0, x1) <= point.x + pad && Math.max(x0, x1) >= point.x - pad
      && Math.min(y0, y1) <= point.y + pad && Math.max(y0, y1) >= point.y - pad;
  });
  let best: { group: number; distance: number } | null = null;
  for (const id of index.near(point, tolerancePt)) {
    const distance = distanceToSegment(point, model.segments[id]);
    if (distance > tolerancePt) continue;
    const group = model.segmentGroup[id];
    // A coloured stroke wins a tie with the background it is drawn over.
    const background = model.groups[group].grey || isGrey(model.extraction.groups[model.segmentStyle[id]].color);
    const score = distance + (background ? tolerancePt : 0);
    if (!best || score < best.distance) best = { group, distance: score };
  }
  return best ? model.groups[best.group] : null;
}

function penOf(group: GroupStats): UserCorrespondencePen {
  return { group_id: group.id, colors: [...group.colors], width: group.width, dash: group.dash, layer_name: group.layerName };
}

/** The network's runs of a reading: those a length counts, and those that wait for a person (measure.ts ReviewExtent), the grey of the background among them. */
function networkRuns(reading: Pick<VectorPageReading, "networks">, network: NetworkCode) {
  const runs = (reading.networks?.runs ?? []).filter((run) => run.network === network);
  return { counted: runs.filter((run) => !run.reviewExtent), held: runs.filter((run) => run.reviewExtent), background: runs.filter((run) => run.reviewExtent === "background") };
}

const totalLength = (runs: readonly { length_pt: number }[]) => runs.reduce((sum, run) => sum + run.length_pt, 0);

const runKey = (run: { segment: { x0: number; y0: number; x1: number; y1: number } }) =>
  [run.segment.x0, run.segment.y0, run.segment.x1, run.segment.y1].map((value) => Math.round(value * 100)).join(",");

/**
 * What saying « this pen is `network` » gives on this page: the pen (by `group_id`, or under `point` in page points), its
 * former class, and the network's length and runs once the page is read again with `kept` (the page's correspondences
 * already kept, which the member saw, « pas du tuyau » among them) and this one. A refusal says why in a sentence the
 * screen shows.
 */
export function previewUserCorrespondence(extraction: VectorPageExtraction, input: {
  kept: ReadonlyMap<string, VectorClass>;
  network: NetworkCode;
  target: { groupId: string } | { point: Point; tolerancePt: number };
  /** The page's calibration as the job read it (worker-server.ts preparationCalibration): the same scale, the same zones. */
  calibration?: PageCalibration | null;
  /** The classes the job's stored reading gave its groups (Decisions included), for the class a pen leaves. */
  stored?: ReadonlyMap<string, VectorClass | null>;
}): UserCorrespondencePreview | UserCorrespondenceRefusal {
  if (isScannedPage(extraction)) return { kind: "refused", message: USER_CORRESPONDENCE_SENTENCES.raster };
  const model = buildPageModel(extraction, { named: new Set([...input.kept.keys(), ...("groupId" in input.target ? [input.target.groupId] : [])]) });
  const group = "groupId" in input.target
    ? model.groups.find((entry) => entry.id === (input.target as { groupId: string }).groupId) ?? null
    : penFromModel(model, input.target.point, input.target.tolerancePt);
  if (!group) return { kind: "refused", message: "groupId" in input.target ? USER_CORRESPONDENCE_SENTENCES.unknownPen : USER_CORRESPONDENCE_SENTENCES.nothing };
  if (group.hidden) return { kind: "refused", message: USER_CORRESPONDENCE_SENTENCES.hidden };
  if (group.nearWhite || group.grey) return { kind: "refused", message: USER_CORRESPONDENCE_SENTENCES.background };

  const others = new Map([...input.kept].filter(([id]) => id !== group.id));
  const { before, after } = compareNetworkReadings(model, input.calibration ?? null, others, new Map([...others, [group.id, input.network]]));
  const said = after.groups.find((entry) => entry.id === group.id);
  // A colour the legend gives to several networks: the answer is for its strokes no label names (classify.ts `rest`).
  if (!said || (said.class ?? said.rest) !== input.network || said.source !== "user") return { kind: "refused", message: USER_CORRESPONDENCE_SENTENCES.shared };

  const { counted: runs, held, background } = networkRuns(after, input.network), former = networkRuns(before, input.network);
  const network_pt = totalLength(runs), waiting = new Set(held.filter((run) => run.reviewExtent !== "background").map(runKey));
  // The answer may prove a grey to be the background's, or small strokes to be marks: what it takes from the network's other pens is no part of this one's length.
  const added_pt = Math.max(0, network_pt - totalLength(former.counted.filter((run) => !waiting.has(runKey(run)))) + Math.max(0, totalLength(background) - totalLength(former.background)));
  if (!(added_pt > 0.005 || totalLength(held) - totalLength(former.held) > 0.005)) return { kind: "refused", message: USER_CORRESPONDENCE_SENTENCES.nothingAdded };

  const was = input.stored?.get(group.id) ?? before.groups.find((entry) => entry.id === group.id)?.class ?? null;
  const previous: VectorClass | null = was && was !== input.network ? was : null;
  const width = Math.max(extraction.width, 1), height = Math.max(extraction.height, 1);
  const seen = new Set<string>();
  const segments: Segment4[] = [];
  let cut = false;
  for (const run of runs) {
    const key = runKey(run);
    if (seen.has(key)) continue;
    if (segments.length === USER_CORRESPONDENCE_LIMITS.segments) {
      cut = true;
      break;
    }
    seen.add(key);
    segments.push([run.segment.x0 / width, run.segment.y0 / height, run.segment.x1 / width, run.segment.y1 / height]
      .map((value) => Math.min(1, Math.max(0, Math.round(value * 1e5) / 1e5))) as Segment4);
  }
  return {
    kind: "preview", pen: penOf(group), network: input.network,
    previous,
    network_pt: round(network_pt), added_pt: round(added_pt), background_pt: round(totalLength(held)),
    segments, segments_cut: cut,
    runs_pt: runs.map((run) => [run.segment.x0, run.segment.y0, run.segment.x1, run.segment.y1]),
    page_size_pt: [round(width), round(height)],
  };
}

/** A length in page points at the page's scale, in metres to the centimetre. */
export function correspondenceMetres(lengthPt: number, denominator: number) {
  return Math.round(pointsToMetres(lengthPt, denominator) * 100) / 100;
}
