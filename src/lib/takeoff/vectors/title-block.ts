import { boxContains, segmentLength, textCentre, type Box, type Segment } from "@/lib/takeoff/vectors/geometry";
import { readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";

// The title block of a sheet: the box by one of its edges whose cells hold the scale, the date, the index, who drew it. Its
// frame is often drawn in the pen of a network, and so were counted, on one road plan, more metres than the sheet has pipes.
// Its box is closed by four lines, in one path or in four strokes; no pipe goes through it.

/** What the cells of a title block print, one entry for each thing said. */
const CELLS = [/^(?:[ée]ch(?:elle)?\b\.?|scale\b)/i, /^dates?\b/i, /^(?:ind(?:ice)?s?|r[ée]visions?)\b/i, /^(?:dessin[ée]|dress[ée]|[ée]tabli|v[ée]rifi[ée]|contr[ôo]l[ée]|approuv[ée])/i, /^modifi(?:cation|[ée])/i,
  /^(?:n[°ºo]|num[ée]ro)\s*(?:de |du |d.)?(?:plan|affaire|dossier)\b/i, /^phases?\b/i, /^formats?\b/i, /^(?:affaire|dossier|projet|objet)\b/i, /^(?:ma[îi]tre|ma[îi]trise)\s+d/i] as const;
/** How many of them make a title block. */
const SAID = 3;
/** The share of the sheet it takes at most, and how near an edge it stands, over the side of the sheet. */
const AREA_MAX = 0.25, EDGE = 0.03;
/** Its lines are this long at least (pt), and meet within this at its corners. */
const LINE_MIN_PT = 60, CORNER_PT = 3;

type Line = { at: number; from: number; to: number };

/** The title blocks of a page: the largest box around each group of cells. `isPipe`: the strokes of the networks. */
export function titleBlocks(model: PageModel, isPipe: (id: number) => boolean): Box[] {
  const { texts, width, height } = model.extraction;
  const said = texts.flatMap((text) => { const cell = CELLS.findIndex((words) => words.test(text.str.trim())); return cell < 0 ? [] : [{ cell, at: textCentre(text) }]; });
  if (new Set(said.map(({ cell }) => cell)).size < SAID) return [];
  // The level lines by where they start and end, the plumb ones by where they stand.
  const at = readStrokes(model), level = new Map<string, Line[]>(), plumb = new Map<number, Line[]>();
  const place = <K>(lines: Map<K, Line[]>, key: K, line: Line) => { const known = lines.get(key); if (known) known.push(line); else lines.set(key, [line]); };
  for (let id = 0; id < model.segmentGroup.length; id += 1) {
    const { x0, y0, x1, y1 } = at(id);
    if (Math.abs(x1 - x0) >= LINE_MIN_PT && Math.abs(y1 - y0) <= 0.5) place(level, `${Math.round(Math.min(x0, x1) / CORNER_PT)}|${Math.round(Math.max(x0, x1) / CORNER_PT)}`, { at: y0, from: Math.min(x0, x1), to: Math.max(x0, x1) });
    else if (Math.abs(y1 - y0) > 1 && Math.abs(x1 - x0) <= 0.5) place(plumb, Math.round(x0 / CORNER_PT), { at: x0, from: Math.min(y0, y1), to: Math.max(y0, y1) });
  }
  /** The stretches the plumb lines of one abscissa cover. */
  const sides = (x: number) => {
    const key = Math.round(x / CORNER_PT), lines = [key - 1, key, key + 1].flatMap((one) => plumb.get(one) ?? []).filter((line) => Math.abs(line.at - x) <= CORNER_PT).sort((one, two) => one.from - two.from);
    return lines.reduce<Array<[number, number]>>((found, { from, to }) => {
      const last = found.at(-1);
      if (last && from <= last[1] + CORNER_PT) last[1] = Math.max(last[1], to); else found.push([from, to]);
      return found;
    }, []);
  };
  const nearEdge = ({ x0, y0, x1, y1 }: Box) => Math.min(x0, width - x1) <= EDGE * width || Math.min(y0, height - y1) <= EDGE * height;
  const boxes: Box[] = [];
  for (const rows of level.values()) {
    const [{ from: x0, to: x1 }] = rows;
    if (rows.length < 2) continue;
    for (const [leftTop, leftEnd] of sides(x0)) for (const [rightTop, rightEnd] of sides(x1)) {
      const held = rows.map((row) => row.at).filter((y) => y >= Math.max(leftTop, rightTop) - CORNER_PT && y <= Math.min(leftEnd, rightEnd) + CORNER_PT);
      const box = { x0, y0: Math.min(...held), x1, y1: Math.max(...held) };
      if (!(box.y1 - box.y0 >= LINE_MIN_PT) || (x1 - x0) * (box.y1 - box.y0) > AREA_MAX * width * height || !nearEdge(box)) continue;
      if (new Set(said.filter((one) => boxContains(box, one.at)).map(({ cell }) => cell)).size >= SAID) boxes.push(box);
    }
  }
  const area = (box: Box) => (box.x1 - box.x0) * (box.y1 - box.y0);
  const largest = boxes.sort((one, two) => area(two) - area(one)).filter((box, k, all) => !all.slice(0, k).some((kept) => kept.x0 <= box.x0 + 1 && kept.y0 <= box.y0 + 1 && kept.x1 >= box.x1 - 1 && kept.y1 >= box.y1 - 1));
  return largest.filter((box) => !leaves(model, at, box, isPipe)).map((box) => ({ x0: box.x0 - 1, y0: box.y0 - 1, x1: box.x1 + 1, y1: box.y1 + 1 }));
}

/** Whether a pipe runs from the inside of a box to its outside. */
function leaves(model: PageModel, at: (id: number) => Segment, box: Box, isPipe: (id: number) => boolean) {
  const inner = { x0: box.x0 + CORNER_PT, y0: box.y0 + CORNER_PT, x1: box.x1 - CORNER_PT, y1: box.y1 - CORNER_PT };
  return model.segmentGroup.some((_, id) => {
    const stroke = at(id), ends = [{ x: stroke.x0, y: stroke.y0 }, { x: stroke.x1, y: stroke.y1 }];
    return isPipe(id) && segmentLength(stroke) > CORNER_PT && ends.some((end, k) => boxContains(inner, end) && !boxContains(box, ends[1 - k], CORNER_PT));
  });
}
