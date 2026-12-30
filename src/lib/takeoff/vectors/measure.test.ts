import { degrees, PDFDocument, PDFName, rgb, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { confidenceMetadata } from "@/lib/takeoff/confidence-doubts";
import { lineConfidence } from "@/lib/takeoff/quantity-review-policy";
import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import { applyCorrespondences, applyDecisions, classifyByKeywords } from "@/lib/takeoff/vectors/classify";
import { isGrey, isNearWhite } from "@/lib/takeoff/vectors/colors";
import { vectorTotalDoubts } from "@/lib/takeoff/vectors/doubts";
import { extractVectorPage, type VectorGroupKey, type VectorPageExtraction, type VectorPath, type VectorText } from "@/lib/takeoff/vectors/extraction";
import { distanceToSegment, pointsToMetres, type Point } from "@/lib/takeoff/vectors/geometry";
import { mergeTextLines, readLabelBlocks } from "@/lib/takeoff/vectors/labels";
import { readLegend } from "@/lib/takeoff/vectors/legend";
import { buildPageModel } from "@/lib/takeoff/vectors/page-model";
import { vectorItemRecords } from "@/lib/takeoff/vectors/persistence";
import { BAND_GAP_PT, BAND_MAX_PT, bundle, RUN_GAP_PT } from "@/lib/takeoff/vectors/measure";
import { joinDashSeries } from "@/lib/takeoff/vectors/pipe-dashes";
import { closedOutlineBands } from "@/lib/takeoff/vectors/pipe-outlines";
import { runSegment } from "@/lib/takeoff/vectors/pipe-strokes";
import { readVectorPage, type VectorPageReading } from "@/lib/takeoff/vectors/pipeline";
import { classOfLayerName, type VectorClass } from "@/lib/takeoff/vectors/vocabulary";

// Ways the vector reading of network lengths (TI-662: measure.ts, legend.ts,
// classify.ts, colors.ts and the label blocks of labels.ts) could misreport a
// plan, written before the tests. Every page, layer name, colour and label is
// fictional (generic trade codes only); lengths are read at 1/50, where
// 283.46 pt of sheet are 5 m on site.
// Measure (one centreline per pipe):
// - a pipe drawn as a band (two outlines 2 pt apart, a tint between, a dashed
//   centre line of the same colour family) is measured 2 to 4 times;
// - the same band is split into two angle classes when its outlines lean by
//   ±0.01 pt (the rounding of the extraction straddles 0° and 180°), and is
//   measured twice;
// - a stroke drawn twice, or a pipe drawn in overlapping pieces, is counted twice;
// - two pipes of different networks 1.5 pt apart are merged into one run or
//   measured once;
// - the short caps across the ends of a band (apart, or the sides of a closed
//   outline) are counted as pipe;
// - the samples of the legend (inside its box) are measured as network;
// - a network code written alone on a pipe's row (an inline tag) turns the
//   whole pipe into a legend sample, and the pipe is not measured;
// - a dark pipe drawn as a closed band outline is taken for a diagram frame
//   (its own strokes are the network it « holds »), and is not measured.
// Legend and keywords:
// - a code alone (« EF », « EU/EV », « EG VC ») with its samples on its row does
//   not give their colour the network, or a pipe label beside a stroke does;
// - a colour drawn for EU and EU/EV is not EUV; a colour drawn for ECS and CS
//   is given one of them instead of staying « à revoir » with [CS, ECS];
// - a 30 % tint (#4d4dff of #0000ff) or a shade of a legend colour does not take
//   its network, or an unrelated colour does;
// - a grey (#808080) or near-white (#e0e0e0) sample or stroke becomes a network;
// - layer names: « FICTIF_EF » is not EF, « XX_CHW L00-S » not CHW-S, « EU/EV »
//   not EUV, « EVIER » reads as EV, a text layer naming a network is measured
//   as that network, a near-white or grey layer becomes a network;
// - a document correspondence does not replace a keyword class, or makes a
//   near-white group a network.
// Labels:
// - two text items of one baseline (split at a font change) are read as two
//   labels; « EU - PVC Me DN 40 » is not EU, pvc, DN 40;
// - two labels on adjacent lines, each naming its network, are merged into one,
//   or a continuation line (« PVC DN 40 » under « EU ») is not merged;
// - a label whose leader ends on its network's pipe gives its DN to a nearer
//   pipe of another network; a label without network names a pipe's network;
// - a DN does not reach a joined run of the same network, or crosses into
//   another network's run;
// - a shared legend colour (ECS/CS) does not take the network of the label
//   attached to its component, or takes one when two labels disagree;
// - label votes: an unclassified saturated colour group at the end of the
//   leaders of 2 labels naming CHW-S does not take CHW-S (source « label »);
//   one vote, or votes that disagree, classify it; a grey group is classified.
// Review of 3/11/2026 (written before the fixes):
// - a schematic inside a black detail frame is measured at plan scale (the
//   frame's own black edges counted as the background it holds);
// - a near-white stroke inside a network layer is measured as that network and
//   counted in the detection badge;
// - a layer hidden in the default configuration (OFF) is measured;
// - a page whose scale is not verified still gives a length;
// - an unrelated parallel stroke of the same network elsewhere on the sheet
//   splits a band's outlines into two runs (offset clusters page-wide);
// - the network of a shared colour spreads through a joined run of another
//   network to runs of other candidates;
// - in a multi-column legend, the next column's sample is given to the code
//   before it;
// - an upward label split by pdfjs is never merged; a level « R-1 » in a layer
//   name reads as a return.
// Review of PR #145 (Codex, 3/11/2026, written before the fixes):
// - of two pipes of a label's network within inline reach, the farther one takes
//   its DN because it was compared with the nearer one's distance plus 8 pt;
// - two touching sections of one network labelled DN 40 and DN 20 merge into one
//   run that keeps the first DN for the whole length; a run whose labels
//   disagree with no single place to cut keeps one of their DN instead of
//   staying « à revoir »;
// - a short pipe of another network crossing a longer pipe is dropped as its
//   cap or fitting;
// - an open dark polyline (a U-shaped wall) or a closed non-rectangular outline
//   is taken for a diagram frame, and the pipes inside it are not measured;
// - a legend code with its direction (« CHW-S », « EG-R ») is not read, so its
//   colour stays unclassified; a pipe label (« EU - PVC ») is read as a legend code.
// Second Codex round (written before the fixes):
// - a cote on a hidden layer decides the page scale (« dimension_mismatch »
//   from a dimension that is not printed);
// - a shared colour run labelled « ECS PVC DN 20 » and « CS PVC DN 20 » takes
//   the first label's network instead of staying « à revoir ».
// Third Codex round (written before the fixes):
// - a legend read in page space: under /Rotate 90 or 270 its codes run down or
//   up the page and are never read (a code written along a pipe, now
//   horizontal, is read instead), under /Rotate 180 its samples are sought on
//   the wrong side, so the pipes of its colours stay unclassified; read in
//   every text's own frame instead, a code written along a vertical pipe on a
//   horizontal sheet (an inline tag) becomes a legend entry and its pipe piece
//   is not measured.
// Review of that round (written before the fixes):
// - the sheet's axis taken from where most characters run drops the
//   horizontal legend of an upright page dominated by vertical labels (riser
//   labels), and reads a vertical inline tag as its legend instead;
// - on a page turned by /Rotate 180, the two pieces of one label tilted by a
//   fraction of a degree read at angles on both sides of ±π and are not merged.
// Fourth Codex round (written before the fix):
// - on a large sheet (A0), a pipe drawn on a long diagonal is left out of the
//   proximity index (its bounding box spans too many cells): its inline label
//   is never attached, so it is measured without material or DN, and a
//   labelled branch joined to its middle does not pass its DN on to it.
// Review of that fix (written before its own fix):
// - a long dark wall running beside a pipe, under its label, is read as the
//   label's underline: its far ends become leader tips, and the label's DN goes
//   to another pipe of its network near one of them instead of the pipe it is
//   printed on (horizontal, or on the diagonal of an A0 sheet once indexed).
// Post-merge Codex review of PR #145 (written before the fix):
// - a label tilted by a fraction of a degree (pieces sorted along their
//   direction bucket, the cut-off measured along the line's own angle) stops
//   looking for its continuation at an unrelated text of the same style far off
//   its baseline, so « EF PVC DN » and « 40 » are read without DN because
//   another part of the sheet holds a note.
// Review of that fix (written before its own fix; both on main already):
// - the same cut-off across lines: the continuation line of a tilted label
//   (« DN 40 » right-aligned 1.2 heights under « EF - PVC PRESSION », 0.019 rad)
//   lies past the search's end once projected on its direction bucket, and the
//   label is read without DN;
// - across ±π (2π is not a multiple of the 0.04 rad buckets, the last one is
//   0.0032 rad wide), the pieces of one label at π − 0.003 and −π + 0.002 fall
//   in buckets that never compare, and are read as two labels;
// - a label straddling two buckets (0.021 and 0.019 rad) whose continuation
//   lies in the bucket read first: that piece starts a line of its own before
//   its head is read, and the two are never merged.
// Detection badge:
// - the share is not classified length ÷ stroke length without near-white
//   strokes (near-white counted, or a grey wall layer not counted classified).
// Cut and propagation of DN (TI-662 L3c, written before the change; the bench
// showed bundled runs of hundreds of strokes always left « conflict »):
// - a run whose labels disagree, drawn in several strokes between the labels
//   (a pipe exported in pieces), is never cut: it stays whole without DN, and
//   both sections lose their DN;
// - the cut lands outside the two labels (a section takes the other label's
//   DN), or not at the stroke end nearest the middle of the two labels;
// - a run drawn as one stroke between two disagreeing labels keeps no DN
//   instead of being cut midway between them;
// - two disagreeing labels printed at the same place along the run (one above,
//   one below) are cut anyway, so one side gets a DN nothing says is its own,
//   instead of the run staying « conflict » (« à revoir »);
// - a conflict run stops the DN of a labelled run from reaching the runs
//   joined beyond it, or takes that DN itself;
// - a DN labelled on a parent network (EU/EV, HW) never reaches a joined run of
//   one of its members (EU, EV, HW-S), nor a member's DN its parent's run;
// - a DN crosses between two members of one parent (EU and EV, HW-S and HW-R
//   are different pipes), joined directly or through a run of their parent.
// Review of the L3c measurement PR (written before the fixes):
// - a member's label (« EU - PVC DN 40 ») attached to its parent's run (EU/EV)
//   passes its DN through that run to the other member (EV) joined to it,
//   because the DN carries the run's network instead of the label's;
// - two labels as close (in joined runs) to an unlabelled parent run, one of a
//   member and one of the parent itself, give it the member's DN because that
//   label was read first (network order), and the other member joined to it
//   then gets no DN; on a tie the run's own network must win;
// - two disagreeing labels at the same place along a run (above and below)
//   leave the whole run « conflict », the section a clear third label names
//   included (DN 20 or DN 40 lost over metres of pipe).
// Second review of the L3c measurement PR (written before the fixes):
// - a run labelled by two agreeing labels naming different networks of one
//   family (« EU - PVC DN 100 » and « EU/EV - PVC DN 100 » on one EU/EV run)
//   carries only the network of the label read first, so the other member's
//   branch (EV) gets no DN although the parent's label reaches it; the answer
//   then depends on the order the labels are read in;
// - the first wave through an unlabelled parent run (a member's DN, nearer)
//   stops every later wave there, so a member's run joined beyond it gets no DN
//   although the parent's label reaches it over legal joins.
// Third review of the L3c measurement PR (written before the fix):
// - a run holding its own label lets no other network's DN pass on through it,
//   so the other member beyond it gets none, although the parent's DN reaches
//   it over legal joins (« EU/EV » DN 100, then a run labelled « EU » DN 40,
//   then an EV branch off that run).
// One pipe drawn in a parent's and a member's colours (TI-662 L3d, written before the fix;
// on the bench, a supply whose outlines read as HW-S by its labels and whose tint read as HW
// by the legend counted twice in its DN once the DN passed between parent and member):
// - the outlines of a member's pipe and its tint, read as the parent, are measured as two
//   pipes on one axis, both given the label's DN: the pipe counts twice;
// - a return's DN reaches another return through the tint of a supply both end on, read as
//   their parent's run;
// - and a guard for the fix, green before and after it: a parent's pipe drawn
//   1.5 pt beside a member's (two pipes) must not be merged into it.
// Its limit, pinned (review of the fix): a label naming only the parent, printed
// on such a pipe, gives no DN to it (« à revoir »), never one counted twice.
// Decisions classes (TI-662 L3c, classify.ts applyDecisions, written before the code):
// - a Decisions answer replaces a keyword, legend or label class, or decides a
//   shared legend colour that the labels decide per run;
// - a Decisions network lands on a near-white, grey or hidden group;
// - a document (or user) correspondence does not win over a Decisions answer;
// - a Decisions network under 0.8 is measured (or counted in the detection
//   badge) as if it were sure, instead of a proposal with its confidence; one
//   at 0.8 or more is not measured;
// - a dark closed rectangle that Decisions proposes as a network at 0.42 (under its 0.5 margin) is
//   still not taken for a diagram frame (so the schematic inside it is
//   measured at plan scale), or one it decides at 0.9 still is;
// - a dark leader that Decisions proposes as a network at 0.42 (under its 0.5 margin) is no longer a
//   leader, so its label's DN is lost.

const A3 = { width: 1190.55, height: 841.89 };
/** Sheet points that are 5 m (and 3 m) on site at 1/50. */
const FIVE_M = 283.46;
const THREE_M = 170.08;
const CALIBRATION = { page: 1, denominator: 50, source: "test" } as const;

const BLUE = "#0000ff"; // EF in the fixture legend
const BLUE_TINT = "#8080ff"; // 50 % tint of BLUE (band fill)
const ORANGE = "#ff8000"; // EU in the fixture legend
const RED = "#ff0000"; // drawn for both ECS and CS
const MAGENTA = "#ff00ff"; // never in a legend
const GREY = "#808080";
const NEAR_WHITE = "#e0e0e0";
const BLACK = "#000000"; // leaders

type Stroke = { color: string; points: readonly number[]; width?: number; dash?: string | null; layer?: string | null; closed?: boolean;
  /** Closed and drawn over its own fill, as the extraction flags it (TI-751). */
  filled?: boolean };
type Part = { strokes?: readonly Stroke[]; texts?: readonly VectorText[] };

function line(color: string, x0: number, y0: number, x1: number, y1: number, style: Omit<Partial<Stroke>, "color" | "points"> = {}): Stroke {
  return { color, points: [x0, y0, x1, y1], ...style };
}

/** A horizontal text item; (x, y) is the baseline start, width about 0.55 height per character. */
function text(str: string, x: number, y: number, height = 6): VectorText {
  return { str, x, y, width: Math.round(0.55 * height * str.length * 100) / 100, height, angle: 0 };
}

/** One A3 page, as the extraction gives it: groups keyed by layer, colour, width and dash. */
function page(parts: readonly Part[], layers: ReadonlyArray<{ id: string; name: string }> = []): VectorPageExtraction {
  const groups: VectorGroupKey[] = [];
  const groupIndex = new Map<string, number>();
  const paths: VectorPath[] = [];
  const coordinates: number[] = [];
  for (const stroke of parts.flatMap((part) => part.strokes ?? [])) {
    const key: VectorGroupKey = { layer: stroke.layer ?? null, color: stroke.color, width: stroke.width ?? 0.5, dash: stroke.dash ?? null };
    const id = JSON.stringify([key.layer, key.color, key.width, key.dash]);
    let group = groupIndex.get(id);
    if (group === undefined) {
      group = groups.length;
      groupIndex.set(id, group);
      groups.push(key);
    }
    paths.push({ group, start: coordinates.length / 2, count: stroke.points.length / 2, closed: stroke.closed ?? false,
      ...(stroke.filled ? { filled: true } : {}) });
    coordinates.push(...stroke.points);
  }
  return {
    page: 1, pages: 1, width: A3.width, height: A3.height, userUnit: 1, rotate: 0,
    layers: layers.map((layer) => ({ ...layer, visible: true })),
    groups, texts: parts.flatMap((part) => part.texts ?? []), paths, points: Float32Array.from(coordinates),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
    memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

/** A legend row at the top left: the code alone (8 pt), then a 40 pt sample per colour on its row. */
function legendRow(code: string, row: number, colors: readonly string[]): Part {
  const label = text(code, 40, 60 + 24 * row, 8);
  const cy = label.y - label.height / 2;
  const x0 = label.x + label.width + 10;
  return { texts: [label], strokes: colors.map((color) => line(color, x0, cy, x0 + 40, cy)) };
}

/** Legend of most fixtures: EF in blue, EU in orange. */
const LEGEND: readonly Part[] = [legendRow("EF", 0, [BLUE]), legendRow("EU", 1, [ORANGE])];

/** A pipe drawn as a band along y: two outlines 2 pt apart, a tint between, a dashed centre line. */
function band(x0: number, x1: number, y: number, color: string, tint: string): Stroke[] {
  return [
    line(color, x0, y - 1, x1, y - 1),
    line(color, x0, y + 1, x1, y + 1),
    line(tint, x0, y, x1, y, { width: 1.5 }),
    line(color, x0, y, x1, y, { width: 0.25, dash: "6,3@0" }),
  ];
}

/** A 6 pt label, baseline at y, underlined by a dark leader whose other leg ends at the tip (the arrow end). */
function leaderLabel(str: string, x: number, y: number, tip: { x: number; y: number }): Part {
  const label = text(str, x, y);
  return {
    texts: [label],
    strokes: [
      line(BLACK, x - 2, y + 1, x + label.width + 2, y + 1, { width: 0.25 }),
      line(BLACK, x - 2, y + 1, tip.x, tip.y, { width: 0.25 }),
    ],
  };
}

async function printedCrossingPdf(strokes: readonly Stroke[], tip: Point) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([A3.width, A3.height]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const part of [legendRow("EF", 0, [BLUE]), { strokes }, leaderLabel("EF - cuivre DN 22", 435, 220, tip)]) {
    for (const label of part.texts ?? []) {
      sheet.drawText(label.str, { x: label.x, y: A3.height - label.y, font, size: label.height });
    }
    for (const stroke of part.strokes ?? []) {
      const [x0, y0, x1, y1] = stroke.points;
      sheet.drawLine({ start: { x: x0, y: A3.height - y0 }, end: { x: x1, y: A3.height - y1 },
        thickness: stroke.width ?? 0.5, color: stroke.color === BLUE ? rgb(0, 0, 1) : rgb(0, 0, 0) });
    }
  }
  return pdf.save();
}

function read(extraction: VectorPageExtraction, correspondences?: ReadonlyMap<string, VectorClass>) {
  return readVectorPage(extraction, { calibration: CALIBRATION, correspondences, clock: () => 0 });
}

function totals(reading: VectorPageReading) {
  return (reading.networks?.totals ?? []).map(({ network, material, dn, runs, length_m }) => ({ network, material, dn, runs, length_m }));
}

function metres(reading: VectorPageReading, network: NetworkCode) {
  return (reading.networks?.totals ?? []).filter((total) => total.network === network).reduce((sum, total) => sum + (total.length_m ?? 0), 0);
}

function classOf(reading: VectorPageReading, color: string) {
  const group = reading.groups.find((entry) => entry.layer === null && entry.colors.includes(color) && entry.dash === null && entry.width === 0.5);
  return group ? { class: group.class, source: group.source, candidates: group.candidates } : null;
}

describe("a mapped pipe with outlines shared by another network", () => {
  const TINT = "#ffc080";
  const mappedLabel = "E-M. – multicouche DN 16 + calo";
  const drainLabel = "EU - PVC DN 40";

  function readMapped({ outlineStart = 120, tintEnd = 620, tintY = 300, separateLayer = false, tintLabel }: {
    outlineStart?: number; tintEnd?: number; tintY?: number; separateLayer?: boolean; tintLabel?: string;
  } = {}) {
    const extraction = page([
      { strokes: [
        line(ORANGE, outlineStart, 299, 620, 299), line(ORANGE, outlineStart, 301, 620, 301),
        line(TINT, 120, tintY, tintEnd, tintY, { width: 1.5 }), line(ORANGE, 120, 480, 420, 480),
      ] },
      leaderLabel(mappedLabel, 190, 260, { x: 280, y: 299 }),
      leaderLabel(drainLabel, 190, 440, { x: 280, y: 480 }),
      ...(separateLayer ? [{ strokes: [line(TINT, 120, 300.75, 620, 300.75, { width: 1.5, layer: "other" })] }] : []),
      ...(tintLabel ? [{ texts: [text(tintLabel, 420, 305)] }] : []),
    ], separateLayer ? [{ id: "other", name: "FICTIF_ECS" }] : []);
    const ids = buildPageModel(extraction).groups.filter((group) => group.colors.includes(ORANGE) || group.colors.includes(TINT));
    return read(extraction, new Map(ids.map(({ id }) => [id, "ECS"])));
  }

  it("measures the mapped 500 pt band once and retains the EU pipe in the same outline ink", () => {
    const reading = readMapped();
    expect(classOf(reading, ORANGE)).toMatchObject({ class: null, candidates: expect.arrayContaining(["EU", "ECS"]) });
    expect(reading.groups.find((group) => group.colors.includes(TINT))).toMatchObject({ class: "ECS", source: "document" });
    const { runs, totals } = reading.networks!;
    expect(totals.find((total) => total.network === "ECS")).toMatchObject({
      length_pt: 500, length_m: 8.819, runs: 1, dn: 16, notation: "DN", material: "multicouche", insulated_pt: 500,
    });
    expect(totals.find((total) => total.network === "EU")).toMatchObject({ length_pt: 300, length_m: 5.292, runs: 1, dn: 40, material: "pvc" });
    expect(runs.filter((run) => run.network === "ECS")).toMatchObject([{
      segment: { x0: 120, y0: 300, x1: 620, y1: 300 }, dn: 16, label: mappedLabel, attached: "label", insulated: true,
    }]);
    expect(runs.filter((run) => run.network === "EU")).toMatchObject([{
      segment: { x0: 120, y0: 480, x1: 420, y1: 480 }, dn: 40, label: drainLabel, attached: "label", insulated: false,
    }]);

    const records = vectorItemRecords(reading, { level: null, zone: null, source: null });
    expect(records.map(({ item, geometry }) => [item.designation, item.quantity, geometry.length_m, geometry.segments_m])).toEqual([
      ["ECS multicouche DN 16", 8.82, 8.819, [[2.1167, 5.2917, 10.9361, 5.2917]]],
      ["ECS calorifuge DN 16", 8.82, 8.819, [[2.1167, 5.2917, 10.9361, 5.2917]]],
      ["EU PVC DN 40", 5.29, 5.292, [[2.1167, 8.4667, 7.4083, 8.4667]]],
    ]);
  });

  it("keeps the outline and tint extensions on either side of the common interval", () => {
    const reading = readMapped({ outlineStart: 80, tintEnd: 650, tintY: 300.5 });
    const { runs, totals } = reading.networks!;
    expect(totals.find((total) => total.network === "ECS")).toMatchObject({ length_pt: 570, length_m: 10.054, dn: 16, insulated_pt: 570 });
    expect(runs.filter((run) => run.network === "ECS")).toMatchObject([
      { segment: { x0: 80, y0: 300, x1: 620, y1: 300 }, dn: 16, insulated: true },
      { segment: { x0: 620, y0: 300.5, x1: 650, y1: 300.5 }, dn: 16, insulated: true },
    ]);
    expect(totals.find((total) => total.network === "EU")).toMatchObject({ length_pt: 300, dn: 40 });
  });

  it("keeps an overlapping ECS pipe in a separate layer", () => {
    const { runs, totals } = readMapped({ separateLayer: true }).networks!;
    expect(totals.find((total) => total.network === "ECS")).toMatchObject({ length_pt: 1000, runs: 2 });
    expect(runs.filter((run) => run.network === "ECS").map(({ segment }) => segment.y0)).toEqual([300, 300.75]);
  });

  it.each([
    { attribute: "DN", label: "ECS - multicouche DN 22 + calo", dn: 22, notation: "DN", material: "multicouche", insulated: true },
    { attribute: "notation", label: "ECS - multicouche Ø 16 + calo", dn: 16, notation: "Ø", material: "multicouche", insulated: true },
    { attribute: "material", label: "ECS - cuivre DN 16 + calo", dn: 16, notation: "DN", material: "cuivre", insulated: true },
    { attribute: "insulation", label: "ECS - multicouche DN 16", dn: 16, notation: "DN", material: "multicouche", insulated: false },
  ])("retains the two ECS pipes when their printed $attribute differs", ({ label, dn, notation, material, insulated }) => {
    const { runs } = readMapped({ tintY: 300.5, tintLabel: label }).networks!;
    expect(runs.filter((run) => run.network === "ECS")).toMatchObject([
      { segment: { y0: 300 }, length_pt: 500, dn: 16, notation: "DN", material: "multicouche", insulated: true, label: mappedLabel },
      { segment: { y0: 300.5 }, length_pt: 500, dn, notation, material, insulated, label },
    ]);
  });
});

describe("network centrelines (measure.ts)", () => {
  it("keeps a tee that touches the visible face of a pipe far from its clipped end", () => {
    const plan = page([...LEGEND, { strokes: [
      line(BLUE, 100, 100, 500, 100), line(BLUE, 100, 102, 500, 102), line(BLUE, 350, 102, 350, 400),
    ], texts: [text("EF DN 22", 250, 95)] }]);
    const branch = () => read(plan).networks!.runs.find(run => run.length_pt === 298);
    expect(branch()?.dn).toBe(22);
    for (const face of plan.paths.slice(-3, -1)) face.clipped = 1;
    expect(branch()?.dn).toBe(22);
  });

  it.each([
    ["EF DN 22", "cuivre"],
    ["EF DN 35", null],
    ["EF - PVC DN 22", "pvc"],
  ] as const)("checks the legend material against the size printed on the pipe (%s)", (label, material) => {
    const reading = read(page([
      legendRow("EF · cuivre · DN 22", 0, [BLUE]), legendRow("EU · PVC · DN 100", 1, [ORANGE]),
      { strokes: [line(BLUE, 100, 300, 400, 300)] },
      leaderLabel(label, 140, 230, { x: 180, y: 300 }),
    ]));
    expect(reading.networks?.totals.map(row => [row.material, row.length_pt])).toEqual([[material, 300]]);
    const [record] = vectorItemRecords(reading, { level: null, zone: null, source: null });
    expect(record.item.evidence.includes("EF · cuivre · DN 22")).toBe(label === "EF DN 22");
  });
  it("follows a rotated label's own leader when another starts in the empty corner of its bounds", () => {
    const label = { ...text("EU - PVC DN 32", 120, 220), angle: Math.PI / 4 };
    const plan = read(page([...LEGEND, { texts: [label], strokes: [
      line(ORANGE, 135, 305, 255, 305), line(ORANGE, 310, 260, 440, 260),
      line(BLACK, 151, 221, 175, 305), // outside the text, inside its rectangular bounds
      line(BLACK, 121, 221, 330, 259), // starts at the text and ends beside its pipe
    ] }]));
    const lines = plan.networks!.runs.filter(run => run.network === "EU");
    expect(lines.find(run => run.segment.y0 === 305)?.dn).toBeNull();
    expect(lines.find(run => run.segment.y0 === 260)?.dn).toBe(32);
  });

  it("holds the diameter for review when competing leaders have several tips on an unchanged bore", () => {
    const strokes = [
      line(ORANGE, 120, 299, 220, 299), line(ORANGE, 120, 301, 220, 301),
      line(ORANGE, 220, 298, 425, 298), line(ORANGE, 220, 302, 425, 302),
      line(ORANGE, 120, 300, 425, 300),
      line(BLACK, 289, 261, 275, 218), // a second plausible leg originating under a size label
    ];
    const reading = read(page([...LEGEND, { strokes },
      leaderLabel("EU - PVC DN 32", 130, 260, { x: 160, y: 300 }),
      leaderLabel("EU - PVC DN 50", 275, 260, { x: 255, y: 300 }),
      leaderLabel("EU - PVC DN 80", 345, 340, { x: 375, y: 300 }),
    ]));
    expect(reading.networks!.runs.filter(run => run.network === "EU")).toEqual(expect.arrayContaining([
      expect.objectContaining({ dn: 32, length_pt: 100 }),
      expect.objectContaining({ dn: null, attached: "conflict", length_pt: 205 }),
    ]));
  });

  it("keeps an upstream size off the wider section after a coaxial reducer", () => {
    const strokes = [
      line(ORANGE, 120, 299, 220, 299), line(ORANGE, 120, 301, 220, 301),
      line(ORANGE, 220, 298, 370, 298), line(ORANGE, 220, 302, 370, 302),
      line(ORANGE, 120, 300, 370, 300),
    ];
    const label = leaderLabel("EU - PVC DN 32", 130, 260, { x: 160, y: 300 });
    const reading = read(page([...LEGEND, { strokes }, label]));
    const lengths = reading.networks!.totals.filter((total) => total.network === "EU");
    expect(lengths.find((total) => total.dn === 32)?.length_pt).toBeCloseTo(100, 2);
    expect(lengths.find((total) => total.dn === null)?.length_pt).toBeCloseTo(150, 2);
  });

  it.each([
    { source: "upstream bore", tip: { x: 160, y: 300 }, upstreamDn: 32 },
    { source: "incoming elbow", tip: { x: 120, y: 360 }, upstreamDn: 32 },
    { source: "tee touching both bores", tip: { x: 245, y: 350 }, upstreamDn: null },
  ])("does not carry a size from the $source around a reducer through a tee", ({ tip, upstreamDn }) => {
    const strokes = [
      line(ORANGE, 120, 299, 220, 299), line(ORANGE, 120, 301, 220, 301),
      line(ORANGE, 220, 298, 370, 298), line(ORANGE, 220, 302, 370, 302),
      line(ORANGE, 120, 300, 370, 300), line(ORANGE, 220, 300, 250, 360), line(ORANGE, 120, 300, 120, 400),
    ];
    const label = leaderLabel("EU - PVC DN 32", 130, 260, tip);
    const reading = read(page([...LEGEND, { strokes }, label]));
    const outlet = reading.networks!.runs.find((run) => Math.max(run.segment.x0, run.segment.x1) > 360);
    expect(outlet).toMatchObject({ network: "EU", dn: null, length_pt: 150 });
    const upstream = reading.networks!.runs.find(run => distanceToSegment({ x: 150, y: 300 }, run.segment) < 0.1);
    expect(upstream?.dn).toBe(upstreamDn);
  });

  it("keeps the original size across a short collar that returns to the same bore", () => {
    const strokes = [
      line(ORANGE, 120, 299, 330, 299), line(ORANGE, 120, 301, 330, 301),
      line(ORANGE, 180, 298, 184, 298), line(ORANGE, 180, 302, 184, 302),
      line(ORANGE, 120, 300, 330, 300),
    ];
    const label = leaderLabel("EU - PVC DN 32", 130, 260, { x: 160, y: 300 });
    const reading = read(page([...LEGEND, { strokes }, label]));
    expect(reading.networks!.totals.filter((total) => total.network === "EU")).toMatchObject([
      { dn: 32, length_pt: 210 },
    ]);
  });

  it("measures a pipe drawn as a band (outlines, tint, dashed centre line) once, on its centreline", () => {
    const reading = read(page([...LEGEND, { strokes: band(100, 100 + FIVE_M, 300, BLUE, BLUE_TINT) }]));
    const ink = reading.groups.filter((group) => group.class === "EF").reduce((sum, group) => sum + group.length_pt, 0);
    expect(pointsToMetres(ink, 50)).toBeGreaterThan(20); // four strokes of 5 m and the legend sample
    expect(reading.scale.denominator).toBe(50);
    expect(totals(reading)).toEqual([{ network: "EF", material: null, dn: null, runs: 1, length_m: expect.closeTo(5, 2) }]);
    const [run] = reading.networks?.runs ?? [];
    expect(run.width_pt).toBeCloseTo(2, 2);
    expect(run.segment.y0).toBeCloseTo(300, 2);
    expect(run.segment.y1).toBeCloseTo(300, 2);
  });

  it("measures a horizontal band once when its outlines lean by ±0.01 pt (rounding across 0° and 180°)", () => {
    const x1 = 100 + FIVE_M;
    const reading = read(page([...LEGEND, {
      strokes: [line(BLUE, 100, 299, x1, 299.01), line(BLUE, 100, 301.01, x1, 301), line(BLUE_TINT, 100, 300, x1, 300, { width: 1.5 })],
    }]));
    expect(metres(reading, "EF")).toBeCloseTo(5, 2);
  });

  it("counts a stroke drawn twice, or a pipe drawn in overlapping pieces, once", () => {
    const reading = read(page([...LEGEND, {
      strokes: [
        line(BLUE, 100, 300, 100 + FIVE_M, 300), line(BLUE, 100, 300, 100 + FIVE_M, 300), // 5 m, twice
        line(BLUE, 600, 200, 600, 300), line(BLUE, 600, 280, 600, 200 + THREE_M), // 3 m in two pieces sharing 20 pt
      ],
    }]));
    expect(totals(reading)).toEqual([{ network: "EF", material: null, dn: null, runs: 2, length_m: expect.closeTo(8, 2) }]);
  });

  it("keeps two pipes of different networks 1.5 pt apart as two runs with their own lengths", () => {
    const reading = read(page([...LEGEND, {
      strokes: [line(BLUE, 100, 300, 100 + FIVE_M, 300), line(ORANGE, 100, 301.5, 100 + THREE_M, 301.5)],
    }]));
    expect(metres(reading, "EF")).toBeCloseTo(5, 2);
    expect(metres(reading, "EU")).toBeCloseTo(3, 2);
    expect(reading.networks?.runs).toHaveLength(2);
  });

  it("measures a pipe up to a crossed circular terminal without charging its ring or arms", () => {
    const radius = 3;
    const ring = Array.from({ length: 13 }, (_, i) => [
      250 + radius * Math.cos(i * Math.PI / 6), 300 + radius * Math.sin(i * Math.PI / 6),
    ]);
    const result = read(page([...LEGEND, { strokes: [
      line(BLUE, 100, 300, 250, 300),
      { color: BLUE, points: ring.slice(0, 7).flat() }, { color: BLUE, points: ring.slice(6).flat() },
      line(BLUE, 244, 300, 256, 300), line(BLUE, 250, 294, 250, 306),
      // A genuine short independent pipe has the same length and pen as an arm.
      line(BLUE, 270, 330, 282, 330),
    ] }]));
    expect(metres(result, "EF")).toBeCloseTo(pointsToMetres(162, 50), 3);
  });

  it("does not count the caps across the ends of a band, drawn apart or as the sides of a closed outline", () => {
    const x1 = 100 + FIVE_M;
    const apart = read(page([...LEGEND, {
      strokes: [...band(100, x1, 300, BLUE, BLUE_TINT), line(BLUE, 100, 299, 100, 301), line(BLUE, x1, 299, x1, 301)],
    }]));
    const outline = read(page([...LEGEND, {
      strokes: [{ color: BLUE, points: [100, 299, x1, 299, x1, 301, 100, 301, 100, 299], closed: true }, line(BLUE_TINT, 100, 300, x1, 300, { width: 1.5 })],
    }]));
    for (const reading of [apart, outline]) {
      // With its two 2 pt caps the pipe would read 5.07 m.
      expect(totals(reading)).toEqual([{ network: "EF", material: null, dn: null, runs: 1, length_m: expect.closeTo(5, 2) }]);
    }
  });

  it("does not measure the samples drawn in the legend box", () => {
    const reading = read(page([...LEGEND, { strokes: [line(BLUE, 100, 300, 100 + FIVE_M, 300)] }]));
    expect(reading.legend.boxes.length).toBeGreaterThan(0);
    // The 40 pt EF sample would add 0.71 m; the EU sample alone would make an EU total.
    expect(totals(reading)).toEqual([{ network: "EF", material: null, dn: null, runs: 1, length_m: expect.closeTo(5, 2) }]);
    expect(reading.networks?.excluded.segments).toBe(2);
  });

  it("measures a pipe whose network code is written alone on its row (an inline tag)", () => {
    // « EF » (6 pt) ends at x = 90.6 on the pipe's row; the pipe starts at x = 100.
    const reading = read(page([...LEGEND, { strokes: [line(BLUE, 100, 300, 100 + FIVE_M, 300)], texts: [text("EF", 84, 303)] }]));
    expect(metres(reading, "EF")).toBeCloseTo(5, 2);
  });

  it("measures a dark pipe drawn as a closed band outline instead of taking it for a diagram frame", () => {
    const navy = "#000099"; // lightness 0.3: dark
    const navyTint = "#6666c2"; // 40 % tint of navy
    // A 4 pt band, 1000 pt long (17.64 m): its outline covers 0.4 % of the A3 page.
    const reading = read(page([legendRow("EF", 0, [navy]), {
      strokes: [
        { color: navy, points: [100, 400, 1100, 400, 1100, 404, 100, 404, 100, 400], closed: true },
        line(navyTint, 100, 402, 1100, 402, { width: 3 }),
      ],
    }]));
    expect(classOf(reading, navy)?.class).toBe("EF");
    expect(metres(reading, "EF")).toBeCloseTo(pointsToMetres(1000, 50), 2);
  });
});

describe("a pipe drawn as a closed outline (TI-751)", () => {
  /** A closed ring through `points`, drawn over its own fill as the drawing tool exports a pipe. */
  const filledRing = (points: readonly number[]): Stroke => ({ color: BLUE, closed: true, filled: true, points });
  /** The rectangle (x0, y0) to (x1, y1) as a closed ring, clockwise from its top left corner. */
  const rectangle = (x0: number, y0: number, x1: number, y1: number) => [x0, y0, x1, y0, x1, y1, x0, y1, x0, y0];
  /** The filled outline of a band `width` wide around the axis (x0, y) to (x1, y), its two caps drawn. */
  const outline = (x0: number, x1: number, y: number, width: number) => filledRing(rectangle(x0, y - width / 2, x1, y + width / 2));
  const lengths = (reading: VectorPageReading) => (reading.networks?.runs ?? []).map((run) => run.length_pt).sort((left, right) => left - right);

  it("measures once, on its axis and without its caps, an outline whose edges are further apart than two strokes of one band", () => {
    // 3 pt between the edges: as two strokes they would be two pipes of 5 m, and the caps 0.11 m more.
    const reading = read(page([...LEGEND, { strokes: [outline(100, 100 + FIVE_M, 300, 3)] }]));
    expect(totals(reading)).toEqual([{ network: "EF", material: null, dn: null, runs: 1, length_m: expect.closeTo(5, 2) }]);
    const [run] = reading.networks?.runs ?? [];
    expect(run.width_pt).toBeCloseTo(3, 2);
    expect([run.segment.y0, run.segment.y1]).toEqual([expect.closeTo(300, 2), expect.closeTo(300, 2)]);
  });

  it("measures once a wide line printed as two filled triangles, never the seam between them", () => {
    // The line is 1.5 pt wide: its diagonal leans too much to lie on its axis.
    const wide = (x0: number, x1: number, y: number) => [filledRing([x0, y - 0.75, x0, y + 0.75, x1, y - 0.75, x0, y - 0.75]), filledRing([x0, y + 0.75, x1, y - 0.75, x1, y + 0.75, x0, y + 0.75])];
    const twice = wide(100, 130, 500);
    const reading = read(page([...LEGEND, { strokes: [...wide(100, 130, 300), ...twice, ...twice] }]));
    expect(lengths(reading)).toEqual([expect.closeTo(30, 2), expect.closeTo(30, 2)]);
  });

  it("measures a mitred outline along its axis: each leg ends where the axis turns, not at the outer corner", () => {
    // Axis (100, 300) → (400, 300) → (400, 500), 4 pt wide: 500 pt. The outer edges are 302 and 202 pt long.
    const reading = read(page([...LEGEND, { strokes: [filledRing([100, 298, 402, 298, 402, 500, 398, 500, 398, 302, 100, 302, 100, 298])] }]));
    expect(lengths(reading)).toEqual([expect.closeTo(200, 2), expect.closeTo(300, 2)]);
    expect(metres(reading, "EF")).toBeCloseTo(pointsToMetres(500, 50), 2);
  });

  it("finds the edges of an outline drawn after the strokes of a hidden layer", () => {
    // The hidden layer's strokes give no segment: the outline's sides are its own long edges, not segments further on.
    const extraction = page([{ strokes: [line(GREY, 600, 500, 700, 500, { layer: "OFF" }), line(GREY, 600, 510, 700, 510, { layer: "OFF" }),
      outline(100, 400, 300, 3)] }], [{ id: "OFF", name: "ancien" }]);
    extraction.layers = extraction.layers.map((layer) => ({ ...layer, visible: false }));
    const model = buildPageModel(extraction);
    const sides = closedOutlineBands(model, new Set(model.segments.keys()), { angle: (3 * Math.PI) / 180, width: 7 });
    expect([...sides.values()].map(({ segment }) => segment)).toEqual([
      { x0: 100, y0: 298.5, x1: 400, y1: 298.5 },
      { x0: 400, y0: 301.5, x1: 100, y1: 301.5 },
    ]);
  });

  it("keeps two pipes of one network, each drawn as a single stroke 3 pt apart, as two pipes", () => {
    const reading = read(page([...LEGEND, { strokes: [line(BLUE, 100, 300, 100 + FIVE_M, 300), line(BLUE, 100, 303, 100 + FIVE_M, 303)] }]));
    expect(totals(reading)).toEqual([{ network: "EF", material: null, dn: null, runs: 2, length_m: expect.closeTo(10, 2) }]);
  });


  it.each([
    { noteAt: "centre", bore: 9, jacket: 12, tip: 300 },
    { noteAt: "outside jacket", bore: 2, jacket: 11.5, tip: 288.5 },
  ])("holds one insulated axis for scope review when only its $noteAt is marked as retained", ({ bore, jacket, tip }) => {
    const reading = read(page([...LEGEND, { strokes: [
      ...insulatedSection(100, 300, 300, bore, jacket), line(BLUE, 100, 450, 300, 450),
      line(BLACK, 150, 198, 150, tip),
    ], texts: [text("EF existant conservé", 130, 201, 8), text("EF - cuivre DN 22", 140, 453.5)] }]));
    const axes = reading.networks!.runs.filter(run => run.network === "EF").sort((a, b) => a.segment.y0 - b.segment.y0);
    expect(axes.map(run => [run.segment.y0, run.length_pt, run.dn])).toEqual([[300, 200, null], [450, 200, 22]]);
    expect(reading.networks!.scopeReviewNetworks).toContain("EF");
  });

  function insulatedSection(from: number, to: number, y: number, boreRadius: number, jacketRadius: number) {
    return [[-jacketRadius, 0.22], [-boreRadius, 0.35], [0, 0.45], [boreRadius, 0.35], [jacketRadius, 0.22]]
      .map(([offset, width]) => line(BLUE, from, y + offset, to, y + offset, { width }));
  }

  it.each([
    { arrangement: "overlap", firstY: 300, secondY: 315 },
    { arrangement: "mirrored overlap", firstY: 315, secondY: 300 },
    { arrangement: "disjoint jackets", firstY: 300, secondY: 325 },
    { arrangement: "tangent jackets", firstY: 300, secondY: 323 },
  ])("measures each independently labelled axis with $arrangement", ({ firstY, secondY }) => {
    const reading = read(page([...LEGEND, { strokes: [
      ...insulatedSection(100, 400, firstY, 2, 11.5),
      ...insulatedSection(100, 300, secondY, 2, 11.5),
    ] }, leaderLabel("EF - cuivre DN 108", 310, 220, { x: 350, y: firstY }),
    leaderLabel("EF - cuivre DN 22", 145, 385, { x: 185, y: secondY })]));
    const axes = reading.networks!.runs.map(({ segment, network, dn, length_pt }) => [network, dn, segment.y0, segment.y1, length_pt]);
    expect(axes.toSorted((a, b) => Number(a[1]) - Number(b[1]))).toEqual([
      ["EF", 22, secondY, secondY, 200],
      ["EF", 108, firstY, firstY, 300],
    ]);
  });

  it("keeps a labelled neighbouring pipe when it appears to form a symmetric inner jacket", () => {
    const reading = read(page([...LEGEND, { strokes: [
      ...insulatedSection(100, 400, 300, 2, 11.5),
      line(BLUE, 100, 300 - 5.5, 300, 300 - 5.5, { width: 0.19 }),
      line(BLUE, 100, 300 + 5.5, 300, 300 + 5.5, { width: 0.19 }),
    ] }, leaderLabel("EF - cuivre DN 108", 310, 220, { x: 350, y: 300 }),
    leaderLabel("EF - cuivre DN 22", 145, 385, { x: 185, y: 305.5 })]));
    expect(reading.networks!.runs.filter(run => run.dn === 22).map(({ segment, length_pt }) => [segment.y0, segment.y1, length_pt]))
      .toEqual([[305.5, 305.5, 200]]);
  });

  it("leaves two equally plausible jacket spans unresolved in either path order", () => {
    const rest = insulatedSection(100, 400, 300, 2, 11.5).slice(1);
    const alternatives = [
      line(BLUE, 100, 288.5, 380, 288.5, { width: 0.22 }),
      line(BLUE, 120, 288.5, 400, 288.5, { width: 0.22 }),
    ];
    const measured = (strokes: Stroke[]) => read(page([...LEGEND, { strokes: [...rest, ...strokes] }])).networks!.runs
      .map(({ segment, length_pt }) => [segment.y0, segment.x0, segment.x1, length_pt]).sort();

    const expected = [[288.5, 100, 400, 300], [300, 100, 400, 300], [311.5, 100, 400, 300]].sort();
    expect(measured(alternatives)).toEqual(expected);
    expect(measured(alternatives.toReversed())).toEqual(expected);
  });

  it("keeps the bore label off a disconnected pipe alongside the jacket", () => {
    const reading = read(page([...LEGEND, { strokes: [
      ...insulatedSection(100, 300, 300, 4, 8), line(BLUE, 100, 310, 300, 310),
    ] }, leaderLabel("EF - cuivre DN 108", 70, 220, { x: 150, y: 300 })]));
    expect(reading.networks!.runs.toSorted((a, b) => a.segment.y0 - b.segment.y0).map(run => [run.segment.y0, run.dn, run.length_pt]))
      .toEqual([[300, 108, 200], [310, null, 200]]);
  });

  it("preserves two independent pipes identified by leaders stopping short of the ink", () => {
    const reading = read(page([...LEGEND, { strokes: insulatedSection(100, 300, 300, 4, 8) },
      leaderLabel("EF - cuivre DN 20", 85, 220, { x: 150, y: 301.5 }),
      leaderLabel("EF - cuivre DN 32", 225, 380, { x: 250, y: 309.5 })]));
    for (const dn of [20, 32]) {
      expect(reading.networks!.totals.find(total => total.dn === dn)?.length_pt).toBeCloseTo(200, 2);
    }
  });

  it("stops a bore label where a continuous rail changes from jacket to wall", () => {
    const pair = (from: number, to: number, radius: number, width: number) =>
      [-radius, radius].map(dy => line(BLUE, from, 300 + dy, to, 300 + dy, { width }));
    const reading = read(page([...LEGEND, { strokes: [
      line(BLUE, 100, 300, 300, 300, { width: 0.45 }), line(BLUE, 300, 300, 500, 300, { width: 0.45 }),
      ...pair(100, 300, 1, 0.22), ...pair(100, 500, 2, 0.35), ...pair(300, 500, 3, 0.22),
    ] }, leaderLabel("EF - cuivre DN 20", 70, 220, { x: 150, y: 300 })]));
    expect(reading.networks!.totals.toSorted((a, b) => (a.dn ?? 0) - (b.dn ?? 0)).map(total => [total.dn, total.length_pt]))
      .toEqual([[null, 200], [20, 200]]);
  });

  it("keeps a single axis when consecutive collinear parts of it have different size labels", () => {
    const strokes = insulatedSection(100, 500, 300, 4, 8).map(stroke => stroke.width === 0.45
      ? { ...stroke, points: [100, 300, 300, 300, 500, 300] } : stroke);
    const reading = read(page([...LEGEND, { strokes },
      leaderLabel("EF - cuivre DN 20", 105, 200, { x: 200, y: 300 }),
      leaderLabel("EF - cuivre DN 32", 405, 380, { x: 400, y: 300 })]));
    expect(reading.networks!.totals.toSorted((a, b) => (a.dn ?? 0) - (b.dn ?? 0)).map(t => [t.dn, t.length_pt]))
      .toEqual([[20, 200], [32, 200]]);
  });

  it("preserves a separate parent pipe inside its child's insulation envelope", () => {
    const strokes = insulatedSection(100, 300, 300, 4, 8).map(stroke => ({...stroke, layer: "1"}));
    const reading = read(page([{ strokes: [...strokes, line(BLUE, 100, 306, 300, 306, { layer: "2" })] }],
      [{ id: "1", name: "FICTIF_CHW-S" }, { id: "2", name: "FICTIF_CHW" }]));
    expect(reading.networks!.totals.map(t => [t.network, t.length_pt]).sort()).toEqual([["CHW", 200], ["CHW-S", 200]].sort());
  });

  it("attaches a size leader on the printed jacket beyond the reach of the measured axis", () => {
    const reading = read(page([...LEGEND, { strokes: insulatedSection(100, 300, 300, 2, 11.5) },
      leaderLabel("EF - cuivre DN 108", 70, 220, { x: 150, y: 288.5 })]));
    expect(reading.networks!.runs.map(run => [run.dn, run.material, run.length_pt, run.segment.y0]))
      .toEqual([[108, "cuivre", 200, 300]]);
  });

  it.each([1, 2])("keeps a shared jacket printed %i time(s) from becoming a third pipe or assigning its size", copies => {
    const upper = insulatedSection(100, 300, 300, 2, 11.5);
    const lower = insulatedSection(100, 300, 323, 2, 11.5).filter(stroke => copies === 2 || stroke.points[1] !== 311.5);
    const reading = read(page([...LEGEND, { strokes: [...upper, ...lower] },
      leaderLabel("EF - cuivre DN 108", 70, 220, { x: 150, y: 311.5 }),
      leaderLabel("EF - cuivre DN 22", 225, 380, { x: 250, y: 323 })]));
    const axes = reading.networks!.runs.toSorted((a, b) => a.segment.y0 - b.segment.y0);
    expect(axes.map(run => [run.segment.y0, run.dn, run.length_pt])).toEqual([[300, null, 200], [323, 22, 200]]);
  });

  it("keeps an inline size on a shared jacket ambiguous beside an explicitly named pipe", () => {
    const upper = insulatedSection(100, 300, 300, 2, 11.5);
    const lower = insulatedSection(100, 300, 323, 2, 11.5).filter(stroke => stroke.points[1] !== 311.5);
    const reading = read(page([...LEGEND, { strokes: [...upper, ...lower], texts: [text("EF - cuivre DN 108", 138, 314.5)] },
      leaderLabel("EF - cuivre DN 22", 225, 380, { x: 250, y: 323 })]));
    const axes = reading.networks!.runs.toSorted((a, b) => a.segment.y0 - b.segment.y0);
    expect(axes.map(run => [run.segment.y0, run.dn, run.length_pt])).toEqual([[300, null, 200], [323, 22, 200]]);
  });

  it.each([
    { corner: "outside", x: 411.5, y: 288.5 },
    { corner: "inside", x: 388.5, y: 311.5 },
  ])("keeps the size on the printed $corner corner of a mitred insulated elbow", ({ x, y }) => {
    const strokes = [[-11.5, 0.22], [-2, 0.35], [0, 0.45], [2, 0.35], [11.5, 0.22]].map(([dy, width]) => ({
      color: BLUE, width, points: [100, 300 + dy, 400 - dy, 300 + dy, 400 - dy, 500],
    }));
    const reading = read(page([...LEGEND, { strokes }, leaderLabel("EF - cuivre DN 108", 435, 220, { x, y })]));
    expect(reading.networks!.totals.map(total => [total.dn, total.material, total.length_pt])).toEqual([[108, "cuivre", 500]]);
  });

  it("retains a reversed printed corner split by extra PDF vertices in both overhangs", () => {
    const strokes = [[-11.5, 0.22], [-2, 0.35], [0, 0.45], [2, 0.35], [11.5, 0.22]].map(([dy, width]) => {
      const x = 400 - dy, y = 300 + dy;
      const points = dy === -11.5 ? [[100, y], [405, y], [x, y], [x, 294], [x, 500]] : [[100, y], [x, y], [x, 500]];
      return { color: BLUE, width, points: points.reverse().flat() };
    });
    const reading = read(page([...LEGEND, { strokes }, leaderLabel("EF - cuivre DN 108", 435, 220, { x: 411.5, y: 288.5 })]));
    expect(reading.networks!.totals.map(total => [total.dn, total.material, total.length_pt])).toEqual([[108, "cuivre", 500]]);
  });

  it("preserves separate supply and return pipes with identical diameter and material", () => {
    const strokes = insulatedSection(100, 300, 300, 4, 8).map(stroke => ({ ...stroke, layer: "water" }));
    const reading = read(page([{ strokes }, leaderLabel("CHW-S - cuivre DN 20", 145, 230, { x: 164, y: 296 }),
      leaderLabel("CHW-R - cuivre DN 20", 190, 378, { x: 248, y: 304 })], [{ id: "water", name: "FICTIF_CHW" }]));
    const tagged = reading.networks!.runs.filter(run => run.dn === 20).toSorted((a, b) => a.segment.y0 - b.segment.y0);
    expect(tagged.map(run => [run.segment.y0, run.label, run.material, run.length_pt])).toEqual([
      [296, "CHW-S - cuivre DN 20", "cuivre", 200], [304, "CHW-R - cuivre DN 20", "cuivre", 200],
    ]);
  });

  function insulatedTee(branchStart = 300) {
    const branch = insulatedSection(branchStart, 500, 250, 2, 11.5).map(stroke => {
      const [y0, x0, y1, x1] = stroke.points;
      return { ...stroke, points: [x0, y0, x1, y1] };
    });
    return [...insulatedSection(100, 400, 300, 2, 11.5), ...branch];
  }

  it("keeps a size printed on both the main and the connected branch of an insulated tee", () => {
    const label = text("EF - cuivre DN 108", 155, 385, 7);
    const reading = read(page([...LEGEND, { texts: [label], strokes: [
      ...insulatedTee(),
      line(BLACK, 170, 383, 150, 288.5), line(BLACK, 200, 383, 261.5, 400),
    ] }]));
    expect(reading.networks!.totals.map(total => [total.dn, total.material, total.length_pt])).toEqual([[108, "cuivre", 500]]);
  });

  it.each([
    { target: "tube wall", start: 302, diameter: 108, material: "cuivre", length: 498 },
    { target: "jacket alone", start: 311.5, diameter: null, material: null, length: 488.5 },
  ])("traces two leaders when a branch reaches the $target", ({ start, diameter, material, length }) => {
    const reading = read(page([...LEGEND, { texts: [text("EF - cuivre DN 108", 155, 385, 7)], strokes: [
      ...insulatedTee(start),
      line(BLACK, 170, 383, 150, 288.5), line(BLACK, 200, 383, 261.5, 400),
    ] }]));
    expect(reading.networks!.totals.map(total => [total.dn, total.material, total.length_pt])).toEqual([[diameter, material, length]]);
  });

  it("leaves two nearly parallel pipes without a shared size when the branch grazes the end cap", () => {
    const length = Math.hypot(190, 10);
    const nx = -10 / length, ny = 190 / length;
    const neighbour = insulatedSection(0, 190, 0, 2, 11.5).map(stroke => {
      const offset = stroke.points[1];
      return { ...stroke, points: [400 + offset * nx, 302.15 + offset * ny, 590 + offset * nx, 312.15 + offset * ny] };
    });
    const label = leaderLabel("EF - cuivre DN 108", 132, 575, { x: 142, y: 288.5 });
    const secondTip = { x: 400 + 0.74 * 190 + 11.5 * nx, y: 302.15 + 0.74 * 10 + 11.5 * ny };
    const reading = read(page([...LEGEND, { texts: label.texts, strokes: [
      ...insulatedSection(100, 400, 300, 2, 11.5), ...neighbour, ...label.strokes!,
      line(BLACK, 134 + label.texts![0].width, 576, secondTip.x, secondTip.y, { width: 0.25 }),
    ] }]));
    expect(reading.networks!.runs.map(run => [run.dn, run.material])).toEqual([[null, null], [null, null]]);
  });

  it.each([252, 261.5])("labels the whole tee where the branch rail at x=%s terminates on the main", x => {
    const reading = read(page([...LEGEND, { strokes: insulatedTee() },
      leaderLabel("EF - cuivre DN 108", 435, 220, { x, y: 300 })]));
    expect(reading.networks!.totals.map(total => [total.dn, total.material, total.length_pt])).toEqual([[108, "cuivre", 500]]);
  });

  it("keeps conflicting sizes at the same tip on the tee branch for review", () => {
    const reading = read(page([...LEGEND, { texts: [text("EF - cuivre DN 108", 173, 369, 7), text("EF - cuivre DN 22", 331, 425, 7)],
      strokes: [...insulatedTee(),
        line(BLACK, 185, 367, 175, 288.5), line(BLACK, 219, 367, 261.5, 386), line(BLACK, 343, 423, 261.5, 386)] }]));
    const runs = reading.networks!.runs.toSorted((a, b) => a.length_pt - b.length_pt);
    expect(runs.map(run => [run.dn, run.attached, run.length_pt])).toEqual([[null, "conflict", 200], [108, "label", 300]]);
  });

  it("holds the diameter for review when one label points to two disconnected insulated pipes", () => {
    const label = text("EF - cuivre DN 108", 154, 365, 7);
    const reading = read(page([...LEGEND, { texts: [label], strokes: [
      ...insulatedSection(100, 300, 300, 2, 11.5), ...insulatedSection(100, 400, 410, 2, 11.5),
      line(BLACK, 170, 363, 175, 288.5), line(BLACK, 202, 363, 233, 421.5),
    ] }]));
    const pipes = reading.networks!.runs.toSorted((a, b) => a.length_pt - b.length_pt);
    expect(pipes.map(run => [run.dn, run.material, run.length_pt])).toEqual([[null, null, 200], [null, null, 300]]);
  });

  it("uses a single size label pointing to both sides of the same insulated U", () => {
    const strokes = [[-11.5, 0.22], [-2, 0.35], [0, 0.45], [2, 0.35], [11.5, 0.22]].map(([dy, width]) => ({
      color: BLUE, width, points: [100, 300 + dy, 400 - dy, 300 + dy, 400 - dy, 450 - dy, 100, 450 - dy],
    }));
    const label = text("EF - cuivre DN 108", 154, 374, 7);
    const reading = read(page([...LEGEND, { texts: [label], strokes: [...strokes,
      line(BLACK, 170, 372, 175, 288.5), line(BLACK, 202, 372, 233, 461.5)] }]));
    expect(reading.networks!.totals.map(total => [total.dn, total.material, total.length_pt])).toEqual([[108, "cuivre", 750]]);
  });

  it("recognises the five arms of a monochrome elbow across harmless extra PDF vertices", () => {
    const strokes = [-8, -4, 0, 4, 8].map(offset => {
      const x = 400 - offset, y = 300 + offset;
      const stations = [100, 220, 310, 399, 402].filter(at => at < x);
      return { color: BLUE, width: 0.35, points: [...stations.flatMap(at => [at, y]), x, y, x, 500] };
    });
    expect(metres(read(page([...LEGEND, { strokes }])), "EF")).toBeCloseTo(pointsToMetres(500, 50), 2);
  });

  it("keeps five monochrome pipes that end against an oblique boundary without a drawn elbow", () => {
    const strokes = [-8, -4, 0, 4, 8].map(offset => line(BLUE, 100, 300 + offset, 300 + offset, 300 + offset));
    expect(lengths(read(page([...LEGEND, { strokes }])))).toEqual([192, 196, 200, 204, 208]);
  });

  it("keeps the full length of two pipes named separately on the apparent walls of a jacket", () => {
    const reading = read(page([...LEGEND, { strokes: insulatedSection(100, 300, 300, 4, 8),
      texts: [text("EF - cuivre DN 20", 138, 299), text("EF - cuivre DN 32", 238, 307)] }]));
    for (const dn of [20, 32]) {
      expect(reading.networks?.totals.find(total => total.dn === dn)?.length_pt).toBeCloseTo(200, 2);
    }
  });

  it("preserves independent pipes specified by inline text beside different rails", () => {
    const reading = read(page([...LEGEND, { strokes: insulatedSection(100, 300, 300, 4, 8),
      texts: [text("EF - cuivre DN 20", 138, 301.5), text("EF - cuivre DN 32", 238, 309.5)] }]));
    for (const dn of [20, 32]) {
      expect(reading.networks?.totals.find(total => total.dn === dn)?.length_pt).toBeCloseTo(200, 2);
    }
  });

  it("uses the nearest printed jacket for an inline size beyond the reach of the axis", () => {
    const reading = read(page([...LEGEND, { strokes: insulatedSection(100, 300, 300, 2, 11.5),
      texts: [text("EF - cuivre DN 108", 138, 280)] }]));
    expect(reading.networks!.runs.map(run => [run.dn, run.material, run.length_pt, run.segment.y0]))
      .toEqual([[108, "cuivre", 200, 300]]);
  });

  it("stops a labelled diameter at a reduction inside a constant jacket", () => {
    const reading = read(page([...LEGEND, { strokes: [...insulatedSection(100, 300, 300, 4, 8), ...insulatedSection(300, 500, 300, 2, 8)] },
      leaderLabel("EF - cuivre DN 108", 190, 245, { x: 200, y: 300 })]));
    expect(reading.networks?.totals.find(row => row.dn === 108)?.length_pt).toBeCloseTo(200, 2);
    expect(reading.networks?.totals.find(row => row.dn === null)?.length_pt).toBeCloseTo(200, 2);
  });

  it("preserves both pipe axes where their insulation boundaries coincide", () => {
    const reading = read(page([...LEGEND, { strokes: [...insulatedSection(100, 300, 300, 4, 8), ...insulatedSection(100, 300, 316, 4, 8)] }]));
    expect(lengths(reading)).toEqual([200, 200]);
  });

  it("keeps each extension outside the common span of the jacket and the pipe walls", () => {
    const strokes = insulatedSection(250, 350, 300, 4, 8).map(stroke => stroke.width === 0.22
      ? line(BLUE, 100, stroke.points[1], 500, stroke.points[3], { width: stroke.width }) : stroke);
    const reading = read(page([...LEGEND, { strokes }]));
    expect(lengths(reading)).toEqual([100, 150, 150, 150, 150]);
  });

  it("measures all along a narrow closed loop of pipe drawn without a fill: only a fill makes an outline a band", () => {
    // A single-line pipe drawn as one closed stroke, 300 pt by 6 pt: the shape of a pipe outline, but 612 pt of pipe.
    const reading = read(page([...LEGEND, { strokes: [{ color: BLUE, closed: true, points: rectangle(100, 300, 400, 306) }] }]));
    expect(metres(reading, "EF")).toBeCloseTo(pointsToMetres(612, 50), 2);
  });

  it("counts once a stroke of the network drawn along the axis between the two sides of an outline", () => {
    // The sides are 3 pt from the axis, further than two strokes of one band may be: still one pipe of 300 pt.
    const reading = read(page([...LEGEND, { strokes: [outline(100, 400, 300, 6), line(BLUE, 100, 300, 400, 300)] }]));
    expect(lengths(reading)).toEqual([expect.closeTo(300, 2)]);
  });

  it("reads an outline holding two pipes of the network side by side as those two pipes: a sleeve is not a band", () => {
    // A filled sleeve 7 pt wide around two single-line pipes 3 pt apart.
    // Its edges are read as any strokes, each long one with the pipe beside it; its closing edges stay short runs, as before TI-751.
    const reading = read(page([...LEGEND, { strokes: [outline(100, 400, 300, 7), line(BLUE, 100, 298.5, 400, 298.5), line(BLUE, 100, 301.5, 400, 301.5)] }]));
    expect(lengths(reading).filter((length) => length > 100)).toEqual([expect.closeTo(300, 2), expect.closeTo(300, 2)]);
  });

  it("keeps two outlines of one network as two pipes even where their widths overlap", () => {
    const reading = read(page([...LEGEND, { strokes: [filledRing(rectangle(100, 298, 400, 302)), filledRing(rectangle(100, 301, 400, 305))] }]));
    expect(lengths(reading)).toEqual([expect.closeTo(300, 2), expect.closeTo(300, 2)]);
  });

  it("reads a filled outline 300 pt long and 2 pt wide inside an insulation outline 6 pt wide as one pipe of 300 pt", () => {
    const reading = read(page([...LEGEND, { strokes: [outline(100, 400, 300, 6), outline(100, 400, 300, 2)] }]));
    expect(lengths(reading)).toEqual([expect.closeTo(300, 2)]);
  });

  it("reads a sleeve 7 pt wide holding two outlines 2 pt wide as those two pipes, not as one", () => {
    // Sleeve from y 296.5 to 303.5, no wider than a band; pipes from 297 to 299 and from 301 to 303: each pipe takes
    // the sleeve edge beside it. The sleeve's closing edges stay short runs, as an unfilled outline's do.
    const reading = read(page([...LEGEND, { strokes: [outline(100, 400, 300, 7), outline(100, 400, 298, 2), outline(100, 400, 302, 2)] }]));
    expect(lengths(reading).filter((length) => length > 100)).toEqual([expect.closeTo(300, 2), expect.closeTo(300, 2)]);
  });

  it("counts once the open lines of the network drawn just outside the sides of an outline", () => {
    // An outline from y 299 to 301 between two insulation lines at y 298 and y 302: one pipe of 300 pt.
    const reading = read(page([...LEGEND, { strokes: [outline(100, 400, 300, 2), line(BLUE, 100, 298, 400, 298), line(BLUE, 100, 302, 400, 302)] }]));
    expect(lengths(reading)).toEqual([expect.closeTo(300, 2)]);
  });

  describe("a reducer drawn as one filled outline, 2 pt wide from x 120 to 320, then 4 pt wide to x 470, with its core", () => {
    const reducer = (color: string) => [
      { color, closed: true, filled: true, points: [120, 299, 320, 299, 320, 298, 470, 298, 470, 302, 320, 302, 320, 301, 120, 301, 120, 299] },
      line(color, 120, 300, 470, 300),
    ];

    it("measures it once along its axis: 350 pt", () => {
      const reading = read(page([...LEGEND, { strokes: reducer(BLUE) }]));
      expect(metres(reading, "EF")).toBeCloseTo(pointsToMetres(350, 50), 2);
    });

    it("keeps a size labelled on the narrow section off the wide one", () => {
      const reading = read(page([...LEGEND, { strokes: reducer(ORANGE) }, leaderLabel("EU - PVC DN 32", 130, 260, { x: 160, y: 300 })]));
      const sizes = reading.networks!.totals.filter((total) => total.network === "EU").map(({ dn, length_pt }) => [dn, length_pt]);
      expect(sizes).toEqual(expect.arrayContaining([[32, expect.closeTo(200, 2)], [null, expect.closeTo(150, 2)]]));
      expect(sizes).toHaveLength(2);
    });
  });

  it("measures once an outline drawn twice over itself", () => {
    // The same filled and stroked rectangle repeated in one network and layer: one pipe of 300 pt.
    const reading = read(page([...LEGEND, { strokes: [outline(100, 400, 300, 2), outline(100, 400, 300, 2)] }]));
    expect(lengths(reading)).toEqual([expect.closeTo(300, 2)]);
  });

  it("measures an outline whose two sides are cut at different points as one pipe of its whole length", () => {
    // 300 pt by 2 pt, a vertex at x 250 on its top edge and at x 253 on its bottom edge.
    const reading = read(page([...LEGEND, { strokes: [filledRing([100, 299, 250, 299, 400, 299, 400, 301, 253, 301, 100, 301, 100, 299])] }]));
    expect(lengths(reading)).toEqual([expect.closeTo(300, 2)]);
  });

  it("keeps the two legs of an H-shaped outline as two pipes, though their stem joins them at the middle", () => {
    // Legs 2 pt wide along y 300 and y 305, x 100 to 400, joined by a stem from x 249 to 251: 5 pt across the whole.
    const reading = read(page([...LEGEND, { strokes: [filledRing([
      100, 299, 400, 299, 400, 301, 251, 301, 251, 304, 400, 304, 400, 306, 100, 306, 100, 304, 249, 304, 249, 301, 100, 301, 100, 299,
    ])] }]));
    const legs = (reading.networks?.runs ?? []).filter((run) => run.length_pt > 100);
    expect(legs.map((run) => [run.segment.y0, run.length_pt])).toEqual([
      [expect.closeTo(300, 2), expect.closeTo(300, 2)],
      [expect.closeTo(305, 2), expect.closeTo(300, 2)],
    ]);
  });

  it("leaves an outline of more edges than it pairs to its strokes", () => {
    // A 3 pt band whose right end is a round cap exported as 600 chords: past the bound, its long edges stay two pipes.
    const cap = Array.from({ length: 601 }, (_, index) => {
      const angle = -Math.PI / 2 + (Math.PI * index) / 600;
      return [400 + 1.5 * Math.cos(angle), 300 + 1.5 * Math.sin(angle)];
    }).flat();
    const reading = read(page([...LEGEND, { strokes: [filledRing([100, 298.5, ...cap, 100, 301.5, 100, 298.5])] }]));
    // Within half a point: the chords of the cap nearest the long edges run along them.
    expect(lengths(reading).filter((length) => length > 100)).toEqual([expect.closeTo(300, 0), expect.closeTo(300, 0)]);
  });

  it("keeps the two legs of an outline that turns back on itself as two pipes, however near they run", () => {
    // A 2 pt band going out along y 300 and back along y 303: 1 pt of paper lies between the legs, outside the outline,
    // and the whole is 5 pt wide, no more than one band may be. Axis: 403 pt out, 3 pt across, 403 pt back.
    const reading = read(page([...LEGEND, { strokes: [filledRing([100, 299, 504, 299, 504, 304, 100, 304, 100, 302, 502, 302, 502, 301, 100, 301, 100, 299])] }]));
    const legs = (reading.networks?.runs ?? []).filter((run) => run.length_pt > 100);
    expect(legs.map((run) => [run.segment.y0, run.width_pt, run.length_pt])).toEqual([
      [expect.closeTo(300, 2), expect.closeTo(2, 2), expect.closeTo(403, 2)],
      [expect.closeTo(303, 2), expect.closeTo(2, 2), expect.closeTo(403, 2)],
    ]);
  });

  it("leaves a closed outline no longer than twice its width to its strokes: it is not a band", () => {
    // A filled shape of 12 pt by 6.5: its edges face each other across its inside, but alongside for less than two widths.
    const reading = read(page([...LEGEND, { strokes: [outline(100, 112, 300, 6.5)] }]));
    expect(reading.networks?.runs.map((run) => run.length_pt).sort((a, b) => a - b)).toEqual([6.5, 6.5, 12, 12].map((length) => expect.closeTo(length, 2)));
  });

  it("leaves a closed outline wider than a band to its strokes: a loop of pipe is measured all along", () => {
    // A filled loop 300 pt by 20 pt drawn as one closed stroke: 640 pt of pipe.
    const reading = read(page([...LEGEND, { strokes: [outline(100, 400, 300, 20)] }]));
    expect(metres(reading, "EF")).toBeCloseTo(pointsToMetres(640, 50), 2);
  });
});

describe("a pipe drawn as dashes one by one (TI-752)", () => {
  type DashStyle = { drawn?: number; blank?: number } & Omit<Partial<Stroke>, "color" | "points" | "dash">;
  /** `count` dashes along y from x, `drawn` pt long and `blank` pt apart: as a pipe, they end at x + count × (drawn + blank) − blank. */
  const dashes = (color: string, x: number, y: number, count: number, { drawn = 9, blank = 4.5, ...style }: DashStyle = {}) =>
    Array.from({ length: count }, (_, index) => line(color, x + index * (drawn + blank), y, x + index * (drawn + blank) + drawn, y, style));
  /** The runs measured on the row y, left to right: network, start and length in points. */
  const row = (reading: VectorPageReading, y: number) => (reading.networks?.runs ?? [])
    .filter((run) => Math.abs(run.segment.y0 - y) < 1 && Math.abs(run.segment.y1 - y) < 1)
    .map((run) => ({ network: run.network, x: Math.round(Math.min(run.segment.x0, run.segment.x1) * 100) / 100, length: Math.round(run.length_pt * 100) / 100 }))
    .sort((left, right) => left.x - right.x);

  it("measures dashes from the start of the first to the end of the last, and ends the pipe where a blank breaks their pitch", () => {
    // 20 dashes every 13.5 pt (265.5 pt), 8 pt of paper, then 10 more (130.5 pt): two pipes end to end.
    const reading = read(page([...LEGEND, { strokes: [...dashes(BLUE, 100, 300, 20), ...dashes(BLUE, 373.5, 300, 10)] }]));
    expect(row(reading, 300)).toEqual([{ network: "EF", x: 100, length: 265.5 }, { network: "EF", x: 373.5, length: 130.5 }]);
  });

  it("makes no pipe of strokes that are no dashes: two alone, too long, too far apart, off one line, chords, two pens, or as long as their blanks", () => {
    const reading = read(page([...LEGEND, { strokes: [
      ...dashes(BLUE, 100, 300, 2),
      ...dashes(BLUE, 100, 350, 3, { drawn: 40 }),
      ...dashes(BLUE, 100, 420, 3, { drawn: 19, blank: 12 }),
      // The middle dash lies on a line 3 pt off the others': a dash of a parallel pipe.
      line(BLUE, 100, 450, 109, 450), line(BLUE, 113.5, 453, 122.5, 453), line(BLUE, 127, 450, 136, 450),
      // Three chords of a curve, 2.5° apart, their joints 0.5 pt long: no blank.
      line(BLUE, 100, 500, 105, 500), line(BLUE, 105.4995, 500.0218, 110.4947, 500.2399), line(BLUE, 110.9928, 500.2835, 115.9738, 500.7193),
      // Each mark drawn in two pens: a pattern, not a dashed line.
      ...dashes(BLUE, 100, 550, 3), ...dashes(BLUE, 100, 550, 3, { width: 1 }),
      // Dashes as long as their blanks.
      ...dashes(BLUE, 100, 600, 5, { blank: 9 }),
    ] }]));
    const lengths = (y: number) => row(reading, y).map((run) => run.length);
    expect(lengths(300)).toEqual([9, 9]);
    expect(lengths(350)).toEqual([40, 40, 40]);
    expect(lengths(420)).toEqual([19, 19, 19]);
    expect([...lengths(450), ...lengths(453)]).toEqual([9, 9, 9]);
    expect(lengths(500)).toEqual([5, 5, 5]);
    expect(lengths(550)).toEqual([9, 9, 9]);
    expect(lengths(600)).toEqual([9, 9, 9, 9, 9]);
  });

  it("measures a dash-dot line as one pipe, whatever the length of its dashes, and no blank without a dot of its own pen", () => {
    /** Dashes of 30 pt, `dots` dots of no length every 7 pt between two of them. */
    const dotted = (y: number, count: number, dots: number, pen: Omit<Partial<Stroke>, "color" | "points"> = {}) => Array.from({ length: count }, (_, index) => {
      const x = 100 + index * (30 + 7 * (dots + 1));
      return [line(BLUE, x, y, x + 30, y), ...(index === count - 1 ? [] : Array.from({ length: dots }, (__, dot) => line(BLUE, x + 37 + 7 * dot, y, x + 37 + 7 * dot, y, pen)))];
    }).flat();
    const reading = read(page([...LEGEND, { strokes: [...dotted(300, 5, 1), ...dotted(350, 2, 2), ...dotted(400, 3, 1, { width: 1 })] }]));
    expect(row(reading, 300)).toEqual([{ network: "EF", x: 100, length: 206 }]);
    expect(row(reading, 350)).toEqual([{ network: "EF", x: 100, length: 81 }]);
    expect(row(reading, 400).map((run) => run.length)).toEqual([30, 30, 30]);
  });

  it("joins no dash of another network or another layer to a pipe, however regular their pitch", () => {
    const colours = read(page([...LEGEND, { strokes: [...dashes(BLUE, 100, 300, 5), ...dashes(ORANGE, 167.5, 300, 5)] }]));
    expect(row(colours, 300)).toEqual([{ network: "EF", x: 100, length: 63 }, { network: "EU", x: 167.5, length: 63 }]);
    const layers = read(page([{ strokes: [...dashes(BLUE, 100, 300, 5, { layer: "1" }), ...dashes(BLUE, 167.5, 300, 5, { layer: "2" })] }],
      [{ id: "1", name: "FICTIF_EF" }, { id: "2", name: "FICTIF_EF_NIVEAU 2" }]));
    expect(row(layers, 300)).toEqual([{ network: "EF", x: 100, length: 63 }, { network: "EF", x: 167.5, length: 63 }]);
  });

  it("ends a dashed pipe at its own last dash when the dashes of a background stroke go on from it at the same pitch", () => {
    const reading = read(page([...LEGEND, { strokes: [...dashes(BLUE, 100, 300, 5), ...dashes(GREY, 167.5, 300, 5)] }]));
    expect(row(reading, 300)).toEqual([{ network: "EF", x: 100, length: 63 }]);
  });

  it("leaves as drawn the dashed edges of an insulation and a dashed centre line between two edges; two dashed lines side by side, and dashes along half their length only, are pipes", () => {
    const reading = read(page([{ strokes: [
      // The dashed edges of an insulation, 4 pt on both sides of its pipe.
      line(BLUE, 100, 300, 400, 300, { layer: "2" }), ...dashes(BLUE, 100, 296, 20, { layer: "2" }), ...dashes(BLUE, 100, 304, 20, { layer: "2" }),
      // The parent's dashed centre line between a member's two edges, 6 pt apart.
      line(BLUE, 100, 397, 400, 397, { layer: "2" }), line(BLUE, 100, 403, 400, 403, { layer: "2" }), ...dashes(BLUE, 100, 400, 20, { layer: "1" }),
      // A supply and its return, 4 pt apart, in a pen that repeats its blank (pipe-own-blank.ts).
      ...dashes(BLUE, 100, 500, 20, { layer: "2" }), ...dashes(BLUE, 100, 504, 20, { layer: "2" }),
      // Dashed edges on both sides of a pipe 60 pt long: they pass it, and are two pipes.
      line(BLUE, 100, 700, 160, 700, { layer: "2" }), ...dashes(BLUE, 100, 696, 20, { layer: "2" }), ...dashes(BLUE, 100, 704, 20, { layer: "2" }),
    ] }], [{ id: "1", name: "FICTIF_HW" }, { id: "2", name: "FICTIF_HW-S" }]));
    const lengths = (y: number) => row(reading, y).map((run) => run.length);
    const dashed = Array.from({ length: 20 }, () => 9);
    expect([...lengths(296), ...lengths(304)]).toEqual([...dashed, ...dashed]);
    expect(lengths(400)).toEqual(dashed);
    expect([...lengths(500), ...lengths(504)]).toEqual([265.5, 265.5]);
    expect([...lengths(696), ...lengths(704)]).toEqual([265.5, 265.5]);
  });

  it("leaves as drawn dashes by the edge of a run of their network, where a band takes a stroke: one of its edges", () => {
    // A band whose other edge and tint make one run, 2 pt wide, and the dashes of its last edge 2.3 pt beyond that run,
    // as they reach the rule when the banding of the page leaves them out.
    const stroke = (x0: number, y: number, x1: number) => ({ segment: { x0, y0: y, x1, y1: y }, network: "EF" as const, candidates: [], style: 0 });
    const band = bundle([stroke(100, 597, 400), stroke(100, 599, 400)]);
    const edge = bundle(Array.from({ length: 20 }, (_, index) => stroke(100 + 13.5 * index, 601.3, 109 + 13.5 * index)));
    const runs = joinDashSeries([...band, ...edge], A3.width, { band: BAND_MAX_PT, edge: BAND_GAP_PT, gap: RUN_GAP_PT });
    expect(runs.map((run) => Math.round((run.b - run.a) * 100) / 100)).toEqual([300, ...Array.from({ length: 20 }, () => 9)]);
  });

  it("lays the run of a gentle curve of dashes on its dashes, never on a straight line drifting away from them", () => {
    // 40 chords 9 pt long, 4.5 pt apart, on a circle of radius 1000 pt: each is aligned with the next, not with the tenth.
    const centre = { x: 600, y: 1300 }, radius = 1000;
    const at = (arc: number) => ({ x: centre.x + radius * Math.sin(arc / radius - 0.27), y: centre.y - radius * Math.cos(arc / radius - 0.27) });
    const stroke = (from: number) => ({ segment: { x0: at(from).x, y0: at(from).y, x1: at(from + 9).x, y1: at(from + 9).y }, network: "EF" as const,
      candidates: [], style: 0 });
    const runs = joinDashSeries(bundle(Array.from({ length: 40 }, (_, index) => stroke(13.5 * index))), A3.width,
      { band: BAND_MAX_PT, edge: BAND_GAP_PT, gap: RUN_GAP_PT });
    const off = (x: number, y: number) => Math.abs(Math.hypot(x - centre.x, y - centre.y) - radius);
    const worst = Math.max(...runs.map(runSegment).map(({ x0, y0, x1, y1 }) => Math.max(off(x0, y0), off(x1, y1), off((x0 + x1) / 2, (y0 + y1) / 2))));
    expect(worst).toBeLessThan(1);
    expect(runs.reduce((sum, run) => sum + run.b - run.a, 0)).toBeLessThanOrEqual(535.5);
  });

  it("measures a dashed return beside a solid supply of the same colour, each with its own label, as a pipe of its own", () => {
    // ECS and CS share red in the legend: both runs could be either, and only their labels tell them apart.
    const reading = read(page([legendRow("ECS", 0, [RED]), legendRow("CS", 1, [RED]), {
      strokes: [line(RED, 100, 300, 400, 300), ...dashes(RED, 100, 305, 20)],
      texts: [text("ECS cuivre DN 22", 150, 294), text("CS cuivre DN 16", 150, 318)],
    }]));
    expect(totals(reading).map(({ network, dn, length_m }) => ({ network, dn, length_m }))).toEqual([
      { network: "ECS", dn: 22, length_m: expect.closeTo(pointsToMetres(300, 50), 3) },
      { network: "CS", dn: 16, length_m: expect.closeTo(pointsToMetres(265.5, 50), 3) },
    ]);
  });

  it("measures a dashed return beside its supply as a pipe when a third line of the colour lies beyond the supply but never beside the return", () => {
    // The third segment, 5 pt beyond the supply, starts at x 380, past the return's last dash (365.5); or it starts
    // there at x 100 and leaves the supply at 25°.
    for (const third of [line(RED, 380, 295, 410, 295), line(RED, 100, 295, 300, 200)]) {
      const reading = read(page([legendRow("ECS", 0, [RED]), legendRow("CS", 1, [RED]), {
        strokes: [line(RED, 100, 300, 400, 300), ...dashes(RED, 100, 305, 20), third],
        texts: [text("ECS cuivre DN 22", 150, 294), text("CS cuivre DN 16", 150, 318)],
      }]));
      expect(row(reading, 305)).toEqual([{ network: "CS", x: 100, length: 265.5 }]);
      expect(totals(reading).filter(({ network }) => network === "CS").map(({ dn, length_m }) => ({ dn, length_m })))
        .toEqual([{ dn: 16, length_m: expect.closeTo(pointsToMetres(265.5, 50), 3) }]);
    }
  });

  it("cuts a dashed pipe whose labels change size at the end of the dash nearest their middle", () => {
    // 20 dashes from 100 to 365.5; the labels' middle (229.75) falls in the dash 221.5 to 230.5.
    const reading = read(page([...LEGEND, { strokes: dashes(BLUE, 100, 300, 20),
      texts: [text("EF cuivre DN 22", 110, 294), text("EF cuivre DN 28", 300, 294)] }]));
    expect(totals(reading).map(({ dn, length_m }) => ({ dn, length_m })).sort((left, right) => (left.dn ?? 0) - (right.dn ?? 0))).toEqual([
      { dn: 22, length_m: expect.closeTo(pointsToMetres(130.5, 50), 3) }, { dn: 28, length_m: expect.closeTo(pointsToMetres(135, 50), 3) },
    ]);
  });
});

describe("legend colours and keywords (legend.ts, classify.ts, colors.ts)", () => {
  it("gives a code alone (« EF », « EU/EV », « EG VC ») the colours of the samples on its row, never a pipe label's", () => {
    const model = buildPageModel(page([
      legendRow("EF", 0, [BLUE]), legendRow("EU/EV", 1, [ORANGE]), legendRow("EG VC", 2, ["#00ffff"]),
      // A pipe label with a stroke on its row is no legend entry.
      { texts: [text("EF - PER DN 16", 40, 200, 8)], strokes: [line(MAGENTA, 120, 196, 160, 196)] },
    ]));
    const legend = readLegend(model);
    expect(legend.colors).toEqual([
      { color: BLUE, network: "EF", candidates: ["EF"] },
      { color: "#00ffff", network: "CHW", candidates: ["CHW"] },
      { color: ORANGE, network: "EUV", candidates: ["EUV"] },
    ]);
    expect(legend.entries.map((entry) => entry.text)).toEqual(["EF", "EU/EV", "EG VC"]);
  });

  it("gives a colour drawn for EU and EU/EV the network EUV", () => {
    const legend = readLegend(buildPageModel(page([legendRow("EU", 0, ["#00ff00"]), legendRow("EU/EV", 1, ["#00ff00"])])));
    expect(legend.colors).toEqual([{ color: "#00ff00", network: "EUV", candidates: ["EU", "EUV"] }]);
  });

  it("keeps a colour drawn for ECS and CS unclassified with candidates [CS, ECS]", () => {
    const model = buildPageModel(page([legendRow("ECS", 0, [RED]), legendRow("CS", 1, [RED]), { strokes: [line(RED, 100, 300, 400, 300)] }]));
    const legend = readLegend(model);
    expect(legend.colors).toEqual([{ color: RED, network: null, candidates: ["CS", "ECS"] }]);
    const classes = classifyByKeywords(model, legend);
    const pipe = model.groups.findIndex((group) => group.key.color === RED);
    expect(classes[pipe]).toEqual({ class: null, source: null, confidence: null, candidates: ["CS", "ECS"] });
  });

  it("gives a tint and a shade alongside named ink its network, leaving an independent tint unclassified", () => {
    const model = buildPageModel(page([...LEGEND, {
      strokes: [line(BLUE, 100, 300, 400, 300), line("#4d4dff", 100, 300, 400, 300), line("#000099", 100, 301, 400, 301),
        line("#8080ff", 100, 320, 400, 320), line(MAGENTA, 100, 301, 400, 301)],
    }]));
    const classes = classifyByKeywords(model, readLegend(model));
    const of = (color: string) => classes[model.groups.findIndex((group) => group.key.color === color)];
    expect(of("#4d4dff")).toMatchObject({ class: "EF", source: "legend" });
    expect(of("#000099")).toMatchObject({ class: "EF", source: "legend" });
    expect(of("#8080ff")).toMatchObject({ class: null, candidates: [] });
    expect(of(MAGENTA)).toMatchObject({ class: null, candidates: [] });
  });

  it("never makes a grey or near-white sample or stroke a network", () => {
    expect([isGrey(GREY), isNearWhite(GREY), isNearWhite(NEAR_WHITE), isNearWhite("#f0f0ff"), isGrey(BLUE), isNearWhite(BLUE_TINT)])
      .toEqual([true, false, true, true, false, false]);
    const samples = readLegend(buildPageModel(page([legendRow("EF", 0, [GREY]), legendRow("EU", 1, [NEAR_WHITE])])));
    expect(samples.entries).toEqual([]);
    expect(samples.colors).toEqual([]);
    const model = buildPageModel(page([...LEGEND, { strokes: [line(GREY, 100, 300, 400, 300), line(NEAR_WHITE, 100, 320, 400, 320), line("#f0f0ff", 100, 340, 400, 340)] }]));
    const legend = readLegend(model);
    const classes = classifyByKeywords(model, legend);
    for (const color of [GREY, NEAR_WHITE, "#f0f0ff"]) {
      expect(classes[model.groups.findIndex((group) => group.key.color === color)].class).toBeNull();
    }
  });

  it("reads networks and other classes from layer names, never from a near-white or grey layer", () => {
    const layers = [
      { id: "1", name: "FICTIF_EF", color: BLUE },
      { id: "2", name: "XX_CHW L00-S", color: BLUE },
      { id: "3", name: "EU/EV", color: BLUE },
      { id: "4", name: "EVIER", color: BLUE },
      { id: "5", name: "FICTIF_EF_TEXTE", color: BLUE },
      { id: "6", name: "FICTIF_EU", color: NEAR_WHITE },
      { id: "7", name: "FICTIF_ECS", color: GREY },
    ];
    const reading = read(page(
      [{ strokes: layers.map((layer, index) => line(layer.color, 100, 100 + 40 * index, 100 + FIVE_M, 100 + 40 * index, { layer: layer.id })) }],
      layers,
    ));
    expect(reading.mode).toBe("layers");
    expect(Object.fromEntries(reading.groups.map((group) => [group.layerName, group.class]))).toEqual({
      FICTIF_EF: "EF", "XX_CHW L00-S": "CHW-S", "EU/EV": "EUV", EVIER: null, FICTIF_EF_TEXTE: "texte", FICTIF_EU: null, FICTIF_ECS: null,
    });
    // Only the three network layers are measured, 5 m each.
    expect(totals(reading).map((total) => total.network).sort()).toEqual(["CHW-S", "EF", "EUV"]);
    for (const total of totals(reading)) expect(total.length_m).toBeCloseTo(5, 2);
  });

  it("measures no mid-grey stroke of a layer drawn in colour, but a black one, and a grey one beside a few symbols", () => {
    const layers = [{ id: "1", name: "FICTIF_EU" }], other = "#939598";
    const drawn = (lines: readonly [string, number, number][]) => metres(read(page([{ strokes: lines.map(([color, y, length]) => line(color, 100, y, 100 + length, y, { layer: "1" })) }], layers)), "EU");
    expect(drawn([[ORANGE, 300, FIVE_M], [other, 400, FIVE_M]])).toBeCloseTo(5, 2);
    expect(drawn([[ORANGE, 300, FIVE_M], [BLACK, 400, FIVE_M]])).toBeCloseTo(10, 2);
    // One metre in colour beside ten of grey: symbols, or a change to the plan.
    for (const symbols of [10, FIVE_M / 5]) expect(drawn([[ORANGE, 300, symbols], [other, 400, 2 * FIVE_M]])).toBeCloseTo(10 + pointsToMetres(symbols, 50), 2);
  });

  it("lets a document correspondence replace a keyword class, never make a near-white group a network", () => {
    const extraction = page([...LEGEND, {
      strokes: [line(BLUE, 100, 300, 400, 300), line(MAGENTA, 100, 320, 400, 320), line(GREY, 100, 340, 400, 340), line(NEAR_WHITE, 100, 360, 400, 360)],
    }]);
    const model = buildPageModel(extraction);
    const id = (color: string) => model.groups.find((group) => group.key.color === color)?.id ?? "";
    const correspondences = new Map<string, VectorClass>([[id(BLUE), "ECS"], [id(MAGENTA), "EU"], [id(GREY), "EF"], [id(NEAR_WHITE), "EF"]]);
    const classes = applyCorrespondences(model, classifyByKeywords(model, readLegend(model)), correspondences, "document");
    const of = (color: string) => classes[model.groups.findIndex((group) => group.key.color === color)];
    expect(of(BLUE)).toMatchObject({ class: "ECS", source: "document" });
    expect(of(MAGENTA)).toMatchObject({ class: "EU", source: "document" });
    expect(of(GREY)).toMatchObject({ class: "EF", source: "document" }); // grey is left to the document or the user
    expect(of(NEAR_WHITE)).toMatchObject({ class: null, source: null });
    // The near-white stroke is not measured: EF is the grey stroke only (300 pt).
    expect(metres(read(extraction, correspondences), "EF")).toBeCloseTo(pointsToMetres(300, 50), 2);
  });
});

describe("pipe labels (labels.ts) and their runs (measure.ts)", () => {
  it("merges two text items of one baseline split at a font change, read as EU, PVC, DN 40", () => {
    const head = text("EU - PVC", 100, 200);
    const texts = [head, text("Me DN 40", 100 + head.width + 1.5, 200)];
    expect(mergeTextLines(texts).map((entry) => entry.str)).toEqual(["EU - PVC Me DN 40"]);
    const blocks = readLabelBlocks(texts);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].label).toMatchObject({ network: "EU", material: "pvc", dn: 40 });
  });

  it("keeps two labels on adjacent lines naming their own network apart, and merges a continuation line", () => {
    const parallel = readLabelBlocks([text("EF - PER DN 16", 100, 200), text("ECS - PER DN 16", 100, 208)]);
    expect(parallel.map((block) => [block.label.network, block.label.dn])).toEqual([["EF", 16], ["ECS", 16]]);
    const continued = readLabelBlocks([text("EU", 100, 300), text("PVC DN 40", 100, 308)]);
    expect(continued.map((block) => block.label)).toMatchObject([{ network: "EU", material: "pvc", dn: 40 }]);
  });

  it("attaches a label to the pipe of its network at the end of its leader, not to a nearer pipe of another network", () => {
    // EF at y = 300 and EU at y = 305; the arrow ends at y = 303 (2 pt from EU, 3 pt from EF);
    // the label sits 10 pt above EU, parallel to it.
    const reading = read(page([...LEGEND,
      { strokes: [line(BLUE, 100, 300, 100 + FIVE_M, 300), line(ORANGE, 100, 305, 100 + FIVE_M, 305)] },
      leaderLabel("EF - PER DN 16", 200, 318, { x: 198, y: 303 }),
    ]));
    expect(totals(reading)).toEqual(expect.arrayContaining([
      { network: "EF", material: "per", dn: 16, runs: 1, length_m: expect.closeTo(5, 2) },
      { network: "EU", material: null, dn: null, runs: 1, length_m: expect.closeTo(5, 2) },
    ]));
    expect(reading.networks?.labels).toMatchObject({ attached: 1 });
  });

  it.each([
    ["orthogonal", line(BLUE, 300, 240, 300, 440)],
    ["oblique", line(BLUE, 240, 240, 440, 440)],
    ["mirrored and printed first", line(BLUE, 440, 160, 240, 360)],
  ] as const)("holds a single diameter leader for review at the %s crossing", async (kind, crossing) => {
    const straight = line(BLUE, 100, 300, 460, 300);
    const strokes = kind === "mirrored and printed first" ? [crossing, straight] : [straight, crossing];
    const reading = read(await extractVectorPage(await printedCrossingPdf(strokes, { x: 300, y: 300 }), 1));
    const records = vectorItemRecords(reading, { zone: "Z1", level: "R+4", source: "file_name" });

    expect(records).toHaveLength(1);
    const [{ geometry, item, doubts }] = records;
    expect(geometry).toMatchObject({ kind: "network", network: "EF", dn: null, zone: "Z1", segments_m: [expect.any(Array), expect.any(Array)] });
    expect(item.quantity).toBeCloseTo(pointsToMetres(360 + Math.hypot(
      crossing.points[2] - crossing.points[0], crossing.points[3] - crossing.points[1]), 50), 2);
    expect(lineConfidence({ ...item, metadata: { confidence: confidenceMetadata(doubts) } })).toMatchObject({
      level: "medium", reasons: expect.arrayContaining(["Une flèche de diamètre aboutit au croisement de deux conduites. Vérifiez le tronçon qu’elle désigne."]),
    });
  });

  it.each([
    { tipName: "exactly at", away: 0, straightDn: null, review: true },
    { tipName: "close to", away: 0.05, straightDn: 22, review: undefined },
  ])("holds the diameter only when a decimal PDF tip lies $tipName the crossing", async ({ away, straightDn, review }) => {
    const y = 300.12345;
    const [x0, y0, x1, y1] = [240.0143, 240.1067, 440.2409, 440.3945];
    const x = x0 + (x1 - x0) * (y - y0) / (y1 - y0);
    const pdf = await printedCrossingPdf([line(BLUE, 100, y, 460, y), line(BLUE, x0, y0, x1, y1)], { x: x + away, y });
    const reading = read(await extractVectorPage(pdf, 1));
    const runs = reading.networks?.runs.toSorted((a, b) => a.length_pt - b.length_pt);
    expect(runs?.map(run => [run.dn, run.reviewDiameterCrossing])).toEqual([[null, review], [straightDn, review]]);
  });

  it("uses a single diameter leader at the junction of a true tee", () => {
    const reading = read(page([...LEGEND, { strokes: [
      line(BLUE, 100, 300, 460, 300), line(BLUE, 300, 300, 300, 440),
    ] }, leaderLabel("EF - cuivre DN 22", 435, 220, { x: 300, y: 300 })]));
    expect(totals(reading)).toEqual([
      { network: "EF", material: "cuivre", dn: 22, runs: 2, length_m: expect.closeTo(pointsToMetres(500, 50), 2) },
    ]);
  });

  it("keeps a separately proven diameter on one axis of a crossing", () => {
    const reading = read(page([...LEGEND, { strokes: [
      line(BLUE, 100, 300, 460, 300), line(BLUE, 300, 240, 300, 440),
    ] }, leaderLabel("EF - cuivre DN 22", 435, 220, { x: 300, y: 300 }),
    leaderLabel("EF - cuivre DN 35", 110, 220, { x: 170, y: 300 })]));
    const runs = reading.networks?.runs.toSorted((a, b) => a.length_pt - b.length_pt);
    expect(runs?.map(({ dn, length_pt, reviewDiameterCrossing }) => [dn, length_pt, reviewDiameterCrossing]))
      .toEqual([[null, expect.closeTo(200), true], [35, expect.closeTo(360), undefined]]);
  });

  it("holds the ambiguous axis when a connected neighbour offers a diameter", () => {
    const reading = read(page([...LEGEND, { strokes: [
      line(BLUE, 100, 300, 460, 300), line(BLUE, 300, 240, 300, 440), line(BLUE, 100, 300, 100, 480),
    ] }, leaderLabel("EF - cuivre DN 22", 435, 220, { x: 300, y: 300 }),
    leaderLabel("EF - cuivre DN 35", 110, 520, { x: 100, y: 440 })]));
    const runs = reading.networks?.runs.toSorted((a, b) => a.length_pt - b.length_pt);
    expect(runs?.map(run => [run.dn, run.reviewDiameterCrossing])).toEqual([[35, undefined], [null, true], [null, true]]);
  });

  it("still reads a network-only label at a crossing on a shared legend colour", () => {
    const reading = read(page([legendRow("ECS", 0, [RED]), legendRow("CS", 1, [RED]), { strokes: [
      line(RED, 100, 300, 460, 300), line(RED, 300, 240, 300, 440),
    ] }, leaderLabel("ECS", 435, 220, { x: 300, y: 300 })]));
    expect(totals(reading)).toEqual([
      { network: "ECS", material: null, dn: null, runs: 1, length_m: expect.any(Number) },
    ]);
  });

  it("gives a label without network to the pipe its leader ends on, and names no network by it", () => {
    const reading = read(page([...LEGEND,
      { strokes: [line(BLUE, 100, 300, 100 + FIVE_M, 300), line(MAGENTA, 100, 500, 100 + FIVE_M, 500)] },
      leaderLabel("PVC DN 40", 200, 262, { x: 198, y: 301 }), leaderLabel("PVC DN 40", 200, 462, { x: 198, y: 501 }),
    ]));
    expect(totals(reading)).toEqual([{ network: "EF", material: "pvc", dn: 40, runs: 1, length_m: expect.closeTo(5, 2) }]);
    expect((reading.networks?.runs ?? []).map((run) => [run.network, run.dn, run.label, run.attached])).toEqual([["EF", 40, "PVC DN 40", "label"]]);
    expect(reading.networks?.labels.attached).toBe(1);
  });

  it("propagates a DN to a joined run of the same network, never across networks", () => {
    // EF: A (200 pt, labelled) and B (150 pt) at a corner; EU: C (148 pt) ends 2 pt from A.
    const reading = read(page([...LEGEND,
      { strokes: [line(BLUE, 100, 300, 300, 300), line(BLUE, 300, 300, 300, 450), line(ORANGE, 150, 302, 150, 450)] },
      leaderLabel("EF - PER DN 16", 220, 262, { x: 218, y: 301 }),
    ]));
    expect(totals(reading)).toEqual(expect.arrayContaining([
      { network: "EF", material: "per", dn: 16, runs: 2, length_m: expect.closeTo(pointsToMetres(350, 50), 2) },
      { network: "EU", material: null, dn: null, runs: 1, length_m: expect.closeTo(pointsToMetres(148, 50), 2) },
    ]));
    expect(totals(reading)).toHaveLength(2);
    expect((reading.networks?.runs ?? []).map((run) => [run.network, run.attached]).sort()).toEqual([["EF", "label"], ["EF", "propagated"], ["EU", null]]);
  });

  it("gives a shared legend colour (ECS/CS) the network of the label attached to its component", () => {
    const shared = [legendRow("ECS", 0, [RED]), legendRow("CS", 1, [RED]), { strokes: [line(RED, 100, 300, 300, 300), line(RED, 300, 300, 300, 450)] }];
    const labelled = read(page([...shared, leaderLabel("ECS - cuivre DN 20", 220, 262, { x: 218, y: 301 })]));
    expect(totals(labelled)).toEqual([{ network: "ECS", material: "cuivre", dn: 20, runs: 2, length_m: expect.closeTo(pointsToMetres(350, 50), 2) }]);
    // Without label, or with labels that disagree, the runs stay « à revoir ».
    const unlabelled = read(page(shared));
    expect(totals(unlabelled)).toEqual([]);
    expect((unlabelled.networks?.runs ?? []).map((run) => [run.network, run.candidates])).toEqual([[null, ["CS", "ECS"]], [null, ["CS", "ECS"]]]);
    const disagreeing = read(page([...shared, leaderLabel("ECS - cuivre DN 20", 220, 262, { x: 218, y: 301 }),
      leaderLabel("CS - cuivre DN 20", 320, 380, { x: 302, y: 380 })]));
    expect(totals(disagreeing)).toEqual([]);
  });

  it("classifies an unlegended colour by the votes of 2 labels whose leaders end on it, never by one vote or a grey group", () => {
    const pipe = (color: string): Part => ({ strokes: [line(color, 100, 300, 100 + FIVE_M, 300)] });
    const first = leaderLabel("CHW-S - acier DN 50", 120, 262, { x: 118, y: 301 });
    const second = leaderLabel("CHW-S - acier DN 50", 240, 262, { x: 238, y: 301 });
    const voted = read(page([...LEGEND, pipe(MAGENTA), first, second]));
    expect(classOf(voted, MAGENTA)).toEqual({ class: "CHW-S", source: "label", candidates: [] });
    expect(totals(voted)).toEqual([{ network: "CHW-S", material: "acier", dn: 50, runs: 1, length_m: expect.closeTo(5, 2) }]);

    const single = read(page([...LEGEND, pipe(MAGENTA), first]));
    expect(classOf(single, MAGENTA)).toEqual({ class: null, source: null, candidates: [] });
    expect(totals(single)).toEqual([]);

    // Two votes for CHW-S and one for EF: 67 % agreement, under the 80 % required.
    const split = read(page([...LEGEND, pipe(MAGENTA), first, second, leaderLabel("EF - PER DN 16", 360, 262, { x: 358, y: 301 })]));
    expect(classOf(split, MAGENTA)?.class).toBeNull();

    const grey = read(page([...LEGEND, pipe(GREY), first, second]));
    expect(classOf(grey, GREY)?.class).toBeNull();
    expect(totals(grey)).toEqual([]);
  });
});

describe("a member's answer on a colour the legend gives to several networks", () => {
  const RED_ID = `c:${RED}|w:0.5|d:`;
  /** 500 pt labelled ECS, 300 pt labelled CS, 200 pt without a label. */
  const sheet = (more: readonly Part[] = []) => page([legendRow("ECS", 0, [RED]), legendRow("CS", 1, [RED]),
    { strokes: [line(RED, 100, 300, 600, 300), line(RED, 100, 420, 400, 420), line(RED, 100, 560, 300, 560)] },
    leaderLabel("ECS - PER DN 16", 150, 262, { x: 148, y: 300 }), leaderLabel("CS - PVC DN 40", 150, 382, { x: 148, y: 420 }), ...more]);
  const answered = (answer?: VectorClass, extraction = sheet(), source: "user" | "document" = "user") => readVectorPage(extraction, { calibration: CALIBRATION, clock: () => 0,
    ...(answer && { correspondences: new Map([[RED_ID, answer]]), correspondenceSource: source }) });
  const lengths = (reading: VectorPageReading) => Object.fromEntries(["ECS", "CS", null].map((network) => [String(network),
    Math.round((reading.networks?.runs ?? []).filter((run) => run.network === network).reduce((sum, run) => sum + run.length_pt, 0))]));

  it("gives it to the strokes no label names, and leaves the others to their labels", () => {
    expect(lengths(answered())).toEqual({ ECS: 500, CS: 300, null: 200 });
    const reading = answered("ECS");
    expect(lengths(reading)).toEqual({ ECS: 700, CS: 300, null: 0 });
    expect(classOf(reading, RED)).toEqual({ class: null, source: "user", candidates: ["CS", "ECS"] });
    // The size printed on another pipe never travels with the answer.
    expect(totals(reading).filter(({ network }) => network === "ECS").map(({ dn, length_m }) => [dn, length_m])).toEqual([[16, expect.closeTo(pointsToMetres(500, 50), 2)], [null, expect.closeTo(pointsToMetres(200, 50), 2)]]);
    expect(lengths(answered("ECS", sheet(), "document"))).toEqual({ ECS: 1000, CS: 0, null: 0 });
  });

  it("says once more that the member named them, and names the pen on their total", () => {
    const reading = answered("ECS"), total = reading.networks!.totals.find(({ network, dn }) => network === "ECS" && dn === null)!;
    expect(vectorTotalDoubts(reading, total)).toContain("CLASS_FROM_MEMBER");
    expect(vectorTotalDoubts(reading, reading.networks!.totals.find(({ network }) => network === "CS")!)).not.toContain("CLASS_FROM_MEMBER");
    // A network the legend does not give this colour: the total still leads to its pen.
    const [cold] = vectorItemRecords(answered("EF"), { level: null, zone: null, source: null }).filter(({ geometry }) => geometry.kind === "network" && geometry.network === "EF");
    expect(cold.geometry.groups).toEqual([RED_ID]);
  });

  it("takes out what is no pipe, and keeps what a label names", () => {
    const reading = answered("autre");
    expect(lengths(reading)).toEqual({ ECS: 500, CS: 300, null: 0 });
    expect(reading.networks?.runs).toHaveLength(2);
  });

  it("leaves « à revoir » the strokes two labels give to two networks", () => {
    const both = [leaderLabel("ECS - PER DN 16", 150, 522, { x: 148, y: 560 }), leaderLabel("CS - PVC DN 40", 230, 522, { x: 228, y: 560 })];
    for (const answer of ["ECS", "autre"] as const) expect(lengths(answered(answer, sheet(both)))).toMatchObject({ null: 200 });
  });
});

describe("« Ce n'est pas du tuyau »", () => {
  const LAYERS = [{ id: "1", name: "FICTIF_MURS" }, { id: "2", name: "FICTIF_EF" }, { id: "3", name: "FICTIF_XYZ" }];
  const drawn = page([{ strokes: [line(GREY, 100, 100, 700, 100, { layer: "1" }), line(BLUE, 100, 200, 700, 200, { layer: "2" }), line(MAGENTA, 100, 300, 700, 300, { layer: "3" })] }], LAYERS);
  const said = (source: "user" | "document") => readVectorPage(drawn, { calibration: CALIBRATION, clock: () => 0, correspondenceSource: source,
    correspondences: new Map(LAYERS.map(({ id }) => [`oc:${id}`, "autre" as const])) });

  it("takes a network out and closes the question, but never undoes a wall", () => {
    expect(said("user").groups.map((group) => [group.class, group.source])).toEqual([["mur", "keyword"], ["autre", "user"], ["autre", "user"]]);
    expect(said("user").networks?.runs).toEqual([]);
    expect(said("user").counts.to_review).toBe(0);
    expect(said("document").groups.map((group) => group.class)).toEqual(["autre", "autre", "autre"]);
  });
});

describe("detection badge (classify.ts detectionShare)", () => {
  it("divides the classified length by the stroke length without near-white strokes", () => {
    const layers = [
      { id: "1", name: "FICTIF_EF", color: BLUE, length: 100 }, // EF: classified
      { id: "2", name: "FICTIF_MUR", color: GREY, length: 50 }, // mur, in grey: classified
      { id: "3", name: "FICTIF_XYZ", color: MAGENTA, length: 150 }, // no class
      { id: "4", name: "FICTIF_FOND", color: NEAR_WHITE, length: 300 }, // near-white: out of both
    ];
    const reading = read(page(
      [{ strokes: layers.map((layer, index) => line(layer.color, 100, 100 + 40 * index, 100 + layer.length, 100 + 40 * index, { layer: layer.id })) }],
      layers,
    ));
    expect(reading.detection).toBeCloseTo(150 / 300, 4);
  });
});

describe("review of 3/11/2026", () => {
  it("does not measure a schematic inside a black detail frame", () => {
    const frame: Stroke = { color: BLACK, points: [700, 400, 1100, 400, 1100, 700, 700, 700, 700, 400], closed: true };
    const reading = read(page([...LEGEND,
      { strokes: [line(BLUE, 100, 300, 100 + FIVE_M, 300)] },
      { strokes: [frame, line(BLUE, 750, 550, 750 + FIVE_M, 550)] },
    ]));
    expect(reading.networks?.excluded.diagram_frames).toHaveLength(1);
    expect(metres(reading, "EF")).toBeCloseTo(5, 2);
  });

  it("never measures a near-white stroke of a network layer, nor counts it in the badge", () => {
    const layers = [{ id: "1R", name: "FICTIF_EF" }];
    const reading = read(page([
      { strokes: [line(BLUE, 100, 100, 100 + FIVE_M, 100, { layer: "1R" }), line(NEAR_WHITE, 100, 400, 100 + FIVE_M, 400, { layer: "1R" })] },
      { strokes: [line(GREY, 100, 600, 100 + FIVE_M, 600)] },
    ], layers));
    expect(reading.groups.find((group) => group.layer === "1R")?.class).toBe("EF");
    expect(metres(reading, "EF")).toBeCloseTo(5, 2);
    // Classified 5 m of the 10 m of non near-white strokes (the grey line is not classified).
    expect(reading.detection).toBeCloseTo(0.5, 3);
  });

  it("does not read a layer hidden in the document's default configuration", () => {
    const extraction = page([
      { strokes: [line(BLUE, 100, 100, 100 + FIVE_M, 100, { layer: "1R" }), line(BLUE, 100, 300, 100 + FIVE_M, 300, { layer: "2R" })] },
    ], [{ id: "1R", name: "FICTIF_EF" }, { id: "2R", name: "FICTIF_EF_VARIANTE" }]);
    extraction.layers = extraction.layers.map((layer) => (layer.id === "2R" ? { ...layer, visible: false } : layer));
    const reading = read(extraction);
    expect(reading.groups.find((group) => group.layer === "2R")?.class).toBeNull();
    expect(metres(reading, "EF")).toBeCloseTo(5, 2);
  });

  it("gives no length on a page whose scale is not verified, whatever its cartouche says", () => {
    const extraction = page([...LEGEND,
      { strokes: [line(BLUE, 100, 300, 100 + FIVE_M, 300)], texts: [text("Echelle", 900, 780), text("1/50", 940, 780)] },
    ]);
    const reading = readVectorPage(extraction, { clock: () => 0 });
    expect(reading.scale).toMatchObject({ status: "unverified", denominator: null });
    expect(reading.networks?.totals.map((total) => [total.network, total.length_m])).toEqual([["EF", null]]);
  });

  it("keeps a band whole when an unrelated parallel stroke of its network lies between its offsets elsewhere", () => {
    // Band outlines at y 299 and 301 from x 100. Far to the right (x 900+), a 3 m band of three EF lines at y 293,
    // 295.4 and 297.8. Clustered page-wide by offset from y 293, the 7 pt cap cut the first band between 299 and 301.
    const reading = read(page([...LEGEND, { strokes: [
      line(BLUE, 100, 299, 100 + FIVE_M, 299), line(BLUE, 100, 301, 100 + FIVE_M, 301),
      line(BLUE, 900, 293, 900 + THREE_M, 293), line(BLUE, 900, 295.4, 900 + THREE_M, 295.4), line(BLUE, 900, 297.8, 900 + THREE_M, 297.8),
    ] }]));
    expect(metres(reading, "EF")).toBeCloseTo(8, 2);
    expect(reading.networks?.runs.filter((run) => run.network === "EF").length).toBe(2);
  });

  it("never spreads the network of a shared colour through a joined run of another network", () => {
    const reading = read(page([legendRow("ECS", 0, [RED]), legendRow("CS", 1, [RED]), legendRow("EF", 2, [BLUE]), {
      strokes: [line(RED, 100, 300, 300, 300), line(BLUE, 300, 300, 300, 450), line(RED, 300, 450, 500, 450)],
    }, leaderLabel("ECS - PER DN 16", 150, 262, { x: 148, y: 301 })]));
    const runs = (reading.networks?.runs ?? []).filter((run) => run.candidates.length > 0).map((run) => [Math.round(run.segment.y0), run.network]);
    expect(runs).toEqual(expect.arrayContaining([[300, "ECS"], [450, null]]));
  });

  it("gives each column of a legend row its own sample", () => {
    const left = text("EF", 40, 60, 8), right = text("EU", 140, 60, 8);
    const cy = left.y - left.height / 2;
    const legend = readLegend(buildPageModel(page([{ texts: [left, right], strokes: [
      line(BLUE, 60, cy, 100, cy), line(ORANGE, 160, cy, 200, cy),
    ] }])));
    expect(legend.colors.map((entry) => [entry.color, entry.network])).toEqual([[BLUE, "EF"], [ORANGE, "EU"]]);
  });

  it("merges an upward label split by pdfjs and reads a level in a layer name as no direction", () => {
    // Reading bottom to top: the first piece is the lower one, the next one above it along the baseline.
    const up = -Math.PI / 2;
    const lines = mergeTextLines([
      { str: "EU - PVC", x: 300, y: 400, width: 26.4, height: 6, angle: up },
      { str: " DN 40", x: 300, y: 373.6, width: 19.8, height: 6, angle: up },
    ]);
    expect(lines.map((entry) => entry.str)).toEqual(["EU - PVC DN 40"]);
    expect(readLabelBlocks(lines.length ? [{ str: "EU - PVC", x: 300, y: 400, width: 26.4, height: 6, angle: up },
      { str: " DN 40", x: 300, y: 373.6, width: 19.8, height: 6, angle: up }] : []).map((block) => block.label))
      .toEqual([{ network: "EU", material: "pvc", materialLabel: "PVC", dn: 40, notation: "DN", insulated: false }]);
    expect(classOfLayerName("XX_CHW_R-1")).toBe("CHW");
    expect(classOfLayerName("XX_CHW L00-R")).toBe("CHW-R");
  });
});

describe("review of PR #145 (Codex, 3/11/2026)", () => {
  const dnOfRunAt = (reading: VectorPageReading, y: number) =>
    (reading.networks?.runs ?? []).find((run) => Math.abs(run.segment.y0 - y) < 0.5)?.dn ?? null;

  it("gives an inline label's DN to the nearest pipe of its network, whichever is indexed first", () => {
    // Two disconnected EF pipes 6 pt apart; a 6 pt label centred 2 pt from one and 8 pt from the other (both within 2.5 heights).
    const pipes = { strokes: [line(BLUE, 100, 100, 100 + FIVE_M, 100), line(BLUE, 100, 106, 100 + FIVE_M, 106)] };
    const nearUpper = read(page([...LEGEND, pipes, { texts: [text("EF - PER DN 16", 150, 101)] }]));
    expect([dnOfRunAt(nearUpper, 100), dnOfRunAt(nearUpper, 106)]).toEqual([16, null]);
    const nearLower = read(page([...LEGEND, pipes, { texts: [text("EF - PER DN 16", 150, 111)] }]));
    expect([dnOfRunAt(nearLower, 100), dnOfRunAt(nearLower, 106)]).toEqual([null, 16]);
  });

  it("cuts a run where two touching sections change DN, midway between the labels when no stroke ends between them", () => {
    // Two 100 pt EF sections touching at x 200, each labelled inline above itself (label centres at x 150 and 250).
    const labels = { texts: [text("EF - PVC DN 40", 127, 297), text("EF - PVC DN 20", 227, 297)] };
    const sections = read(page([...LEGEND, { strokes: [line(BLUE, 100, 300, 200, 300), line(BLUE, 200, 300, 300, 300)] }, labels]));
    expect(totals(sections).map(({ network, material, dn, length_m }) => ({ network, material, dn, length_m }))).toEqual(expect.arrayContaining([
      { network: "EF", material: "pvc", dn: 40, length_m: expect.closeTo(pointsToMetres(100, 50), 3) },
      { network: "EF", material: "pvc", dn: 20, length_m: expect.closeTo(pointsToMetres(100, 50), 3) },
    ]));
    expect(totals(sections)).toHaveLength(2);
    // The same 200 pt drawn as one stroke (TI-662 L3c): cut midway between the two labels, at x 200.
    const single = read(page([...LEGEND, { strokes: [line(BLUE, 100, 300, 300, 300)] }, labels]));
    expect(totals(single).map(({ dn, length_m }) => ({ dn, length_m }))).toEqual(expect.arrayContaining([
      { dn: 40, length_m: expect.closeTo(pointsToMetres(100.1, 50), 2) },
      { dn: 20, length_m: expect.closeTo(pointsToMetres(99.9, 50), 2) },
    ]));
    expect(totals(single)).toHaveLength(2);
  });

  it("never drops a short pipe of another network crossing a longer pipe as its cap", () => {
    const reading = read(page([...LEGEND, { strokes: [line(BLUE, 100, 300, 300, 300), line(ORANGE, 200, 294, 200, 306)] }]));
    expect(metres(reading, "EF")).toBeCloseTo(pointsToMetres(200, 50), 3);
    expect(metres(reading, "EU")).toBeCloseTo(pointsToMetres(12, 50), 3);
  });

  it("takes only a closed rectangle for a diagram frame, never an open U-shaped wall or a closed trapezoid", () => {
    const pipe = line(BLUE, 150, 200, 250, 200);
    const open: Stroke = { color: BLACK, points: [100, 100, 300, 100, 300, 300, 100, 300] };
    const trapezoid: Stroke = { color: BLACK, points: [100, 100, 300, 100, 300, 300, 200, 300, 100, 100], closed: true };
    for (const wall of [open, trapezoid]) {
      const reading = read(page([...LEGEND, { strokes: [wall, pipe] }]));
      expect(reading.networks?.excluded.diagram_frames).toEqual([]);
      expect(metres(reading, "EF")).toBeCloseTo(pointsToMetres(100, 50), 3);
    }
  });

  it("reads a legend code with its direction (« CHW-S », « EG-R »), never a pipe label (« EU - PVC »)", () => {
    const reading = read(page([legendRow("CHW-S", 0, [BLUE]), legendRow("EG-R", 1, [ORANGE]), legendRow("EU - PVC", 2, [MAGENTA]), { strokes: [
      line(BLUE, 100, 300, 100 + FIVE_M, 300), line(ORANGE, 100, 400, 100 + THREE_M, 400), line(MAGENTA, 100, 500, 100 + THREE_M, 500),
    ] }]));
    expect(classOf(reading, BLUE)).toMatchObject({ class: "CHW-S", source: "legend" });
    expect(classOf(reading, ORANGE)).toMatchObject({ class: "CHW-R", source: "legend" });
    expect(classOf(reading, MAGENTA)?.class).toBeNull();
    expect(metres(reading, "CHW-S")).toBeCloseTo(5, 2);
    expect(metres(reading, "CHW-R")).toBeCloseTo(3, 2);
  });
});

describe("review of PR #145, second Codex round", () => {
  it("never checks the scale with a cote of a hidden layer", () => {
    const tick = (x: number, y: number) => line(BLACK, x - 3, y + 3, x + 3, y - 3, { layer: "2R" });
    const extraction = page([
      { texts: [text("Echelle 1/50", 900, 780), text("Format A3", 900, 800)] },
      // A 200 pt dimension (3.53 m at 1/50) printed « 5.00 », on a layer OFF by default.
      { strokes: [line(BLACK, 100, 600, 300, 600, { layer: "2R" }), tick(100, 600), tick(300, 600)], texts: [text("5.00", 190, 598)] },
    ], [{ id: "2R", name: "FICTIF_COTES" }]);
    // Read from its cartouche, without the calibration of read().
    const scaleOf = () => readVectorPage(extraction, { clock: () => 0 }).scale;
    extraction.layers = extraction.layers.map((layer) => ({ ...layer, visible: false }));
    expect(scaleOf()).toMatchObject({ status: "format", denominator: 50 });
    extraction.layers = extraction.layers.map((layer) => ({ ...layer, visible: true }));
    expect(scaleOf()).toMatchObject({ status: "unverified", reason: "dimension_mismatch" });
  });

  it("leaves a shared colour run whose labels name two of its candidates « à revoir »", () => {
    const reading = read(page([legendRow("ECS", 0, [RED]), legendRow("CS", 1, [RED]), { strokes: [line(RED, 100, 300, 400, 300)] },
      { texts: [text("ECS - PVC DN 20", 127, 297), text("CS - PVC DN 20", 327, 297)] }]));
    const run = (reading.networks?.runs ?? []).find((entry) => Math.abs(entry.segment.y0 - 300) < 0.5);
    expect(run).toMatchObject({ network: null, candidates: ["CS", "ECS"] });
    expect(totals(reading).filter((total) => total.network === "ECS" || total.network === "CS")).toEqual([]);
  });
});

describe("third Codex round of PR #145 (3/11/2026)", () => {
  /**
   * One 400 x 300 pt page per rotation, drawn the same: « EF » (8 pt) with its 40 pt blue sample on its row, a
   * cartouche line, a 300 pt blue pipe, and « EF » written upward along a 35 pt blue pipe piece (an inline tag).
   */
  async function turnedLegendPdf(rotations: readonly number[]) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const rotation of rotations) {
      const sheet = doc.addPage([400, 300]);
      sheet.node.set(PDFName.of("Resources"), doc.context.obj({ Font: doc.context.obj({ F1: font.ref }) }));
      sheet.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream([
        "0 0 1 RG 0.5 w",
        "BT /F1 8 Tf 40 250 Td (EF) Tj ET", "60 254 m 100 254 l S",
        "BT /F1 8 Tf 200 40 Td (PLAN DE NIVEAU R+1 ECHELLE 1/50) Tj ET",
        "40 100 m 340 100 l S",
        "BT /F1 8 Tf 0 1 -1 0 300 150 Tm (EF) Tj ET", "296 165 m 296 200 l S",
      ].join("\n"))));
      sheet.setRotation(degrees(rotation));
    }
    return doc.save();
  }

  it("reads a legend as drawn under /Rotate 90, 180 and 270, never an inline tag across the sheet", async () => {
    const bytes = await turnedLegendPdf([0, 90, 180, 270]);
    const readings = [];
    for (const pageNumber of [1, 2, 3, 4]) {
      const model = buildPageModel(await extractVectorPage(bytes, pageNumber));
      const legend = readLegend(model);
      readings.push({
        entries: legend.entries.map((entry) => ({ text: entry.text, colors: entry.colors, sample: Math.round(entry.sampleLength_pt) })),
        blue: classifyByKeywords(model, legend)[model.groups.findIndex((group) => group.key.color === BLUE)].class,
        boxes: legend.boxes.map((box) => [box.x1 - box.x0, box.y1 - box.y0].map(Math.round)),
      });
    }
    // The same legend on every rotation, its box turned with the page (68 x 12 pt, or 12 x 68 pt a quarter turn away).
    const drawn = { entries: [{ text: "EF", colors: [BLUE], sample: 40 }], blue: "EF" };
    expect(readings).toEqual([
      { ...drawn, boxes: [[68, 12]] }, { ...drawn, boxes: [[12, 68]] }, { ...drawn, boxes: [[68, 12]] }, { ...drawn, boxes: [[12, 68]] },
    ]);
  });
});

describe("review of the third Codex round of PR #145", () => {
  it("keeps the horizontal legend of an upright page whose vertical labels outnumber it, never a vertical inline tag", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const sheet = doc.addPage([1190.55, 841.89]);
    sheet.node.set(PDFName.of("Resources"), doc.context.obj({ Font: doc.context.obj({ F1: font.ref }) }));
    const content = [
      "0.5 w", "BT /F1 8 Tf 40 780 Td (EF) Tj ET", "0 0 1 RG 60 783 m 100 783 l S",
      "BT /F1 8 Tf 40 760 Td (EU) Tj ET", "1 0.5 0 RG 60 763 m 100 763 l S",
      "BT /F1 8 Tf 900 40 Td (PLAN R+1 ECHELLE 1/50) Tj ET",
      // A vertical inline tag beside a 40 pt orange piece.
      "BT /F1 8 Tf 0 1 -1 0 996 440 Tm (EU) Tj ET", "1 0.5 0 RG 999 455 m 999 495 l S",
    ];
    // Twelve blue risers, each labelled vertically: 204 vertical characters against 25 horizontal ones.
    for (let index = 0; index < 12; index += 1) {
      const x = 200 + 50 * index;
      content.push(`0 0 1 RG ${x} 100 m ${x} 600 l S`, `BT /F1 8 Tf 0 1 -1 0 ${x - 4} 300 Tm (COLONNE EF PER 16) Tj ET`);
    }
    sheet.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream(content.join("\n"))));
    const model = buildPageModel(await extractVectorPage(await doc.save(), 1));
    const legend = readLegend(model);
    expect(legend.entries.map((entry) => [entry.text, entry.colors])).toEqual([["EF", [BLUE]], ["EU", ["#ff8000"]]]);
    expect(classifyByKeywords(model, legend)[model.groups.findIndex((group) => group.key.color === BLUE)].class).toBe("EF");
  });

  it("merges the two pieces of a label on a page turned by /Rotate 180, tilted across ±π", () => {
    // Read right to left: « EU - PVC » at angle π from x = 500, then « DN 40 » at −π + 0.005 after it.
    const head = { ...text("EU - PVC", 500, 300), angle: Math.PI };
    const tail = { ...text("DN 40", 500 - head.width - 1.5, 300), angle: -Math.PI + 0.005 };
    expect(mergeTextLines([head, tail]).map((entry) => entry.str)).toEqual(["EU - PVC DN 40"]);
  });
});

describe("fourth Codex round of PR #145", () => {
  const A0 = { width: 3370.39, height: 2383.94 };
  // An EF pipe on the diagonal of an A0 sheet: 2000 pt across and down (y = x − 100), 49.89 m at 1/50.
  const diagonal = line(BLUE, 300, 200, 2300, 2200);
  const diagonalLength = 2000 * Math.SQRT2;
  const onA0 = (parts: readonly Part[]) => read({ ...page(parts), width: A0.width, height: A0.height });

  it("attaches the inline label of a long diagonal pipe on an A0 sheet", () => {
    // « EF - PVC DN 40 » along the pipe, 2 pt above its middle (the glyphs rise along (sin, −cos)).
    const angle = Math.PI / 4;
    const label = { ...text("EF - PVC DN 40", 1200 + 2 * Math.sin(angle), 1100 - 2 * Math.cos(angle)), angle };
    const reading = onA0([...LEGEND, { strokes: [diagonal], texts: [label] }]);
    expect(totals(reading)).toEqual([
      { network: "EF", material: "pvc", dn: 40, runs: 1, length_m: expect.closeTo(pointsToMetres(diagonalLength, 50), 2) },
    ]);
  });

  it("passes the DN of a branch joined to the middle of a long diagonal pipe on to it", () => {
    // A 100 pt EF branch from the diagonal's point (1300, 1200), labelled inline above itself.
    const branch = { strokes: [diagonal, line(BLUE, 1300, 1200, 1400, 1200)], texts: [text("EF - PVC DN 25", 1320, 1197)] };
    const reading = onA0([...LEGEND, branch]);
    expect(totals(reading)).toEqual([
      { network: "EF", material: "pvc", dn: 25, runs: 2, length_m: expect.closeTo(pointsToMetres(diagonalLength + 100, 50), 2) },
    ]);
  });

  it("never takes a long wall beside a pipe for its label's underline", () => {
    // Horizontal (A3): an EF pipe labelled inline, a black wall 10 pt above it under the label, a second EF pipe 5 pt past the wall's end.
    const flat = read(page([...LEGEND, {
      strokes: [line(BLUE, 100, 300, 700, 300), line(BLACK, 100, 290, 700, 290, { width: 0.25 }), line(BLUE, 705, 290, 900, 290)],
      texts: [text("EF - PVC DN 40", 380, 297)],
    }]));
    expect((flat.networks?.runs ?? []).map((run) => [Math.round(run.segment.x0), run.dn])).toEqual(expect.arrayContaining([[100, 40], [705, null]]));
    // The same on the diagonal of an A0 sheet: the wall 10 pt from the pipe on the label's side.
    const angle = Math.PI / 4;
    const up = { x: Math.sin(angle), y: -Math.cos(angle) };
    const label = { ...text("EF - PVC DN 40", 1200 + 2 * up.x, 1100 + 2 * up.y), angle };
    const wall = line(BLACK, 300 + 10 * up.x, 200 + 10 * up.y, 2300 + 10 * up.x, 2200 + 10 * up.y, { width: 0.25 });
    const tilted = onA0([...LEGEND, { strokes: [diagonal, wall, line(BLUE, 2310, 2195, 2700, 2195)], texts: [label] }]);
    expect((tilted.networks?.runs ?? []).map((run) => [Math.round(run.segment.x0), run.dn])).toEqual(expect.arrayContaining([[300, 40], [2310, null]]));
  });
});

describe("post-merge Codex review of PR #145", () => {
  it("never lets an unrelated text far off a tilted label's baseline end the search for its continuation", () => {
    // « EF PVC DN » (50 pt wide) and « 40 » 55 pt after it on its baseline, tilted by 0.019 rad; « NOTE » 900 pt below.
    const angle = 0.019;
    const head = { ...text("EF PVC DN", 100, 100), width: 50, angle };
    const tail = { ...text("40", 155, 101.05), angle };
    const note = { ...text("NOTE", 150, 1000), angle };
    expect(mergeTextLines([head, tail]).map((entry) => entry.str)).toEqual(["EF PVC DN 40"]);
    expect(mergeTextLines([head, note, tail]).map((entry) => entry.str).sort()).toEqual(["EF PVC DN 40", "NOTE"]);
    expect(readLabelBlocks([head, note, tail]).map((block) => block.label)).toEqual([
      expect.objectContaining({ network: "EF", material: "pvc", dn: 40 }),
    ]);
    // The cut-off still holds: a piece of the same baseline past it starts its own line.
    const far = { ...text("DN 63", 100 + 80 * Math.cos(angle), 100 + 80 * Math.sin(angle)), angle };
    expect(mergeTextLines([head, note, far]).map((entry) => entry.str).sort()).toEqual(["DN 63", "EF PVC DN", "NOTE"]);
  });

  it("reads the continuation line of a tilted label, right-aligned under its first line", () => {
    const angle = 0.019, h = 2.5;
    const c = Math.cos(angle), sn = Math.sin(angle);
    const head = { ...text("EF - PVC PRESSION", 100, 100, h), width: 100, angle };
    // 90 pt along the first line and 1.2 heights below its baseline (down is (−sin, cos) in page space, y down).
    const tail = { ...text("DN 40", 100 + 90 * c - 1.2 * h * sn, 100 + 90 * sn + 1.2 * h * c, h), width: 25, angle };
    expect(readLabelBlocks([head, tail]).map((block) => block.label)).toEqual([expect.objectContaining({ network: "EF", material: "pvc-pression", dn: 40 })]);
  });

  it("merges the pieces of a label straddling two direction buckets, or either side of ±π", () => {
    // Read right to left, at π − 0.003 then −π + 0.002: the last bucket before π and the first one after it.
    const head = { ...text("EU - PVC", 500, 300, 2.5), width: 40, angle: Math.PI - 0.003 };
    const tail = { ...text("DN 40", 458.5, 300 + 41.5 * Math.sin(0.003), 2.5), width: 25, angle: -Math.PI + 0.002 };
    expect(mergeTextLines([head, tail]).map((entry) => entry.str)).toEqual(["EU - PVC DN 40"]);
    expect(readLabelBlocks([head, tail]).map((block) => block.label)).toEqual([expect.objectContaining({ network: "EU", material: "pvc", dn: 40 })]);
    // Upright, the head at 0.021 rad (bucket 1) and its continuation at 0.019 rad (bucket 0, read first).
    const upright = { ...text("EF - PVC", 100, 100, 2.5), width: 40, angle: 0.021 };
    const after = { ...text("DN 40", 100 + 41.5 * Math.cos(0.021), 100 + 41.5 * Math.sin(0.021), 2.5), width: 25, angle: 0.019 };
    expect(mergeTextLines([upright, after]).map((entry) => entry.str)).toEqual(["EF - PVC DN 40"]);
  });
});

describe("cut and propagation of DN (TI-662 L3c)", () => {
  /** The run whose centreline passes through a point: its network, DN and how it got it. */
  const runAt = (reading: VectorPageReading, point: Point) => {
    const run = (reading.networks?.runs ?? []).find((entry) => distanceToSegment(point, entry.segment) < 0.5);
    return run ? { network: run.network, dn: run.dn, attached: run.attached } : null;
  };

  it("cuts a run drawn in several strokes between two disagreeing labels at the stroke end nearest their middle", () => {
    // EF from x 100 to 400 in six 50 pt strokes; DN 40 centred at x 150, DN 20 at x 330: their middle is x 240, the nearest stroke end x 250.
    const strokes = [100, 150, 200, 250, 300, 350].map((x) => line(BLUE, x, 300, x + 50, 300));
    const reading = read(page([...LEGEND, { strokes }, { texts: [text("EF - PVC DN 40", 126.9, 297), text("EF - PVC DN 20", 306.9, 297)] }]));
    expect(totals(reading).map(({ dn, runs, length_m }) => ({ dn, runs, length_m }))).toEqual(expect.arrayContaining([
      { dn: 40, runs: 1, length_m: expect.closeTo(pointsToMetres(150, 50), 3) },
      { dn: 20, runs: 1, length_m: expect.closeTo(pointsToMetres(150, 50), 3) },
    ]));
    expect(totals(reading)).toHaveLength(2);
  });

  it("leaves a run « conflict » when two disagreeing labels are printed at the same place along it", () => {
    // DN 40 above and DN 20 below the pipe, both centred at x 200.
    const reading = read(page([...LEGEND, { strokes: [line(BLUE, 100, 300, 300, 300)] },
      { texts: [text("EF - PVC DN 40", 176.9, 297), text("EF - PVC DN 20", 176.9, 309)] }]));
    expect((reading.networks?.runs ?? []).map((run) => [run.dn, run.attached])).toEqual([[null, "conflict"]]);
    expect(totals(reading)).toEqual([{ network: "EF", material: null, dn: null, runs: 1, length_m: expect.closeTo(pointsToMetres(200, 50), 3) }]);
  });

  it("lets a DN pass through a conflict run to the runs joined beyond it, never giving it to the conflict run", () => {
    // EF: X (x 100 to 300, y 300) with DN 40 and DN 20 both pointing at x 201; Y (x 300, down to y 500) labelled DN 32; Z (x 100) unlabelled.
    const reading = read(page([...LEGEND,
      { strokes: [line(BLUE, 100, 300, 300, 300), line(BLUE, 300, 300, 300, 500), line(BLUE, 100, 300, 100, 500)] },
      leaderLabel("EF - PVC DN 40", 220, 262, { x: 201, y: 301 }), leaderLabel("EF - PVC DN 20", 220, 345, { x: 201, y: 299 }),
      leaderLabel("EF - PVC DN 32", 320, 402, { x: 301, y: 400 }),
    ]));
    expect(runAt(reading, { x: 200, y: 300 })).toEqual({ network: "EF", dn: null, attached: "conflict" });
    expect(runAt(reading, { x: 300, y: 400 })).toEqual({ network: "EF", dn: 32, attached: "label" });
    expect(runAt(reading, { x: 100, y: 400 })).toEqual({ network: "EF", dn: 32, attached: "propagated" });
  });

  it("passes a parent's DN to the joined runs of its members, and a member's DN to its parent's run", () => {
    const layers = [{ id: "1", name: "FICTIF_EU/EV" }, { id: "2", name: "FICTIF_EU" }, { id: "3", name: "FICTIF_EV" }];
    const reading = read(page([{
      strokes: [
        // EU/EV labelled DN 100, an EU run joined at its right end, an EV run at its left end.
        line(BLUE, 100, 300, 300, 300, { layer: "1" }), line(BLUE, 300, 300, 300, 450, { layer: "2" }), line(BLUE, 100, 300, 100, 450, { layer: "3" }),
        // EU labelled DN 40, an EU/EV run joined at its right end.
        line(BLUE, 500, 300, 700, 300, { layer: "2" }), line(BLUE, 700, 300, 700, 450, { layer: "1" }),
      ],
      texts: [text("EU/EV - PVC DN 100", 170.3, 297), text("EU - PVC DN 40", 576.9, 297)],
    }], layers));
    expect(runAt(reading, { x: 200, y: 300 })).toEqual({ network: "EUV", dn: 100, attached: "label" });
    expect(runAt(reading, { x: 300, y: 400 })).toEqual({ network: "EU", dn: 100, attached: "propagated" });
    expect(runAt(reading, { x: 100, y: 400 })).toEqual({ network: "EV", dn: 100, attached: "propagated" });
    expect(runAt(reading, { x: 600, y: 300 })).toEqual({ network: "EU", dn: 40, attached: "label" });
    expect(runAt(reading, { x: 700, y: 400 })).toEqual({ network: "EUV", dn: 40, attached: "propagated" });
  });

  it("never passes a DN between two members of one parent, joined directly or through their parent's run", () => {
    const layers = [{ id: "1", name: "FICTIF_EU/EV" }, { id: "2", name: "FICTIF_EU" }, { id: "3", name: "FICTIF_EV" },
      { id: "4", name: "FICTIF_HW" }, { id: "5", name: "FICTIF_HW-S" }, { id: "6", name: "FICTIF_HW-R" }];
    const reading = read(page([{
      strokes: [
        // EU labelled DN 40; EV joined at its right end; EU/EV joined at its left end, and EV joined to that run's lower end.
        line(BLUE, 100, 300, 300, 300, { layer: "2" }), line(BLUE, 300, 300, 300, 450, { layer: "3" }),
        line(BLUE, 100, 300, 100, 450, { layer: "1" }), line(BLUE, 100, 450, 250, 450, { layer: "3" }),
        // HW labelled DN 35; HW-S joined at its right end; HW-R joined to the lower end of HW-S only.
        line(BLUE, 500, 300, 700, 300, { layer: "4" }), line(BLUE, 700, 300, 700, 450, { layer: "5" }), line(BLUE, 700, 450, 850, 450, { layer: "6" }),
      ],
      texts: [text("EU - PVC DN 40", 176.9, 297), text("HW - cuivre DN 35", 553.6, 297)],
    }], layers));
    expect(runAt(reading, { x: 200, y: 300 })).toEqual({ network: "EU", dn: 40, attached: "label" });
    expect(runAt(reading, { x: 100, y: 400 })).toEqual({ network: "EUV", dn: 40, attached: "propagated" });
    expect(runAt(reading, { x: 300, y: 400 })).toEqual({ network: "EV", dn: null, attached: null });
    expect(runAt(reading, { x: 200, y: 450 })).toEqual({ network: "EV", dn: null, attached: null });
    expect(runAt(reading, { x: 600, y: 300 })).toEqual({ network: "HW", dn: 35, attached: "label" });
    expect(runAt(reading, { x: 700, y: 400 })).toEqual({ network: "HW-S", dn: 35, attached: "propagated" });
    expect(runAt(reading, { x: 800, y: 450 })).toEqual({ network: "HW-R", dn: null, attached: null });
  });
});

describe("review of the L3c measurement PR", () => {
  const runAt = (reading: VectorPageReading, point: Point) => {
    const run = (reading.networks?.runs ?? []).find((entry) => distanceToSegment(point, entry.segment) < 0.5);
    return run ? { network: run.network, dn: run.dn, attached: run.attached } : null;
  };
  const LAYERS = [{ id: "1", name: "FICTIF_EU/EV" }, { id: "2", name: "FICTIF_EU" }, { id: "3", name: "FICTIF_EV" }];
  /** A 6 pt label centred along x at cx, baseline at y. */
  const centred = (str: string, cx: number, y: number) => text(str, cx - (0.55 * 6 * str.length) / 2, y);

  it("never passes a member's DN, labelled on its parent's run, on to the other member", () => {
    const reading = read(page([{
      strokes: [line(BLUE, 100, 300, 300, 300, { layer: "1" }), line(BLUE, 300, 300, 300, 450, { layer: "3" }), line(BLUE, 100, 300, 100, 450, { layer: "2" })],
      texts: [centred("EU - PVC DN 40", 200, 297)],
    }], LAYERS));
    expect(runAt(reading, { x: 200, y: 300 })).toEqual({ network: "EUV", dn: 40, attached: "label" });
    expect(runAt(reading, { x: 100, y: 400 })).toEqual({ network: "EU", dn: 40, attached: "propagated" });
    expect(runAt(reading, { x: 300, y: 400 })).toEqual({ network: "EV", dn: null, attached: null });
  });

  it("gives a run reached at once by two labels the DN of its own network, which then reaches the other member", () => {
    // EU labelled DN 40 and EU/EV labelled DN 100 both join the unlabelled EU/EV run P; the EV run X joins P only.
    const reading = read(page([{
      strokes: [
        line(BLUE, 100, 300, 300, 300, { layer: "2" }), line(BLUE, 300, 300, 300, 500, { layer: "1" }),
        line(BLUE, 300, 500, 500, 500, { layer: "1" }), line(BLUE, 300, 400, 150, 400, { layer: "3" }),
      ],
      texts: [centred("EU - PVC DN 40", 200, 297), centred("EU/EV - PVC DN 100", 400, 497)],
    }], LAYERS));
    expect(runAt(reading, { x: 200, y: 300 })).toEqual({ network: "EU", dn: 40, attached: "label" });
    expect(runAt(reading, { x: 400, y: 500 })).toEqual({ network: "EUV", dn: 100, attached: "label" });
    expect(runAt(reading, { x: 300, y: 450 })).toEqual({ network: "EUV", dn: 100, attached: "propagated" });
    // X leaves P at a tee: it inherits the DN of the pipe it leaves (rule 21).
    expect(runAt(reading, { x: 200, y: 400 })).toEqual({ network: "EV", dn: 100, attached: "inherited" });
  });

  it("keeps « conflict » to the piece where two labels disagree at one place, and cuts before a clear third label", () => {
    // EF from x 100 to 500 in one stroke; two labels at x 150 and 153 (above, below), a third at x 400.
    const at = (first: number, second: number, third: number) => read(page([...LEGEND, { strokes: [line(BLUE, 100, 300, 500, 300)] },
      { texts: [centred(`EF - PVC DN ${first}`, 150, 297), centred(`EF - PVC DN ${second}`, 153, 309), centred(`EF - PVC DN ${third}`, 400, 297)] }]));
    // DN 40 and DN 20 at x 150-153, DN 20 at x 400: cut midway between x 153 and x 400.
    const twenty = at(40, 20, 20);
    expect(runAt(twenty, { x: 150, y: 300 })).toEqual({ network: "EF", dn: null, attached: "conflict" });
    expect(runAt(twenty, { x: 400, y: 300 })).toEqual({ network: "EF", dn: 20, attached: "label" });
    expect(totals(twenty).map(({ dn, length_m }) => ({ dn, length_m }))).toEqual(expect.arrayContaining([
      { dn: 20, length_m: expect.closeTo(pointsToMetres(500 - 276.5, 50), 2) },
      { dn: null, length_m: expect.closeTo(pointsToMetres(276.5 - 100, 50), 2) },
    ]));
    // DN 40 at x 150, DN 40 and DN 20 at x 395-400: the clear DN 40 section is kept, cut midway between x 150 and x 395.
    const forty = read(page([...LEGEND, { strokes: [line(BLUE, 100, 300, 500, 300)] },
      { texts: [centred("EF - PVC DN 40", 150, 297), centred("EF - PVC DN 40", 395, 309), centred("EF - PVC DN 20", 400, 297)] }]));
    expect(runAt(forty, { x: 150, y: 300 })).toEqual({ network: "EF", dn: 40, attached: "label" });
    expect(runAt(forty, { x: 400, y: 300 })).toEqual({ network: "EF", dn: null, attached: "conflict" });
    expect(totals(forty).map(({ dn, length_m }) => ({ dn, length_m }))).toEqual(expect.arrayContaining([
      { dn: 40, length_m: expect.closeTo(pointsToMetres(272.5 - 100, 50), 2) },
    ]));
  });
});

describe("second review of the L3c measurement PR", () => {
  const runAt = (reading: VectorPageReading, point: Point) => {
    const run = (reading.networks?.runs ?? []).find((entry) => distanceToSegment(point, entry.segment) < 0.5);
    return run ? { network: run.network, dn: run.dn, attached: run.attached } : null;
  };
  const LAYERS = [{ id: "1", name: "FICTIF_EU/EV" }, { id: "2", name: "FICTIF_EU" }, { id: "3", name: "FICTIF_EV" }];
  const centred = (str: string, cx: number, y: number) => text(str, cx - (0.55 * 6 * str.length) / 2, y);

  it("carries every network the agreeing labels of a run name, whatever their order", () => {
    // One EU/EV run from x 100 to 500 labelled DN 100 twice; an EU branch at its left end, an EV branch at its right end.
    const strokes = [line(BLUE, 100, 300, 500, 300, { layer: "1" }), line(BLUE, 100, 300, 100, 450, { layer: "2" }), line(BLUE, 500, 300, 500, 450, { layer: "3" })];
    for (const [left, right] of [["EU", "EU/EV"], ["EU/EV", "EU"], ["EU", "EV"], ["EV", "EU"]]) {
      const reading = read(page([{ strokes, texts: [centred(`${left} - PVC DN 100`, 150, 297), centred(`${right} - PVC DN 100`, 450, 297)] }], LAYERS));
      expect(runAt(reading, { x: 300, y: 300 })).toEqual({ network: "EUV", dn: 100, attached: "label" });
      expect(runAt(reading, { x: 100, y: 400 })).toEqual({ network: "EU", dn: 100, attached: "propagated" });
      expect(runAt(reading, { x: 500, y: 400 })).toEqual({ network: "EV", dn: 100, attached: "propagated" });
    }
  });

  it("lets a parent's DN pass on through a run a member's nearer DN reached first", () => {
    // EU/EV: P1 labelled « EU » DN 40, P2 unlabelled, Q diagonal, P3 labelled « EU/EV » DN 100; the EV run X joins P2 only.
    const reading = read(page([{
      strokes: [
        line(BLUE, 100, 300, 300, 300, { layer: "1" }), line(BLUE, 300, 300, 300, 500, { layer: "1" }),
        line(BLUE, 300, 400, 450, 400, { layer: "3" }),
        line(BLUE, 300, 500, 400, 600, { layer: "1" }), line(BLUE, 400, 600, 600, 600, { layer: "1" }),
      ],
      texts: [centred("EU - PVC DN 40", 200, 297), centred("EU/EV - PVC DN 100", 500, 597)],
    }], LAYERS));
    expect(runAt(reading, { x: 200, y: 300 })).toEqual({ network: "EUV", dn: 40, attached: "label" });
    // P2 is one join from P1 and two from P3: the nearer DN is its own.
    expect(runAt(reading, { x: 300, y: 450 })).toEqual({ network: "EUV", dn: 40, attached: "propagated" });
    expect(runAt(reading, { x: 350, y: 550 })).toEqual({ network: "EUV", dn: 100, attached: "propagated" });
    // EU's DN never reaches EV; the parent's DN does, through P2, as a branch leaving it at a tee (rule 21).
    expect(runAt(reading, { x: 400, y: 400 })).toEqual({ network: "EV", dn: 100, attached: "inherited" });
  });

  it("lets a parent's DN pass on through a run its member's own label holds (third review of the PR)", () => {
    // D labelled « EU/EV » DN 100, A labelled « EU » DN 40 joined to it; the EV run F joins A only.
    const reading = read(page([{
      strokes: [
        line(BLUE, 100, 300, 300, 300, { layer: "1" }), line(BLUE, 300, 300, 600, 300, { layer: "1" }),
        line(BLUE, 450, 300, 450, 450, { layer: "3" }),
      ],
      texts: [centred("EU/EV - PVC DN 100", 200, 297), centred("EU - PVC DN 40", 520, 297)],
    }], LAYERS));
    // A keeps its own label's DN; the parent's DN goes on through it to the other member, never EU's.
    expect(runAt(reading, { x: 520, y: 300 })).toMatchObject({ network: "EUV", dn: 40, attached: "label" });
    expect(runAt(reading, { x: 450, y: 400 })).toEqual({ network: "EV", dn: 100, attached: "inherited" });
  });
});

describe("Decisions classes (classify.ts applyDecisions)", () => {
  const decisionsRead = (extraction: VectorPageExtraction, decisions: ReadonlyMap<string, { class: VectorClass; confidence: number }>,
    correspondences?: ReadonlyMap<string, VectorClass>) => readVectorPage(extraction, { calibration: CALIBRATION, decisions, correspondences, clock: () => 0 });
  const idOf = (extraction: VectorPageExtraction, color: string) => buildPageModel(extraction).groups.find((group) => group.key.color === color)?.id ?? "";

  // TI-704: Decisions' confidence is its margin p1 − p2, accepted from 0.5 (it was 0.8 on the v1 questions).
  it("measures a Decisions network only at a margin of 0.5 or more; under it, a proposal shown with its confidence", () => {
    const extraction = page([...LEGEND, { strokes: [line(BLUE, 100, 300, 100 + FIVE_M, 300), line(MAGENTA, 100, 500, 100 + FIVE_M, 500)] }]);
    const magenta = idOf(extraction, MAGENTA);
    const unsure = decisionsRead(extraction, new Map([[magenta, { class: "EU" as const, confidence: 0.49 }]]));
    expect(classOf(unsure, MAGENTA)).toEqual({ class: "EU", source: "decisions", candidates: [] });
    expect(unsure.groups.find((group) => group.id === magenta)?.confidence).toBe(0.49);
    expect(metres(unsure, "EU")).toBe(0);
    expect(metres(unsure, "EF")).toBeCloseTo(5, 2);
    const keywordsOnly = read(extraction);
    expect(unsure.detection).toBeCloseTo(keywordsOnly.detection ?? NaN, 6);
    const sure = decisionsRead(extraction, new Map([[magenta, { class: "EU" as const, confidence: 0.5 }]]));
    expect(metres(sure, "EU")).toBeCloseTo(5, 2);
    expect(sure.detection).toBeGreaterThan((keywordsOnly.detection ?? 0) + 0.3);
  });

  it("fills only groups left without class nor candidates, never a network on a near-white, grey or hidden group", () => {
    const extraction = page([...LEGEND, legendRow("ECS", 2, [RED]), legendRow("CS", 3, [RED]), {
      strokes: [
        line(BLUE, 100, 300, 400, 300), line(RED, 100, 320, 400, 320), line(GREY, 100, 340, 400, 340), line(GREY, 100, 360, 400, 360, { width: 1 }),
        line(NEAR_WHITE, 100, 380, 400, 380), line(MAGENTA, 100, 400, 400, 400),
      ],
    }]);
    const model = buildPageModel(extraction);
    const index = (color: string, width = 0.5) => model.groups.findIndex((group) => group.key.color === color && group.key.width === width);
    const sure = (value: VectorClass) => ({ class: value, confidence: 0.95 });
    const decisions = new Map([
      [model.groups[index(BLUE)].id, sure("EU")], [model.groups[index(RED)].id, sure("ECS")], [model.groups[index(GREY)].id, sure("EU")],
      [model.groups[index(GREY, 1)].id, sure("mur")], [model.groups[index(NEAR_WHITE)].id, sure("EF")], [model.groups[index(MAGENTA)].id, sure("EP")],
    ]);
    const classes = applyDecisions(model, classifyByKeywords(model, readLegend(model)), decisions);
    expect(classes[index(BLUE)]).toMatchObject({ class: "EF", source: "legend" });
    expect(classes[index(RED)]).toEqual({ class: null, source: null, confidence: null, candidates: ["CS", "ECS"] });
    expect(classes[index(GREY)]).toMatchObject({ class: null, source: null });
    expect(classes[index(GREY, 1)]).toEqual({ class: "mur", source: "decisions", confidence: 0.95, candidates: [] });
    expect(classes[index(NEAR_WHITE)]).toMatchObject({ class: null, source: null });
    expect(classes[index(MAGENTA)]).toEqual({ class: "EP", source: "decisions", confidence: 0.95, candidates: [] });
    // A layer hidden by the default configuration is never a Decisions network.
    const layered = page([{ strokes: [line(MAGENTA, 100, 100, 100 + FIVE_M, 100, { layer: "9R" })] }], [{ id: "9R", name: "FICTIF_XYZ" }]);
    layered.layers = layered.layers.map((layer) => ({ ...layer, visible: false }));
    const hidden = decisionsRead(layered, new Map([["oc:9R", sure("EF")]]));
    expect(hidden.groups[0]).toMatchObject({ class: null, source: null });
  });

  it("lets a document correspondence win over a Decisions answer", () => {
    const extraction = page([...LEGEND, { strokes: [line(MAGENTA, 100, 400, 100 + FIVE_M, 400)] }]);
    const magenta = idOf(extraction, MAGENTA);
    const reading = decisionsRead(extraction, new Map([[magenta, { class: "EU" as const, confidence: 0.95 }]]), new Map([[magenta, "EF"]]));
    expect(classOf(reading, MAGENTA)).toEqual({ class: "EF", source: "document", candidates: [] });
    expect(metres(reading, "EF")).toBeCloseTo(5, 2);
    expect(metres(reading, "EU")).toBe(0);
  });

  it("takes a dark rectangle Decisions proposes as a network at 0.42 for a diagram frame, never one it decides at 0.9", () => {
    // Dark green: dark, not grey (black is grey: never a Decisions network), no shade of a legend colour.
    const green = "#006600";
    const frame: Stroke = { color: green, points: [700, 400, 1100, 400, 1100, 700, 700, 700, 700, 400], closed: true };
    const extraction = page([...LEGEND, { strokes: [line(BLUE, 100, 300, 100 + FIVE_M, 300)] }, { strokes: [frame, line(BLUE, 750, 550, 750 + FIVE_M, 550)] }]);
    const frameGroup = idOf(extraction, green);
    const unsure = decisionsRead(extraction, new Map([[frameGroup, { class: "EU" as const, confidence: 0.42 }]]));
    expect(unsure.networks?.excluded.diagram_frames).toHaveLength(1);
    expect(metres(unsure, "EF")).toBeCloseTo(5, 2);
    const sure = decisionsRead(extraction, new Map([[frameGroup, { class: "EU" as const, confidence: 0.9 }]]));
    expect(sure.networks?.excluded.diagram_frames).toHaveLength(0);
    expect(metres(sure, "EF")).toBeCloseTo(10, 2);
  });

  it("keeps a dark leader Decisions proposes as a network at 0.42 a leader, never one it decides at 0.9", () => {
    // The label sits 60 pt above the EF pipe: only its dark green leader, ending on the pipe, attaches it.
    const green = "#006600";
    const label = text("EF cuivre DN 22", 200, 240);
    const extraction = page([...LEGEND, {
      texts: [label],
      strokes: [line(BLUE, 100, 300, 100 + FIVE_M, 300), line(green, 198, 241, 200 + label.width + 2, 241, { width: 0.25 }),
        line(green, 198, 241, 180, 300, { width: 0.25 })],
    }]);
    const leader = idOf(extraction, green);
    const dn = (reading: VectorPageReading) => totals(reading).filter((total) => total.network === "EF").map((total) => total.dn);
    expect(dn(read(extraction))).toEqual([22]);
    expect(dn(decisionsRead(extraction, new Map([[leader, { class: "EU" as const, confidence: 0.42 }]])))).toEqual([22]);
    expect(dn(decisionsRead(extraction, new Map([[leader, { class: "EU" as const, confidence: 0.9 }]])))).toEqual([null]);
  });
});

describe("one pipe drawn in a parent's and a member's colours (TI-662 L3d)", () => {
  const runAt = (reading: VectorPageReading, point: Point) => {
    const run = (reading.networks?.runs ?? []).find((entry) => distanceToSegment(point, entry.segment) < 0.5);
    return run ? { network: run.network, dn: run.dn, attached: run.attached } : null;
  };
  const LAYERS = [{ id: "1", name: "FICTIF_HW" }, { id: "2", name: "FICTIF_HW-S" }, { id: "3", name: "FICTIF_HW-R" }];
  const centred = (str: string, cx: number, y: number) => text(str, cx - (0.55 * 6 * str.length) / 2, y);
  /** A supply pipe along y from x0 to x1: its outlines in the member's layer, its tint (from x0 to tintEnd) in the parent's. */
  const supply = (x0: number, x1: number, y: number, tintEnd = x1): Stroke[] => [
    line(BLUE, x0, y - 1, x1, y - 1, { layer: "2" }), line(BLUE, x0, y + 1, x1, y + 1, { layer: "2" }),
    line(BLUE_TINT, x0, y, tintEnd, y, { width: 1.5, layer: "1" }),
  ];

  it("measures repeated matching dashes on opposite sides of a tinted pipe once, even when their ends are staggered", () => {
    const strokes = [line(BLUE_TINT, 100, 300, 240, 300, { layer: "1" })];
    for (const x of [115, 145, 175, 205]) {
      strokes.push(line(BLUE, x, 298, x + 17, 298, { layer: "2" }));
      strokes.push(line(BLUE, x + 1, 302, x + 18, 302, { layer: "2" }));
    }
    // Two independent pipes remain: a lone line beside the tinted pipe, and a pipe of another network.
    strokes.push(line(BLUE, 100, 305, 240, 305, { layer: "2" }));
    strokes.push(line(BLUE, 100, 296, 240, 296, { layer: "3" }));
    const reading = read(page([{ strokes }], LAYERS));
    const runs = reading.networks!.runs;
    expect(runs.filter(r => r.network !== "HW-R").reduce((sum,r) => sum + r.length_pt, 0)).toBeCloseTo(280, 5);
    expect(metres(reading, "HW-R")).toBeCloseTo(pointsToMetres(140, 50), 3);
    expect(runs.some(r => r.network === "HW-S" && distanceToSegment({ x: 150, y: 300 }, r.segment) < 0.1)).toBe(true);
    expect(runs.some(r => r.network === "HW-S" && distanceToSegment({ x: 150, y: 305 }, r.segment) < 0.1)).toBe(true);
  });

  it("keeps the protruding length when a short stroke in the pipe's ink overlaps its axis at a slight angle", () => {
    const reading = read(page([{ strokes: [
      line(BLUE, 100, 300, 220, 300, { layer: "2" }),
      line(BLUE, 213, 299.97, 226, 300.24, { layer: "2" }),
      line(BLUE, 154, 299.96, 158, 300.06, { layer: "2" }),
    ] }], LAYERS));
    const runs = reading.networks!.runs;
    expect(runs.reduce((sum,r) => sum + r.length_pt, 0)).toBeCloseTo(126, 2);
    expect(runs.some(r => distanceToSegment({ x: 225, y: 300.22 },r.segment) < 0.1)).toBe(true);
  });

  it.each([
    { attribute: "size", y: 298, first: "HW-S - cuivre DN 20", second: "HW-S - cuivre DN 32", dn: 32, material: "cuivre", insulated: false },
    { attribute: "material", y: 298, first: "HW-S - cuivre DN 20", second: "HW-S - acier DN 20", dn: 20, material: "acier", insulated: false },
    { attribute: "insulation", y: 298, first: "HW-S - cuivre DN 20", second: "HW-S - cuivre DN 20 + calo", dn: 20, material: "cuivre", insulated: true },
    { attribute: "parent-axis label", y: 300, first: "HW - acier DN 50", second: "HW-S - cuivre DN 20", dn: 20, material: "cuivre", insulated: false },
  ])("keeps independently labelled pipes with a different $attribute on the same station", ({ y, first, second, dn, material, insulated }) => {
    const strokes = [line(BLUE_TINT, 100, 300, 240, 300, { layer: "1" })];
    for (const x of [115, 145, 175, 205]) {
      strokes.push(line(BLUE, x, 298, x + 17, 298, { layer: "2" }));
      strokes.push(line(BLUE, x, 302, x + 17, 302, { layer: "2" }));
    }
    const reading = read(page([{ strokes }, leaderLabel(first, 60, 220, { x: 152, y }),
      leaderLabel(second, 60, 380, { x: 152, y: 302 })], LAYERS));
    const atLeader = (y: number) => reading.networks!.runs.find(run => distanceToSegment({ x: 152, y }, run.segment) < 0.1);
    expect(atLeader(y)?.attached).toBe("label");
    expect(atLeader(302)).toMatchObject({ dn, material, insulated, attached: "label" });
    expect(metres(reading, "HW-S")).toBeCloseTo(pointsToMetres(136, 50), 2);
  });

  it("keeps a nearby independent stroke when only the other side of a tinted axis has repeated marks", () => {
    const reading = read(page([{ strokes: [
      line(BLUE_TINT, 100, 300, 230, 300, { layer: "1" }),
      line(BLUE, 126, 298, 179, 298, { layer: "2" }),
      line(BLUE, 129, 302, 143, 302, { layer: "2" }),
      line(BLUE, 155, 302, 169, 302, { layer: "2" }),
    ] }], LAYERS));
    expect(metres(reading, "HW")).toBeCloseTo(pointsToMetres(130, 50), 3);
    expect(metres(reading, "HW-S")).toBeCloseTo(pointsToMetres(81, 50), 3);
  });

  it("removes the central ink of a composite mark inside both pipe borders and keeps the neighbouring fitting in place", () => {
    const reading = read(page([{ strokes: [
      line(BLUE, 100, 299, 220, 299, { layer: "2" }), line(BLUE, 100, 301, 220, 301, { layer: "2" }),
      line(BLUE_TINT, 110, 300, 127, 300, { layer: "2" }),
      line(BLUE_TINT, 175, 300, 190, 300, { layer: "2" }),
      line(BLUE_TINT, 144, 299.91, 156, 300.18, { layer: "2" }),
      line("#4d4dff", 142, 300.76, 144.4, 300.814, { layer: "2" }),
    ] }], LAYERS));
    const runs = reading.networks!.runs;
    expect(runs.reduce((total,run) => total + run.length_pt, 0)).toBeCloseTo(122.4, 2);
    expect(runs.some(r => r.length_pt < 3 && distanceToSegment({ x: 143, y: 300.782 },r.segment) < 0.02)).toBe(true);
  });

  it("keeps nearby axes of the same network on separate named drawing layers", () => {
    const reading = read(page([{ strokes: [
      line(BLUE, 100, 300, 240, 300, { layer: "1" }),
      line(BLUE, 100, 301.25, 240, 301.25, { layer: "4" }),
    ] }], [...LAYERS, { id: "4", name: "FICTIF_HW" }]));
    expect(reading.networks!.runs.map(r => [r.network, r.segment.y0, r.length_pt]).sort()).toEqual([
      ["HW", 300, 140], ["HW", 301.25, 140],
    ]);
  });

  it("measures once, as the member, a pipe whose outlines are a member's and whose tint is its parent's", () => {
    // 5 m of supply labelled DN 35; its tint goes on 3 m past the outlines' end, alone: that part stays the parent's.
    const reading = read(page([{
      strokes: supply(100, 100 + FIVE_M, 300, 100 + FIVE_M + THREE_M),
      texts: [centred("HW-S - cuivre DN 35", 200, 297)],
    }], LAYERS));
    expect(totals(reading)).toEqual(expect.arrayContaining([
      { network: "HW-S", material: "cuivre", dn: 35, runs: 1, length_m: expect.closeTo(5, 2) },
      { network: "HW", material: "cuivre", dn: 35, runs: 1, length_m: expect.closeTo(3, 2) },
    ]));
    expect(totals(reading)).toHaveLength(2);
    expect(runAt(reading, { x: 200, y: 300 })).toEqual({ network: "HW-S", dn: 35, attached: "label" });
  });

  it("leaves « à revoir » a pipe whose only label names the parent: the label no longer fits it once merged", () => {
    const reading = read(page([{
      strokes: supply(100, 100 + FIVE_M, 300, 100 + FIVE_M + THREE_M),
      texts: [centred("HW - cuivre DN 35", 200, 297)],
    }], LAYERS));
    expect(runAt(reading, { x: 200, y: 300 })).toEqual({ network: "HW-S", dn: null, attached: null });
    expect(totals(reading).every((total) => total.dn === null)).toBe(true);
    expect(metres(reading, "HW-S")).toBeCloseTo(5, 2);
    expect(metres(reading, "HW")).toBeCloseTo(3, 2);
  });

  it("keeps a parent's pipe drawn 1.5 pt beside a member's as two pipes", () => {
    const reading = read(page([{
      strokes: [line(BLUE, 100, 300, 100 + FIVE_M, 300, { layer: "1" }), line(BLUE, 100, 301.5, 100 + FIVE_M, 301.5, { layer: "2" })],
    }], LAYERS));
    expect(metres(reading, "HW")).toBeCloseTo(5, 2);
    expect(metres(reading, "HW-S")).toBeCloseTo(5, 2);
  });

  it("never passes a return's DN to another return through the tint of a supply they both join", () => {
    // Supply from x 100 to 400; return A (x 150) labelled DN 28 and return B (x 350) both end on it.
    const reading = read(page([{
      strokes: [...supply(100, 400, 300), line(BLUE, 150, 300, 150, 450, { layer: "3" }), line(BLUE, 350, 300, 350, 450, { layer: "3" })],
      texts: [{ ...centred("HW-R - cuivre DN 28", 0, 0), x: 147, y: 420, angle: -Math.PI / 2 }],
    }], LAYERS));
    expect(runAt(reading, { x: 150, y: 400 })).toEqual({ network: "HW-R", dn: 28, attached: "label" });
    expect(runAt(reading, { x: 350, y: 400 })).toEqual({ network: "HW-R", dn: null, attached: null });
    expect(metres(reading, "HW")).toBeCloseTo(0, 2);
  });
});

// Label votes of a tint family (TI-662, gain on development plans). Failure seen: the outline colour of a return
// pipe gets 3 votes for the return and 1 for the supply drawn beside it (75 %, under the 80 % agreement) and stays
// « à revoir », while the tint that fills its band is the return by dozens of votes: the pipe is then measured
// from the tint's fragments only. Failure modes of the rule that fixes it:
// - the 80 % agreement lowered for every group (a colour beside two networks would take one of them);
// - a family whose votes disagree (pipes of another network drawn in a related colour) classified as a whole,
//   or a colour of the family that is another network by its own votes outvoted by a heavily labelled one;
// - a weakly voted tint (under 5 votes for the network) used as the proof for its whole family;
// - a group without votes of its own, with a single one, or split evenly, classified by its family alone;
// - the network of the family given to a group whose own votes name another one;
// - a near-white stroke made a network because a darker colour of its hue is one.
describe("label votes of a tint family", () => {
  const MAGENTA_TINT = "#ff80ff"; // 50 % tint of MAGENTA
  const MAGENTA_PALE = "#ff4dff"; // 30 % tint of MAGENTA
  const GREEN = "#40e040"; // never in a legend, no tint of MAGENTA, not dark
  const FIFTEEN_M = 3 * FIVE_M;

  /** A pipe 15 m long along y: outlines 2 pt apart on its whole length, the tint of its band on its first `tinted` points. */
  function outlined(y: number, outline: string, tint: string, tinted = FIVE_M, style: { outline?: number; tint?: number } = {}): Part {
    return { strokes: [
      line(outline, 100, y - 1, 100 + FIFTEEN_M, y - 1, { width: style.outline ?? 0.5 }),
      line(outline, 100, y + 1, 100 + FIFTEEN_M, y + 1, { width: style.outline ?? 0.5 }),
      line(tint, 100, y, 100 + tinted, y, { width: style.tint ?? 1.5 }),
    ] };
  }

  /**
   * `count` labels in columns 75 pt apart from column `from`, above the pipe (or below), their leaders ending at
   * height tipY. A leader from below ends 20 pt further along: two leaders ending on one point would read as one bent leader.
   */
  function voters(count: number, str: string, tipY: number, from = 0, below = false): Part[] {
    return Array.from({ length: count }, (_, index) => {
      const x = 100 + 75 * (from + index);
      return leaderLabel(str, x, below ? tipY + 44 : tipY - 38, { x: x + (below ? 30 : 10), y: tipY });
    });
  }

  function groupClass(reading: VectorPageReading, color: string, width = 0.5) {
    const group = reading.groups.find((entry) => entry.layer === null && entry.colors.includes(color) && entry.width === width);
    return group ? { class: group.class, source: group.source } : null;
  }

  const RETURN = "HW-R - acier DN 50", SUPPLY = "HW-S - acier DN 50";
  /** `count` votes for the return on the tint (y 300), within its first 5 m: 4 from above, the others from below. */
  const tintVotes = (count: number) => [...voters(Math.min(count, 4), RETURN, 300), ...voters(Math.max(0, count - 4), RETURN, 300, 0, true)];
  /** 3 votes for the return and 1 for the supply on the upper outline (y 299), beyond the tint. */
  const outlineVotes = [...voters(3, RETURN, 299, 5), ...voters(1, SUPPLY, 299, 8)];

  it("gives an outline whose own votes fall under 80 % the network of its tint, classified by 5 votes", () => {
    const reading = read(page([...LEGEND, outlined(300, MAGENTA, MAGENTA_TINT), ...tintVotes(5), ...outlineVotes]));
    expect(groupClass(reading, MAGENTA_TINT, 1.5)).toEqual({ class: "HW-R", source: "label" });
    expect(groupClass(reading, MAGENTA)).toEqual({ class: "HW-R", source: "label" });
    // The pipe is measured on its whole length, once: the tint covers its first 5 m only.
    expect(totals(reading)).toEqual([{ network: "HW-R", material: "acier", dn: 50, runs: 1, length_m: expect.closeTo(15, 2) }]);
  });

  it("keeps the 80 % agreement: the outline stays « à revoir » when its tint has 4 votes for the network, or none", () => {
    const weak = read(page([...LEGEND, outlined(300, MAGENTA, MAGENTA_TINT), ...tintVotes(4), ...outlineVotes]));
    expect(groupClass(weak, MAGENTA_TINT, 1.5)).toEqual({ class: "HW-R", source: "label" });
    expect(groupClass(weak, MAGENTA)).toEqual({ class: null, source: null });
    expect(metres(weak, "HW-R")).toBeCloseTo(5, 2);

    // 5 votes on the tint, 4 of them for the return (80 %): it is the return, with 4 votes only as a proof. With the
    // single vote of a paler tint drawn elsewhere, 8 votes of 10 are for the return: only the proof is missing.
    const pale: Part = { strokes: [line(MAGENTA_PALE, 100, 450, 100 + FIFTEEN_M, 450)] };
    const four = read(page([...LEGEND, outlined(300, MAGENTA, MAGENTA_TINT), ...tintVotes(4), ...voters(1, SUPPLY, 300, 0, true), ...outlineVotes,
      pale, ...voters(1, RETURN, 450)]));
    expect(groupClass(four, MAGENTA_TINT, 1.5)).toEqual({ class: "HW-R", source: "label" });
    expect(groupClass(four, MAGENTA_PALE)).toEqual({ class: null, source: null });
    expect(groupClass(four, MAGENTA)).toEqual({ class: null, source: null });

    const alone = read(page([...LEGEND, outlined(300, MAGENTA, MAGENTA_TINT), ...outlineVotes]));
    expect(groupClass(alone, MAGENTA)).toEqual({ class: null, source: null });
    expect(totals(alone)).toEqual([]);
  });

  it("keeps the outline « à revoir » when the votes of its family, together, fall under 80 %", () => {
    // A third colour of the family, drawn elsewhere, has 2 votes for the supply and 1 for the return: it has no
    // class of its own, and 9 votes of 12 (75 %) are for the return.
    const other: Part = { strokes: [line(MAGENTA_PALE, 100, 600, 100 + FIFTEEN_M, 600)] };
    const reading = read(page([...LEGEND, outlined(300, MAGENTA, MAGENTA_TINT), ...tintVotes(5), ...outlineVotes, other,
      ...voters(2, SUPPLY, 600), ...voters(1, RETURN, 600, 2)]));
    expect(groupClass(reading, MAGENTA_PALE)).toEqual({ class: null, source: null });
    expect(groupClass(reading, MAGENTA)).toEqual({ class: null, source: null });
    expect(metres(reading, "HW-R")).toBeCloseTo(5, 2);
  });

  it("gives a tint the network of its outline, and an outline that of the colour it is a shade of", () => {
    // The tint is the weakly voted colour (3 for the return, 1 for the supply), its outline the proof (5 votes).
    const tint = read(page([...LEGEND, outlined(300, MAGENTA, MAGENTA_TINT), ...voters(3, RETURN, 300), ...voters(1, SUPPLY, 300, 3), ...voters(5, RETURN, 299, 5)]));
    expect(groupClass(tint, MAGENTA)).toEqual({ class: "HW-R", source: "label" });
    expect(groupClass(tint, MAGENTA_TINT, 1.5)).toEqual({ class: "HW-R", source: "label" });
    expect(totals(tint)).toEqual([{ network: "HW-R", material: "acier", dn: 50, runs: 1, length_m: expect.closeTo(15, 2) }]);

    const MAUVE = "#cc66cc"; // a 20 % shade of MAGENTA_TINT, neither a tint nor a shade of MAGENTA
    const shade = read(page([...LEGEND, outlined(300, MAUVE, MAGENTA_TINT), ...tintVotes(5), ...outlineVotes]));
    expect(groupClass(shade, MAUVE)).toEqual({ class: "HW-R", source: "label" });
    expect(metres(shade, "HW-R")).toBeCloseTo(15, 2);
  });

  it("keeps the outline « à revoir » when a colour of its family is another network by its own votes, however few", () => {
    // The tint has 22 votes for the return, a paler tint drawn elsewhere 2 for the supply, the outline 3 and 1 on a
    // second pipe: 25 votes of 28 for the return, yet one outline colour then borders pipes of both networks.
    const tinted = outlined(300, MAGENTA, MAGENTA_TINT, FIFTEEN_M);
    const pale: Part = { strokes: [line(MAGENTA_PALE, 100, 450, 100 + FIFTEEN_M, 450)] };
    const second: Part = { strokes: [line(MAGENTA, 100, 599, 100 + FIFTEEN_M, 599), line(MAGENTA, 100, 601, 100 + FIFTEEN_M, 601)] };
    const reading = read(page([...LEGEND, tinted, ...voters(11, RETURN, 300), ...voters(11, RETURN, 300, 0, true),
      pale, ...voters(2, SUPPLY, 450), second, ...voters(3, RETURN, 599), ...voters(1, SUPPLY, 599, 3)]));
    expect(groupClass(reading, MAGENTA_TINT, 1.5)).toEqual({ class: "HW-R", source: "label" });
    expect(groupClass(reading, MAGENTA_PALE)).toEqual({ class: "HW-S", source: "label" });
    expect(groupClass(reading, MAGENTA)).toEqual({ class: null, source: null });
    expect(metres(reading, "HW-R")).toBeCloseTo(15, 2);
  });

  it("never gives an outline the network of its tint when its own votes name another one, or split evenly", () => {
    // 3 votes for the supply and 1 for the return on the outline, 11 for the return on the tint: 12 votes of 15
    // (80 %) are for the return, which the outline's own votes do not name.
    const tinted = outlined(300, MAGENTA, MAGENTA_TINT, FIFTEEN_M);
    const other = read(page([...LEGEND, tinted, ...voters(11, RETURN, 300), ...voters(3, SUPPLY, 299, 5, true), ...voters(1, RETURN, 299, 8, true)]));
    expect(groupClass(other, MAGENTA_TINT, 1.5)).toEqual({ class: "HW-R", source: "label" });
    expect(groupClass(other, MAGENTA)).toEqual({ class: null, source: null });
    expect(metres(other, "HW-S")).toBe(0);

    // 2 votes each on the outline, 8 for the return on the tint: 10 votes of 12 for the return, no majority of its own.
    // The return's labels come first, so that it leads the outline's tally: only the majority rule then holds it back.
    const even = read(page([...LEGEND, outlined(300, MAGENTA, MAGENTA_TINT), ...tintVotes(8), ...voters(2, RETURN, 299, 5), ...voters(2, SUPPLY, 299, 7)]));
    expect(groupClass(even, MAGENTA_TINT, 1.5)).toEqual({ class: "HW-R", source: "label" });
    expect(groupClass(even, MAGENTA)).toEqual({ class: null, source: null });
    expect(metres(even, "HW-R")).toBeCloseTo(5, 2);
  });

  it("never classifies by its family a group with a single vote, or none", () => {
    const single = read(page([...LEGEND, outlined(300, MAGENTA, MAGENTA_TINT), ...tintVotes(5), ...voters(1, RETURN, 299, 5)]));
    expect(groupClass(single, MAGENTA)).toEqual({ class: null, source: null });
    const none = read(page([...LEGEND, outlined(300, MAGENTA, MAGENTA_TINT), ...tintVotes(5)]));
    expect(groupClass(none, MAGENTA)).toEqual({ class: null, source: null });
    expect(metres(none, "HW-R")).toBeCloseTo(5, 2);
  });

  it("takes neither another width of the same colour nor an unrelated colour for a tint", () => {
    // The band's fill is drawn in the outline's own colour, thicker: it votes for itself, not for the outline.
    const sameColour = read(page([...LEGEND, outlined(300, MAGENTA, MAGENTA, FIVE_M, { tint: 1.5 }), ...tintVotes(5), ...outlineVotes]));
    expect(groupClass(sameColour, MAGENTA, 1.5)).toEqual({ class: "HW-R", source: "label" });
    expect(groupClass(sameColour, MAGENTA)).toEqual({ class: null, source: null });

    const unrelated = read(page([...LEGEND, outlined(300, MAGENTA, GREEN), ...tintVotes(5), ...outlineVotes]));
    expect(groupClass(unrelated, GREEN, 1.5)).toEqual({ class: "HW-R", source: "label" });
    expect(groupClass(unrelated, MAGENTA)).toEqual({ class: null, source: null });
  });

  it("never makes a near-white tint a network, whatever its family", () => {
    const ROSE = "#c0a0a0", ROSE_NEAR_WHITE = "#f2ecec"; // an 80 % tint of ROSE, near-white
    expect(isNearWhite(ROSE_NEAR_WHITE) && !isNearWhite(ROSE) && !isGrey(ROSE)).toBe(true);
    const pale: Part = { strokes: [line(ROSE_NEAR_WHITE, 100, 600, 100 + FIFTEEN_M, 600)] };
    const reading = read(page([...LEGEND, { strokes: [line(ROSE, 100, 300, 100 + FIFTEEN_M, 300)] }, ...voters(5, RETURN, 300),
      pale, ...voters(3, RETURN, 600), ...voters(1, SUPPLY, 600, 4)]));
    expect(groupClass(reading, ROSE)).toEqual({ class: "HW-R", source: "label" });
    expect(groupClass(reading, ROSE_NEAR_WHITE)).toEqual({ class: null, source: null });
    expect(metres(reading, "HW-R")).toBeCloseTo(15, 2);
  });
});

// Label votes at a leader's tip (TI-760, written before the fix; on two development plans, the reading of PR 842
// lost two true chilled water networks and three exact directions this way):
// - a label printed beside a dark symbol (a smoke vent's square, its edges drawn one by one) whose edges start in its
//   box: they are traced as leaders too and end on the square's other edges at 0 pt, as near as the label's own
//   black leader on its pipe; the vote goes to the square, read first, and is dropped (a dark stroke takes none);
// - a pipe drawn stroke over stroke (an outline and its fill, here at an elbow): the vote goes to the stroke read
//   first, so the other one, as near, never takes the network its labels name.
// And the limits of the fix, pinned (independent review of the fix): the symbol nearer than the label's leader keeps
// the label (a farther trace never takes it over); a black leader ending on a dark pipe keeps its label off a
// lighter pipe another of its legs reaches as near; a pale tint of the band never takes a vote it does not land on (no tint
// inherits a network before the client says what tints mean); a stroke of another family crossing at the tip leaves
// the vote to the stroke landed on alone.
describe("label votes at a leader's tip (TI-760)", () => {
  const VENT = "#1a5c1a"; // dark (lightness 0.23), no shade of a legend colour
  const LABEL = "CHW-S - acier DN 50";

  /** A 20 × 14 pt square left of a label at (x, y), each edge its own stroke; its right corners lie in the label's box. */
  function vent(x: number, y: number): Part {
    const left = x - 26, right = x - 6, top = y - 10, bottom = y + 4;
    return { strokes: [line(VENT, right, top, left, top), line(VENT, left, top, left, bottom), line(VENT, right, bottom, left, bottom),
      line(VENT, right, top, right, bottom)] };
  }

  it("gives a label printed beside a dark symbol its vote for the pipe its leader ends on as near, not farther", () => {
    const pipe: Part = { strokes: [line(MAGENTA, 100, 300, 100 + FIVE_M, 300)] };
    // The second leader ends 0.05 pt off the pipe (a plot's rounding), the square's edges on each other at 0 pt.
    const reading = read(page([...LEGEND, pipe, leaderLabel(LABEL, 120, 262, { x: 130, y: 300 }), vent(240, 262),
      leaderLabel(LABEL, 240, 262, { x: 250, y: 300.05 })]));
    expect(classOf(reading, MAGENTA)).toEqual({ class: "CHW-S", source: "label", candidates: [] });
    expect(totals(reading)).toEqual([{ network: "CHW-S", material: "acier", dn: 50, runs: 1, length_m: expect.closeTo(5, 2) }]);

    // Its leader ends 1 pt off the pipe, the square's edges on each other: the square is nearer and keeps the label.
    const nearer = read(page([...LEGEND, pipe, leaderLabel(LABEL, 120, 262, { x: 130, y: 300 }), vent(240, 262),
      leaderLabel(LABEL, 240, 262, { x: 250, y: 301 })]));
    expect(classOf(nearer, MAGENTA)).toEqual({ class: null, source: null, candidates: [] });
  });

  it("keeps the label of a black leader ending on a dark pipe off a lighter pipe its second leg reaches as near", () => {
    // Each label has a second black leg, from its underline's right end, ending 0.05 pt from a lighter pipe.
    const secondLeg = (x: number): Part => {
      const end = x + text(LABEL, 0, 0).width + 2;
      return { strokes: [line(BLACK, end, 263, end + 10, 280, { width: 0.25 }), line(MAGENTA, end + 10.05, 270, end + 10.05, 290)] };
    };
    const pipe: Part = { strokes: [line(VENT, 100, 300, 100 + FIVE_M, 300)] };
    const reading = read(page([...LEGEND, pipe, leaderLabel(LABEL, 120, 262, { x: 130, y: 300 }), secondLeg(120),
      leaderLabel(LABEL, 300, 262, { x: 310, y: 300 }), secondLeg(300)]));
    expect(classOf(reading, MAGENTA)).toEqual({ class: null, source: null, candidates: [] });
    // Both labels stay anchored on the dark pipe, which the rules then weigh.
    expect(reading.groups.find((entry) => entry.colors.includes(VENT))).toMatchObject({ class: null, labelNetworks: ["CHW-S", "CHW-S"] });
  });

  describe("a pipe drawn stroke over stroke", () => {
    const OUTLINE = "#60d060"; // lightness 0.6: neither dark nor pale, never in a legend
    const FILL = "#b0e8b0"; // 50 % tint of OUTLINE (lightness 0.8, not pale)
    const PALE = "#dff6df"; // 80 % tint of OUTLINE (lightness 0.92): pale, not near-white
    const RETURN = "CHW-R - acier DN 50";

    /**
     * A pipe with two elbows, at (400, 300) and (400, 450), its outline on the three legs; its fill and a pale tint on the
     * vertical leg only, 0.05 pt off its axis (a plot's rounding). At the first elbow the tip lands on the horizontal
     * outline: the fill reaches it only across, by its end.
     */
    function elbows(): Part {
      return { strokes: [line(OUTLINE, 100, 300, 400, 300), line(OUTLINE, 400, 300, 400, 450), line(OUTLINE, 400, 450, 700, 450),
        line(FILL, 400.05, 300, 400.05, 450, { width: 1.5 }), line(PALE, 400.05, 300, 400.05, 450, { width: 2.5 })] };
    }

    function groupClass(reading: VectorPageReading, color: string) {
      const group = reading.groups.find((entry) => entry.layer === null && entry.colors.includes(color));
      return group ? { class: group.class, source: group.source } : null;
    }

    const atElbows = [leaderLabel(RETURN, 300, 262, { x: 400, y: 300 }), leaderLabel(RETURN, 420, 480, { x: 400, y: 450 })];

    it("gives the vote of a leader ending on an elbow to each stroke of the band as near, never to its pale tint", () => {
      const reading = read(page([...LEGEND, elbows(), ...atElbows]));
      expect(groupClass(reading, OUTLINE)).toEqual({ class: "CHW-R", source: "label" });
      expect(groupClass(reading, FILL)).toEqual({ class: "CHW-R", source: "label" });
      expect(groupClass(reading, PALE)).toEqual({ class: null, source: null });
    });

    it("leaves the vote to the stroke landed on alone where a pipe of another colour crosses the tip", () => {
      const crossing: Part = { strokes: [line(MAGENTA, 300, 450, 500, 450)] };
      const reading = read(page([...LEGEND, elbows(), crossing, ...atElbows]));
      expect(groupClass(reading, OUTLINE)).toEqual({ class: "CHW-R", source: "label" });
      expect(groupClass(reading, FILL)).toEqual({ class: null, source: null });
    });
  });
});

describe("a label of a fluid outside the nomenclature whose leader strokes land at a tie on two pipes (TI-704)", () => {
  const FLUID = "E-M. - cuivre DN 16";
  const DRAIN = "EU - PVC DN 40";
  const GREEN = "#40e040"; // never in a legend, neither dark nor pale
  const DARK = "#1a5c1a"; // lightness 0.23
  const FIFTEEN_M = 3 * FIVE_M;
  /** The fluid's own pipe (MAGENTA, in no legend) at y 360, below the drain at y 300. */
  const fluidPipe = (color = MAGENTA): Part => ({ strokes: [line(color, 100, 360, 100 + FIFTEEN_M, 360)] });

  /** `count` labels in columns 75 pt apart from column `from`, 38 pt above the pipe at y, their leaders ending on it. */
  function labels(count: number, str: string, y: number, from = 0): Part[] {
    return Array.from({ length: count }, (_, index) => {
      const x = 100 + 75 * (from + index);
      return leaderLabel(str, x, y - 38, { x: x + 10, y });
    });
  }

  /**
   * A label in `column` (9) between the two pipes: a dark stroke starting in its box (a wall, read first) ends on the drain
   * at `wall`, its leader from the right end of its underline on the fluid's pipe, `off` pt below it; 0 pt each by default.
   */
  function stray({ column = 9, wall = undefined as Point | undefined, off = 0, alone = false, str = FLUID } = {}): Part[] {
    const x = 100 + 75 * column, label = text(str, x, 334), end = x + label.width + 2, to = wall ?? { x: x + 60, y: 300 };
    const leader = [line(BLACK, x - 2, 335, end, 335, { width: 0.25 }), line(BLACK, end, 335, end + 10, 360 + off, { width: 0.25 })];
    return [{ texts: [label], strokes: [line(BLACK, x + 2, 331, to.x, to.y, { width: 0.25 }), ...(alone ? [] : leader)] }];
  }

  /** The legend, the drain (ORANGE, EU by the legend, unless `drain` says otherwise) at y 300, and `parts`. */
  function sheet(parts: readonly Part[], { drain = ORANGE, legend = [] as Part[] } = {}) {
    return read(page([...LEGEND, ...legend, { strokes: [line(drain, 100, 300, 100 + FIFTEEN_M, 300)] }, ...parts]));
  }

  function group(reading: VectorPageReading, color: string) {
    const found = reading.groups.find((entry) => entry.colors.includes(color) && entry.width === 0.5 && entry.layer === null);
    return found ? { class: found.class, source: found.source, proposal: found.proposal ?? null } : null;
  }

  function items(reading: VectorPageReading) {
    return vectorItemRecords(reading, { level: null, zone: null, source: null }).map(({ item }) => [item.designation, item.quantity]);
  }

  const HELD = { class: null, source: "label", proposal: "Rappels à vérifier : eau mitigée · DN 16 · EU" };
  /** Another label of the fluid, its only leader on the fluid's pipe: the evidence a tied label may move there. */
  const SOLE = labels(1, FLUID, 360, 5);

  it("leaves the drain its legend network and holds the fluid's pipe with its label's size, at 80 % of the drain's labels", () => {
    // The fluid's label is read first, left of the drain's: their labels are weighed all the same.
    const reading = sheet([...stray({ column: 0 }), fluidPipe(), ...labels(4, DRAIN, 300, 1), ...labels(1, FLUID, 360, 5)]);
    expect(group(reading, ORANGE)).toEqual({ class: "EU", source: "legend", proposal: null });
    expect(group(reading, MAGENTA)).toEqual({ class: null, source: "label", proposal: "Réseau à rattacher : eau mitigée · DN 16" });
    expect(totals(reading)).toEqual([{ network: "EU", material: "pvc", dn: 40, runs: 1, length_m: expect.closeTo(15, 2) }]);
  });

  it("keeps the first landing read without another label of the fluid holding the fluid's pipe alone", () => {
    expect(group(sheet([fluidPipe(), ...labels(4, DRAIN, 300), ...stray()]), ORANGE)).toEqual(HELD);
  });

  it("keeps the first landing read when no label of the same fluid, with its size, holds the fluid's pipe alone", () => {
    const crossing: Part = { strokes: [line(GREEN, 485.05, 340, 485.05, 380)] }; // as near as the other label's tip at plot precision
    for (const evidence of [labels(1, "E-M. - cuivre", 360, 5), labels(1, "XB - cuivre DN 16", 360, 5), [...SOLE, crossing]]) {
      expect(group(sheet([fluidPipe(), ...evidence, ...labels(4, DRAIN, 300), ...stray()]), ORANGE)).toEqual(HELD);
    }
  });

  it("lands on the nearest of the strokes as near, though read second", () => {
    const reading = sheet([fluidPipe(), ...labels(4, DRAIN, 300), ...stray({ wall: { x: 835, y: 300.05 } })]);
    expect(group(reading, ORANGE)).toEqual({ class: "EU", source: "legend", proposal: null });
    expect(group(reading, MAGENTA)).toEqual({ class: null, source: "label", proposal: "Réseau à rattacher : eau mitigée · DN 16" });
  });

  it("keeps the first landing read under that agreement: three drain labels, or four of another network, against the stray one", () => {
    expect(group(sheet([fluidPipe(), ...SOLE, ...labels(3, DRAIN, 300), ...stray()]), ORANGE)).toEqual(HELD);
    expect(group(sheet([fluidPipe(), ...SOLE, ...labels(4, "EF - cuivre DN 22", 300), ...stray()]), ORANGE))
      .toEqual({ ...HELD, proposal: "Rappels à vérifier : eau mitigée · DN 16 · EF · EU" });
    // Nor with four drain labels and one of another network (4 of 6), nor without any label on the drain.
    expect(group(sheet([fluidPipe(), ...SOLE, ...labels(4, DRAIN, 300), ...labels(1, "EF - cuivre DN 22", 300, 4), ...stray()]), ORANGE))
      .toEqual({ ...HELD, proposal: "Rappels à vérifier : eau mitigée · DN 16 · EU · EF" });
    expect(group(sheet([fluidPipe(), ...SOLE, ...stray()]), ORANGE)).toEqual(HELD);
  });

  it.each([
    { pipe: "named by the legend", color: BLUE, legend: [] as Part[] },
    { pipe: "shared by two legend rows", color: RED, legend: [legendRow("ECS", 2, [RED]), legendRow("CS", 3, [RED])] },
    { pipe: "held by its legend row", color: BLUE_TINT, legend: [legendRow("EF", 2, [BLUE_TINT]), { texts: [text("À déposer", 120, 108, 8)] }] },
  ])("keeps the first landing read when the fluid's pipe beside is $pipe", ({ color, legend }) => {
    expect(group(sheet([fluidPipe(color), ...SOLE, ...labels(4, DRAIN, 300), ...stray()], { legend }), ORANGE)).toEqual(HELD);
  });

  describe("a second stroke of the fluid's band, 2 pt below its pipe, one cold water label on it", () => {
    const outline = (from: number) => ({ strokes: [line(MAGENTA, from, 362, 100 + FIFTEEN_M, 362, { width: 0.3 })] });
    const thin = (reading: VectorPageReading) => reading.groups.find((entry) => entry.colors.includes(MAGENTA) && entry.width === 0.3)?.class;

    it("moves the label there when the other label of the fluid already holds that stroke: it holds nothing new", () => {
      const reading = sheet([fluidPipe(), outline(100), ...SOLE, ...labels(1, "EF - cuivre DN 22", 362, 2), ...labels(4, DRAIN, 300), ...stray()]);
      expect(group(reading, ORANGE)).toEqual({ class: "EU", source: "legend", proposal: null });
      expect(thin(reading)).toBeNull();
    });

    it("keeps the first landing read when no other label of the fluid holds that stroke", () => {
      const reading = sheet([fluidPipe(), outline(800), ...SOLE, ...labels(1, "EF - cuivre DN 22", 362, 11), ...labels(4, DRAIN, 300), ...stray()]);
      expect(group(reading, ORANGE)).toEqual(HELD);
    });
  });

  it("keeps the first landing read when a third stroke from the label's box lands as near on a second pipe no keyword names", () => {
    const green: Part = { strokes: [line(GREEN, 100, 420, 100 + FIFTEEN_M, 420), line(BLACK, 795, 334, 795, 420, { width: 0.25 })] };
    expect(group(sheet([fluidPipe(), ...SOLE, green, ...labels(4, DRAIN, 300), ...stray()]), ORANGE)).toEqual(HELD);
  });

  it("keeps the first landing read when its strokes land at a tie on two pipes of the fluid's one style", () => {
    // Reviewer's third case: the leader ends on the fluid's pipe, a third stroke on another pipe of its style 70 pt below.
    const second: Part = { strokes: [line(MAGENTA, 100, 430, 100 + FIFTEEN_M, 430), line(BLACK, 795, 334, 795, 430, { width: 0.25 })] };
    expect(group(sheet([fluidPipe(), second, ...SOLE, ...labels(4, DRAIN, 300), ...stray()]), ORANGE)).toEqual(HELD);
  });

  it("keeps the first landing read when another pipe crosses the fluid's pipe at the leader's tip", () => {
    const x = 100 + 75 * 9 + text(FLUID, 0, 0).width + 12;
    // At the tip, and 0.05 pt off it: the fluid's pipe is the landing, the crossing as near at plot precision.
    for (const offset of [0, 0.05]) {
      const crossing: Part = { strokes: [line(GREEN, x + offset, 340, x + offset, 380)] };
      expect(group(sheet([fluidPipe(), ...SOLE, crossing, ...labels(4, DRAIN, 300), ...stray()]), ORANGE)).toEqual(HELD);
    }
  });

  it("weighs the strokes landing as near at plot precision: 0.05 pt off is a tie, 1 pt off leaves the label to the drain", () => {
    expect(group(sheet([fluidPipe(), ...SOLE, ...labels(4, DRAIN, 300), ...stray({ off: 0.05 })]), ORANGE)).toEqual({ class: "EU", source: "legend", proposal: null });
    expect(group(sheet([fluidPipe(), ...SOLE, ...labels(4, DRAIN, 300), ...stray({ off: 1 })]), ORANGE)).toEqual(HELD);
  });

  it("reads strokes landing at a tie 3 pt off both pipes, beyond a band at the tip, as no landing", () => {
    const reading = sheet([fluidPipe(), ...labels(4, DRAIN, 300), ...stray({ wall: { x: 760, y: 297 }, off: 3 })]);
    expect(group(reading, ORANGE)).toEqual({ class: "EU", source: "legend", proposal: null });
    expect(group(reading, MAGENTA)).toEqual({ class: null, source: null, proposal: null });
  });

  it("holds a dark pipe no keyword names, its labels whatever, when the wall lands on it at the tie", () => {
    expect(group(sheet([fluidPipe(), ...SOLE, ...labels(4, DRAIN, 300), ...stray()], { drain: DARK }), DARK))
      .toEqual({ ...HELD, proposal: "Rappels à vérifier : eau mitigée · DN 16 · EU" });
  });

  it("holds the drain a fluid's label reaches alone, without a tie, whatever its own labels", () => {
    const reading = sheet([fluidPipe(), ...SOLE, ...labels(4, DRAIN, 300), ...stray({ alone: true })]);
    expect(group(reading, ORANGE)).toEqual(HELD);
    expect(group(reading, MAGENTA)).toEqual({ class: null, source: "label", proposal: "Réseau à rattacher : eau mitigée · DN 16" });
  });

  it("reads a superposed label of the fluid as reaching no band", () => {
    const superposed: Part = { texts: [text(FLUID, 775, 262), text("EF - cuivre DN 22", 776, 262.5)],
      strokes: [line(BLACK, 773, 263, 785, 300, { width: 0.25 }), line(BLACK, 773, 263, 850, 263, { width: 0.25 })] };
    expect(group(sheet([...labels(4, DRAIN, 300), superposed]), ORANGE)).toEqual({ class: "EU", source: "legend", proposal: null });
  });

  it("leaves a network label landing at a tie on its first landing read", () => {
    const reading = sheet([fluidPipe(), ...SOLE, ...labels(4, DRAIN, 300), ...stray({ str: DRAIN })]);
    expect(reading.groups.find((entry) => entry.colors.includes(MAGENTA))?.labelNetworks).toBeUndefined();
  });

  describe("an insulated cold water pipe beside the fluid's pipe", () => {
    // Axis, bore walls 4 pt and jacket 8 pt off it, at y 300; its labels end on the upper bore wall.
    const rails: Part = { strokes: [[-8, 0.22], [-4, 0.35], [0, 0.45], [4, 0.35], [8, 0.22]]
      .map(([offset, width]) => line(BLUE, 100, 300 + offset, 700, 300 + offset, { width })) };
    const below = leaderLabel(FLUID, 625, 398, { x: 635, y: 360 }); // the fluid's own label, from below its pipe
    const runs = (parts: readonly Part[]) => read(page([...LEGEND, rails, fluidPipe(), below, ...labels(4, "EF - cuivre DN 22", 296), ...parts]))
      .networks!.totals.map(({ network, dn, runs, length_pt }) => [network, dn, runs, length_pt]);

    it("reads it as one when the wall of the fluid's label lands on a rail its own labels do not mark", () => {
      expect(runs(stray({ column: 5, wall: { x: 560, y: 304 } }))).toEqual([["EF", 22, 1, 600]]);
    });

    it("keeps every tip of the fluid's label marking its rails when the tie leaves it on its first landing read", () => {
      // Reviewer's fourth case: the leader, read first, ends on the fluid's pipe; a stroke from the box on the lower bore wall.
      const x = 475, label = text(FLUID, x, 334), end = x + label.width + 2;
      const first: Part = { texts: [label], strokes: [line(BLACK, x - 2, 335, end, 335, { width: 0.25 }),
        line(BLACK, x - 2, 335, x + 5, 360, { width: 0.25 }), line(BLACK, end - 2, 331, end + 20, 304, { width: 0.25 })] };
      expect(runs([first])).toEqual([["EF", null, 4, 2400], ["EF", 22, 1, 600]]);
    });
  });

  // Review of the first fix: one style drawn on two pipes. A label landing on a single stroke is read as before.
  it("leaves unresolved one style drawn as the drain and, 2 pt further on its axis, the fluid's pipe its label names", () => {
    const pipes: Part = { strokes: [line(ORANGE, 100, 300, 400, 300), line(ORANGE, 402, 300, 700, 300)] };
    const reading = read(page([...LEGEND, pipes, ...labels(4, DRAIN, 300), leaderLabel(FLUID, 600, 262, { x: 610, y: 300 })]));
    expect(group(reading, ORANGE)).toEqual(HELD);
    expect(items(reading)).toEqual([]);
  });

  // Review of the second fix: the drain's style also drawn as the fluid's pipe, the wall on a green pipe (first case),
  // or the second landing on a pipe cold water labels name (second case).
  it("measures no drain on the fluid's pipe drawn in the drain's style when the wall lands on another pipe", () => {
    const reading = sheet([{ strokes: [line(ORANGE, 100, 220, 100 + FIFTEEN_M, 220)] }, ...labels(4, DRAIN, 220),
      fluidPipe(GREEN), ...stray({ wall: { x: 835, y: 300 } })]);
    expect(group(reading, GREEN)?.class).toBeNull();
    expect(items(reading)).toEqual(items(sheet([{ strokes: [line(ORANGE, 100, 220, 100 + FIFTEEN_M, 220)] }, ...labels(4, DRAIN, 220),
      fluidPipe(GREEN), ...stray({ wall: { x: 835, y: 300 }, off: 1 })])));
  });

  it("keeps the cold water two labels name on the pipe beside the drain", () => {
    const reading = sheet([fluidPipe(), ...labels(2, "EF - cuivre DN 22", 360, 1), ...labels(4, DRAIN, 300), ...stray()]);
    expect(items(reading)).toContainEqual(["EF cuivre DN 22", 15]);
  });

  describe("one style drawn as the drain and as another pipe, mapped to cold water by the document", () => {
    const pipes: Part = { strokes: [line(ORANGE, 100, 300, 100 + FIFTEEN_M, 300), line(ORANGE, 100, 500, 100 + FIFTEEN_M, 500)] };
    function mapped(parts: readonly Part[]) {
      const extraction = page([...LEGEND, pipes, ...labels(4, DRAIN, 300), ...parts]);
      const id = buildPageModel(extraction).groups.find((entry) => entry.colors.includes(ORANGE) && entry.width === 0.5)!.id;
      return read(extraction, new Map([[id, "EF"]]));
    }

    it("measures each pipe by its own labels when the fluid's label lands on the other pipe alone", () => {
      const reading = mapped(labels(1, FLUID, 500, 5));
      expect(group(reading, ORANGE)?.proposal).toBe(HELD.proposal);
      expect(items(reading)).toEqual([["EU PVC DN 40", 15], ["EF cuivre DN 16", 15]]);
    });

    it("gives the drain no size of the fluid's label landing on it alone", () => {
      const reading = mapped([leaderLabel(FLUID, 775, 262, { x: 785, y: 300 })]);
      expect(group(reading, ORANGE)?.proposal).toBe(HELD.proposal);
      expect(items(reading)).toEqual([]);
    });

    it("reads the drain as without the fluid's label when its leader strokes land at a tie on it and on the fluid's pipe", () => {
      const reading = mapped([fluidPipe(), ...SOLE, ...stray()]);
      expect(group(reading, MAGENTA)).toEqual({ class: null, source: "label", proposal: "Réseau à rattacher : eau mitigée · DN 16" });
      expect(items(reading)).toEqual(items(mapped([fluidPipe(), ...SOLE])));
      expect(items(reading).map(([designation]) => designation)).not.toContain("EF cuivre DN 16");
    });
  });

  it("maps the moved label's size with the correspondence of the fluid's pipe", () => {
    // The drain, and the fluid's style drawn twice: its own label on the left pipe, the moved one, another size, on the right one.
    const pipes: Part = { strokes: [line(ORANGE, 100, 300, 100 + FIFTEEN_M, 300), line(MAGENTA, 100, 360, 400, 360), line(MAGENTA, 500, 360, 100 + FIFTEEN_M, 360)] };
    const extraction = page([...LEGEND, pipes, ...labels(1, FLUID, 360, 1), ...labels(4, DRAIN, 300), ...stray({ str: "E-M. - cuivre DN 20" })]);
    const id = buildPageModel(extraction).groups.find((entry) => entry.colors.includes(MAGENTA))!.id;
    expect(items(read(extraction, new Map([[id, "EF"]])))).toEqual([["EU PVC DN 40", 15], ["EF cuivre DN 20", 7.94], ["EF cuivre DN 16", 5.29]]);
  });
});

describe("a network drawn in grey, its symbols in colour (relecture 1699)", () => {
  const layers = [{ id: "1", name: "PLB_EP" }], GREY_INK = "#808080", RED_INK = "#ff0000";
  const pipes = [line(GREY_INK, 100, 300, 700, 300, { layer: "1" }), line(GREY_INK, 400, 300, 400, 600, { layer: "1" })];
  const size = text("EP Ø100", 300, 294);
  const drains = [0, 1, 2, 3, 4].flatMap((k) => {
    const x = 210 + 60 * k;
    return [line(RED_INK, x, 330, x + 12, 330, { layer: "1" }), line(RED_INK, x + 12, 330, x + 12, 342, { layer: "1" }),
      line(RED_INK, x + 12, 342, x, 342, { layer: "1" }), line(RED_INK, x, 342, x, 330, { layer: "1" })];
  });
  it("counts the grey pipe when the layer's coloured ink is only symbols", () => {
    const reading = read(page([{ strokes: [...pipes, ...drains], texts: [size] }], layers));
    expect(metres(reading, "EP")).toBeGreaterThan(15.8);
  });
  it("leaves the grey network out behind a coloured one drawn piece by piece", () => {
    const pieces = (step: number, long: number) => Array.from({ length: Math.floor(600 / step) }, (_, k) => line(RED_INK, 100 + step * k, 400, 100 + step * k + long, 400, { layer: "1" }));
    for (const drawn of [pieces(10, 10), pieces(16, 12)]) expect(metres(read(page([{ strokes: [...pipes.slice(0, 1), ...drawn], texts: [size] }], layers)), "EP")).toBeCloseTo(10.5, 0);
  });
  it("counts the grey pipe when the rest of the coloured ink is the leaders of its labels", () => {
    const labels = [150, 270, 390, 510].map((x) => text("EP Ø100", x + 40, 240)), leaders = [150, 270, 390, 510].map((x) => line(RED_INK, x, 300, x + 40, 244, { layer: "1" }));
    expect(metres(read(page([{ strokes: [...pipes.slice(0, 1), ...leaders], texts: labels }], layers)), "EP")).toBeGreaterThan(10.5);
  });
});
