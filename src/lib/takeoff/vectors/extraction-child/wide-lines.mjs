// The lines a drawing tool prints as fills: a polyline with a width comes out as filled quadrilaterals, without a stroke.
// Each piece is read along its axis, at its width. A radiator, a manifold or the body of a symbol is a quadrilateral of
// its network's colour too, but it stands alone, where a line goes on.

/** A piece of line: its width (pt), its length at least, in widths, and how much its two ends may differ. */
const PIECE = { thinnest: 0.3, widest: 7, length: 2.5, taper: 0.1, mitre: 1.5 };
/** A line is this many times longer than wide, its pieces put end to end: six radiators of 1 m in a row are not. */
const LINE_LENGTH = 60;
/** A dash is this many widths long at most, and the blank after it as long as itself; after a longer piece, half of it. */
const DASH_LENGTH = 8;
/** The widest blank between two pieces of a line, and how far two pieces that touch may stand apart (pt). */
const BLANK_PT = 36, LONG_BLANK_PT = 20, TOUCH_PT = 0.3;
/** Two pieces are drawn at one width to this share of it, or to the rounding of a thin one (pt). */
const WIDTH_SHARE = 0.15, WIDTH_PT = 0.15;
/** A pen with more pieces than this fills a lawn or a hatch: as dashes of 10 pt it would draw 8 km of pipe at 1/50. */
const PEN_MOST = 50_000;
/** The page is searched by squares of this side, an axis by steps of half of it (pt). */
const CELL = 8, STEP = CELL / 2;

/** The axis and the width of a filled quadrilateral shaped as a piece of line, or null. */
function wideLine(xy, { start, end }) {
  const shut = xy[start] === xy[end - 2] && xy[start + 1] === xy[end - 1];
  if ((end - start) / 2 - (shut ? 1 : 0) !== 4) return null;
  const sides = [0, 1, 2, 3].map((k) => {
    const from = start + 2 * k, to = start + 2 * ((k + 1) % 4), x = xy[to] - xy[from], y = xy[to + 1] - xy[from + 1];
    return { length: Math.hypot(x, y), middle: [xy[from] + x / 2, xy[from + 1] + y / 2], from: [xy[from], xy[from + 1]], to: [xy[to], xy[to + 1]] };
  });
  const [head, tail] = sides[0].length < sides[1].length ? [sides[0], sides[2]] : [sides[1], sides[3]];
  const [x0, y0] = head.middle, [x1, y1] = tail.middle, long = Math.hypot(x1 - x0, y1 - y0);
  // The width is read across the axis: an end cut in a mitre is longer. Its long sides are parallel, its ends slant by 45° at most.
  const across = ({ from, to }) => Math.abs((to[0] - from[0]) * (y1 - y0) - (to[1] - from[1]) * (x1 - x0)) / long;
  const width = (across(head) + across(tail)) / 2;
  if (!(width >= PIECE.thinnest && width <= PIECE.widest) || Math.abs(across(head) - across(tail)) > PIECE.taper * width || Math.max(head.length, tail.length) > PIECE.mitre * width) return null;
  return Math.hypot(x1 - x0, y1 - y0) < PIECE.length * width ? null : { axis: [x0, y0, x1, y1], width: Math.round(width * 10) / 10 };
}

/** How the contour winds around a point: 0 outside it. */
function windingAt(xy, { start, end }, x, y) {
  let turns = 0;
  for (let k = start; k + 1 < end; k += 2) {
    const next = k + 2 < end ? k + 2 : start, y0 = xy[k + 1], y1 = xy[next + 1];
    if ((y0 > y) !== (y1 > y) && x < xy[k] + ((y - y0) * (xy[next] - xy[k])) / (y1 - y0)) turns += y1 > y0 ? 1 : -1;
  }
  return turns;
}

/** Past this many contours in one paint, its holes are not looked for. */
const MOST_CONTOURS = 2000;

/** The pieces of line one paint fills, `even` by the even-odd rule: a hole of it, or contours that cancel, print nothing. */
export function wideLines(xy, subpaths, even) {
  const pieces = new Map();
  for (const sub of subpaths) {
    const line = wideLine(xy, sub);
    if (!line) continue;
    const { axis: [x0, y0, x1, y1], width } = line, ends = [[x0, y0], [x1, y1]].map((end) => end.map((side) => side.toFixed(1)).join()).sort();
    pieces.set(`${ends.join()}:${width}`, { ...line, box: sub.box });
  }
  const printed = ({ axis: [x0, y0, x1, y1] }) => [0.23, 0.48, 0.77].filter((t) => {
    const x = x0 + t * (x1 - x0), y = y0 + t * (y1 - y0);
    let turns = 0;
    for (const sub of subpaths) if (x >= sub.box[0] && x <= sub.box[2] && y >= sub.box[1] && y <= sub.box[3]) turns += windingAt(xy, sub, x, y);
    return (even ? turns % 2 : turns) !== 0;
  }).length > 1;
  return subpaths.length === 1 || subpaths.length > MOST_CONTOURS ? [...pieces.values()] : [...pieces.values()].filter(printed);
}

/** Whether a fill has a hue of its own: walls and backgrounds are filled in black, grey or white, and a tint is pale. */
export function isVivid(color) {
  const rgb = Number.parseInt(color.slice(1), 16), parts = [rgb >> 16, (rgb >> 8) & 255, rgb & 255];
  const max = Math.max(...parts), min = Math.min(...parts);
  return max - min >= 40 && max + min <= 330;
}

const alike = (a, b) => Math.abs(a - b) <= Math.max(WIDTH_PT, WIDTH_SHARE * Math.max(a, b));

/**
 * The pieces that draw lines. The pieces of a line, of one colour, layer and width, touch at an end or follow one another
 * as dashes. A pen that draws its lines with most of its ink draws only lines: its short pieces are read too, a branch or
 * a legend's sample.
 */
export function linesOf(read) {
  const counts = new Map(), named = ({ layer, color }) => `${layer}:${color}`;
  for (const piece of read) counts.set(named(piece), (counts.get(named(piece)) ?? 0) + 1);
  const pieces = read.filter((piece) => counts.get(named(piece)) <= PEN_MOST);
  const pens = new Map(), cells = new Map(), twins = new Set(), parent = pieces.map((_, at) => at);
  const penOf = ({ layer, color }) => {
    const key = `${layer}:${color}`;
    if (!pens.has(key)) pens.set(key, pens.size);
    return pens.get(key);
  };
  const root = (at) => {
    while (parent[at] !== at) at = parent[at] = parent[parent[at]];
    return at;
  };
  const cellOf = (pen, column, row) => (pen * 4096 + column + 1) * 4096 + row + 1;
  const drawn = pieces.map((piece, at) => {
    const { axis: [x0, y0, x1, y1], width } = piece, length = Math.hypot(x1 - x0, y1 - y0), pen = penOf(piece);
    // The same piece printed twice is one length of line.
    const twin = [pen, ...[[x0, y0], [x1, y1]].map((end) => end.map(Math.round).join()).sort()].join(":");
    if (twins.has(twin)) return { pen, length: 0, blank: 0 };
    twins.add(twin);
    for (let step = 0, last, count = Math.ceil(length / STEP); step <= count; step++) {
      const cell = cellOf(pen, Math.floor((x0 + ((x1 - x0) * step) / count) / CELL), Math.floor((y0 + ((y1 - y0) * step) / count) / CELL));
      if (cell === last) continue;
      last = cell;
      const held = cells.get(cell);
      if (held) held.push(at); else cells.set(cell, [at]);
    }
    return { pen, length, blank: length > DASH_LENGTH * width ? Math.min(LONG_BLANK_PT, length / 2) : Math.min(BLANK_PT, length) };
  });
  /** Whether the piece `other` touches the end (x, y) of the piece `at`, or follows it as the next dash, along (ux, uy). */
  const goesOn = (at, other, x, y, ux, uy) => {
    const { axis: [x0, y0, x1, y1], width } = pieces[other], { length } = drawn[other], wide = Math.max(width, pieces[at].width) / 2 + TOUCH_PT;
    const vx = (x1 - x0) / length, vy = (y1 - y0) / length, along = (x - x0) * vx + (y - y0) * vy;
    if (Math.abs((y - y0) * vx - (x - x0) * vy) <= wide && along >= -wide && along <= length + wide) return true;
    if (Math.abs((y0 - y) * ux - (x0 - x) * uy) > wide || Math.abs((y1 - y) * ux - (x1 - x) * uy) > wide) return false;
    const blank = Math.min((x0 - x) * ux + (y0 - y) * uy, (x1 - x) * ux + (y1 - y) * uy);
    return blank >= 0 && blank <= Math.min(drawn[at].blank, drawn[other].blank) + TOUCH_PT;
  };
  pieces.forEach(({ axis: [x0, y0, x1, y1], width }, at) => {
    const { pen, length, blank } = drawn[at], ux = (x1 - x0) / length, uy = (y1 - y0) / length;
    if (length === 0) return;
    // Squares are found by the steps of an axis: a point of it is half a step from one at most.
    const reach = width + TOUCH_PT + STEP / 2;
    for (const [x, y, dx, dy] of [[x0, y0, -ux, -uy], [x1, y1, ux, uy]]) {
      for (let far = 0; far < blank + STEP; far += STEP) {
        const cx = x + dx * far, cy = y + dy * far;
        for (let column = Math.floor((cx - reach) / CELL); column <= Math.floor((cx + reach) / CELL); column++) {
          for (let row = Math.floor((cy - reach) / CELL); row <= Math.floor((cy + reach) / CELL); row++) {
            for (const other of cells.get(cellOf(pen, column, row)) ?? []) {
              if (alike(width, pieces[other].width) && root(other) !== root(at) && goesOn(at, other, x, y, dx, dy)) parent[root(other)] = root(at);
            }
          }
        }
      }
    }
  });
  const lines = new Map();
  drawn.forEach(({ length }, at) => lines.set(root(at), (lines.get(root(at)) ?? 0) + length));
  const inLine = pieces.map(({ width }, at) => lines.get(root(at)) >= LINE_LENGTH * width);
  // The ink of each pen by width, and its part in lines.
  const inks = new Map();
  pieces.forEach(({ width }, at) => {
    const { pen, length } = drawn[at], widths = inks.get(pen) ?? new Map(), ink = widths.get(width) ?? { all: 0, lines: 0 };
    inks.set(pen, widths.set(width, ink));
    ink.all += length;
    if (inLine[at]) ink.lines += length;
  });
  const drawsLines = ({ width }, at) => {
    let all = 0, own = 0;
    for (const [other, ink] of inks.get(drawn[at].pen)) if (alike(width, other)) {
      all += ink.all;
      own += ink.lines;
    }
    return own > all / 2;
  };
  // One pen gives one width to its lines, whichever way the rounding of each piece fell: that of most of its ink.
  const oneWidth = ({ width }, at) => {
    let best = width, most = 0;
    for (const [other, { all }] of inks.get(drawn[at].pen)) if (Math.abs(other - width) <= 0.1 + 1e-9 && (all > most || (all === most && other < best))) { best = other; most = all; }
    return best;
  };
  return pieces.flatMap((piece, at) => (inLine[at] || drawsLines(piece, at) ? [{ ...piece, width: oneWidth(piece, at) }] : []));
}
