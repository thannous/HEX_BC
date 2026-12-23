import { DIAMETER_FAMILIES, DIAMETER_TABLE, type DiameterFamily } from "@/lib/takeoff/diameters";
import type { SizeNotation } from "@/lib/takeoff/vectors/vocabulary";

// The sizes of the tubes no label sizes. Pipes come in series (copper 15, 18, 22…, steel 21.3, 26.9, 33.7…): the widths a
// pen draws tell which series it follows, even where a printer's grid rounds each of them to the next step.

/** The width of a tube and its length, in millimetres. */
export type DrawnWidth = { width: number; length: number };
export type DrawnSize = { dn: number; outer: number; notation: SizeNotation };

const seriesOf = (family: DiameterFamily): DrawnSize[] => {
  const nominal = DIAMETER_FAMILIES[family].plan_label === "nominal_dn";
  return DIAMETER_TABLE.filter((entry) => entry.family === family && (!nominal || entry.nominal_dn !== null))
    .map((entry) => (nominal ? { dn: entry.nominal_dn as number, outer: entry.od_mm, notation: "DN" } : { dn: Math.round(entry.od_mm), outer: entry.od_mm, notation: "Ø" }));
};

const DRAINS: readonly DiameterFamily[] = ["pvc", "fonte-smu", "inox-evacuation"];
const DRINKING: readonly DiameterFamily[] = ["cuivre", "pvc", "multicouche", "acier"];
/** The series each network is built with, the most usual first: it wins a tie. */
const SERIES: Readonly<Record<string, readonly DiameterFamily[]>> = {
  EUV: DRAINS, EUG: DRAINS, EUH: DRAINS, EUR: ["acier", "pvc", "pehd"], EP: DRAINS, VP: DRAINS, COND: DRAINS, EF: DRINKING, EFA: DRINKING, ECS: DRINKING, GAZ: ["acier", "cuivre", "pehd"],
};
const ANY: readonly DiameterFamily[] = ["acier", "cuivre", "per", "multicouche", "pvc"];

/** A stroke of another drawing: any width, seldom. */
const STRAY = 1 / 320;
/** Tubes that make a size of the pen: several, or a long one. */
const SUPPORT = { count: 3, length_mm: 1500 } as const;
const ROUNDS = 40;

/** How well a series explains some widths: each size takes its share of them, spread over the drawing's own rounding. */
function fit(widths: readonly DrawnWidth[], sizes: readonly DrawnSize[], slack: number) {
  const near = widths.map(({ width }) => sizes.flatMap(({ outer }, id) => { const p = (1 - Math.abs(width - outer) / slack) / slack; return p > 0 ? [{ id, p }] : []; }));
  let shares = sizes.map(() => 1 / (sizes.length + 1)), stray = 1 / (sizes.length + 1), score = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    const taken = sizes.map(() => 0);
    let strays = 0;
    score = 0;
    for (const options of near) {
      const total = options.reduce((sum, { id, p }) => sum + p * shares[id], stray * STRAY);
      score += Math.log(total);
      strays += (stray * STRAY) / total;
      for (const { id, p } of options) taken[id] += (p * shares[id]) / total;
    }
    shares = taken.map((count) => count / widths.length);
    stray = Math.max(strays / widths.length, 1e-6);
  }
  const lengths = sizes.map(() => 0);
  near.forEach((options, id) => {
    const best = options.reduce<{ id: number; p: number } | null>((top, option) => (!top || option.p * shares[option.id] > top.p * shares[top.id] ? option : top), null);
    if (best) lengths[best.id] += widths[id].length;
  });
  const kept = sizes.filter((_, id) => shares[id] * widths.length >= SUPPORT.count || lengths[id] >= SUPPORT.length_mm);
  // Each size more explains any widths a little better.
  return { sizes: kept, score: score - (kept.length * Math.log(widths.length)) / 2 };
}

/** The sizes a pen draws, from the widths of its tubes. `slack`: how far the drawing rounds a width. */
export function sizesDrawn(widths: readonly DrawnWidth[], slack: number, network: string | null): DrawnSize[] {
  const families = (network && SERIES[network]) || ANY;
  const found: DrawnSize[] = [];
  let left = widths;
  // The mains are of another series than the branches: once the first one is known, the widths it leaves may follow another.
  for (let pass = 0; pass < 2 && left.length; pass += 1) {
    const best = families.map((family) => fit(left, seriesOf(family), slack)).reduce((a, b) => (b.score > a.score + 1 ? b : a));
    if (!best.sizes.length) break;
    found.push(...best.sizes);
    left = left.filter(({ width }) => found.every(({ outer }) => Math.abs(width - outer) > slack));
  }
  return found;
}
