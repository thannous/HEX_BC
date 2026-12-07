import { intersection } from "polyclip-ts";
import { ringArea } from "./vectors/geometry";
import type { MeasurementShape, XY } from "./measurement-shapes";

type Rectangle = { width: number; height: number };
const positive = (v: number) => Number.isFinite(v) && v > 0;
const EPS = 1e-8;
const areaOf = (rings: XY[][]) =>
  rings.reduce((sum, ring, i) => sum + (i ? -1 : 1) * ringArea(ring.flat(), 0, ring.length), 0);
function limits(polygons: XY[][][]) {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const polygon of polygons)
    for (const [x, y] of polygon[0]) {
      x0 = Math.min(x, x0);
      x1 = Math.max(x, x1);
      y0 = Math.min(y, y0);
      y1 = Math.max(y, y1);
    }
  if (!(x1 > x0 && y1 > y0)) throw new Error("Choisissez une surface fermée.");
  return { x0, y0, x1, y1 };
}

/** Fixed straight lay; only rectangular remnants outside the cut's bounding rectangle return to stock. */
export function tileOrder(shape: MeasurementShape, tile: Rectangle, perPack: number, rotate = false) {
  const { width: w, height: h } = tile,
    box = limits(shape.polygons);
  if (![w, h].every(positive) || !Number.isSafeInteger(perPack) || perPack < 1)
    throw new Error("Précisez le format et le nombre de carreaux par boîte.");
  const nx = Math.ceil((box.x1 - box.x0) / w - EPS),
    ny = Math.ceil((box.y1 - box.y0) / h - EPS);
  if (nx * ny > 30000)
    throw new Error("Le calepinage dépasse 30 000 mailles. Sélectionnez une zone plus petite.");
  const cuts: Rectangle[] = [];
  let area = 0;
  for (let col = 0; col < nx; col++)
    for (let row = 0; row < ny; row++) {
      const x = box.x0 + col * w,
        y = box.y0 + row * h;
      const clip: XY[][] = [
        [
          [x, y],
          [x + w, y],
          [x + w, y + h],
          [x, y + h],
        ],
      ];
      for (const piece of intersection(shape.polygons, clip)) {
        const part = areaOf(piece);
        if (part < EPS) continue;
        const b = limits([piece]);
        cuts.push({ width: b.x1 - b.x0, height: b.y1 - b.y0 });
        area += part;
      }
    }
  cuts.sort((a, b) => b.width * b.height - a.width * a.height);
  const stock: Rectangle[] = [];
  let opened = 0,
    reused = 0;
  for (const cut of cuts) {
    let best = -1,
      bestArea = Infinity,
      turn = false;
    for (const [i, piece] of stock.entries()) {
      const fits = cut.width <= piece.width + EPS && cut.height <= piece.height + EPS;
      if (!fits && !(rotate && cut.height <= piece.width + EPS && cut.width <= piece.height + EPS)) continue;
      if (piece.width * piece.height < bestArea) {
        best = i;
        bestArea = piece.width * piece.height;
        turn = !fits;
      }
    }
    const piece = best < 0 ? tile : stock.splice(best, 1)[0];
    if (best < 0) opened++;
    else reused++;
    const cw = turn ? cut.height : cut.width,
      ch = turn ? cut.width : cut.height;
    for (const remnant of [
      { width: piece.width - cw, height: piece.height },
      { width: cw, height: piece.height - ch },
    ]) {
      if (remnant.width > EPS && remnant.height > EPS) stock.push(remnant);
    }
  }
  return {
    netArea: area,
    cutPieces: cuts.length,
    tiles: opened,
    packs: Math.ceil(opened / perPack),
    reused,
    offcutsM2: stock.reduce((sum, p) => sum + p.width * p.height, 0),
    orderedTiles: Math.ceil(opened / perPack) * perPack,
  };
}

/** Interior intervals of a line, excluding hoppers and cores. */
function spans(polygons: XY[][][], vertical: boolean, at: number): [number, number][] {
  const spans: [number, number][] = [];
  for (const polygon of polygons) {
    const values: number[] = [];
    for (const ring of polygon)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [a, b] = vertical ? ring[i] : [ring[i][1], ring[i][0]],
          [c, d] = vertical ? ring[j] : [ring[j][1], ring[j][0]];
        if (a > at !== c > at) values.push(b + ((d - b) * (at - a)) / (c - a));
      }
    values.sort((a, b) => a - b);
    for (let i = 0; i + 1 < values.length; i += 2)
      if (values[i + 1] - values[i] > EPS) spans.push([values[i], values[i + 1]]);
  }
  return spans;
}

export function ceilingOrder(
  shape: MeasurementShape,
  module: Rectangle,
  mainSpacing: number,
  hangerSpacing: number,
  stockLength: number,
) {
  if (
    ![mainSpacing, hangerSpacing, stockLength, module.width, module.height].every(positive) ||
    Math.abs(mainSpacing / module.width - Math.round(mainSpacing / module.width)) > EPS ||
    mainSpacing + EPS < module.width
  ) {
    throw new Error(
      "L’entraxe des porteurs doit être un multiple de la largeur de dalle. Les portées sont en mètres.",
    );
  }
  let panels = 0;
  let runners = 0,
    hangers = 0,
    mainM = 0,
    crossM = 0,
    crossPieces = 0;
  for (const polygon of shape.polygons) {
    panels += tileOrder({ polygons: [polygon], lines: [] }, module, 1).tiles;
    const box = limits([polygon]),
      previousRunners = runners;
    for (let n = 1, x = box.x0 + module.width; x < box.x1 - EPS; n++, x = box.x0 + n * module.width) {
      const main = n % Math.round(mainSpacing / module.width) === 0;
      for (const [start, end] of spans([polygon], true, x)) {
        const length = end - start;
        if (main) {
          mainM += length;
          runners += Math.ceil(length / stockLength - EPS);
          hangers += Math.ceil(length / hangerSpacing - EPS);
        } else {
          crossM += length;
          crossPieces += Math.ceil(length / module.height - EPS);
        }
      }
    }
    for (let n = 1, y = box.y0 + module.height; y < box.y1 - EPS; n++, y = box.y0 + n * module.height) {
      for (const [start, end] of spans([polygon], false, y)) {
        crossM += end - start;
        crossPieces += Math.ceil((end - start) / mainSpacing - EPS);
      }
    }
    if (runners === previousRunners)
      throw Error(
        "Aucun porteur suspendu ne traverse cette surface. Revoyez le sens de pose ou l’entraxe avant de commander.",
      );
  }
  let perimeterM = 0;
  for (const ring of shape.polygons.flat())
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i],
        q = ring[(i + 1) % ring.length];
      perimeterM += Math.hypot(p[0] - q[0], p[1] - q[1]);
    }
  return {
    panels,
    mainM,
    runners,
    hangers,
    crossM,
    crossPieces,
    perimeterM,
    edgeStock: Math.ceil(perimeterM / stockLength - EPS),
  };
}

/** Average end areas between measured cross sections. Cut and fill are measured separately in every profile. */
export function earthworks(profiles: { station: number; cut: number; fill: number }[]) {
  if (
    profiles.length < 2 ||
    profiles.some(
      (p, i) =>
        ![p.station, p.cut, p.fill].every(Number.isFinite) ||
        p.cut < 0 ||
        p.fill < 0 ||
        (i > 0 && p.station <= profiles[i - 1].station),
    )
  ) {
    throw new Error(
      "Saisissez au moins deux profils par abscisse croissante, avec deux surfaces positives ou nulles.",
    );
  }
  let cut = 0,
    fill = 0;
  for (let i = 1; i < profiles.length; i++) {
    const a = profiles[i - 1],
      b = profiles[i],
      half = (b.station - a.station) / 2;
    cut += (a.cut + b.cut) * half;
    fill += (a.fill + b.fill) * half;
  }
  return { cut, fill, balance: cut - fill };
}

export type DoorSchedule = { mark: string; leaves: 1 | 2; hardware: string };
export function doorTakeoff(
  marks: string[],
  schedule: DoorSchedule[],
  hardware: Record<string, { part: string; perOpening: number; perLeaf: number }[]>,
) {
  const byMark = new Map<string, DoorSchedule[]>(),
    norm = (s: string) => s.trim().normalize("NFC").toLocaleUpperCase("fr");
  for (const entry of schedule) {
    const key = norm(entry.mark);
    byMark.set(key, [...(byMark.get(key) ?? []), entry]);
  }
  const parts = new Map<string, number>(),
    review: string[] = [];
  let leaves = 0;
  for (const mark of marks) {
    const rows = byMark.get(norm(mark)) ?? [];
    if (rows.length !== 1) {
      review.push(mark + " · désignation absente ou ambiguë");
      continue;
    }
    const entry = rows[0];
    leaves += entry.leaves;
    const set = hardware[entry.hardware];
    if (!set?.length) {
      review.push(mark + " · ensemble de quincaillerie inconnu");
      continue;
    }
    for (const item of set) {
      if (
        !item.part.trim() ||
        ![item.perOpening, item.perLeaf].every((n) => Number.isSafeInteger(n) && n >= 0)
      )
        throw new Error("Quantité de quincaillerie invalide.");
      parts.set(item.part, (parts.get(item.part) ?? 0) + item.perOpening + entry.leaves * item.perLeaf);
    }
  }
  return {
    openings: marks.length,
    leaves,
    parts: [...parts].map(([part, quantity]) => ({ part, quantity })),
    review,
  };
}
