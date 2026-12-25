import { DIAMETER_FAMILIES, DIAMETER_TABLE, type DiameterEntry } from "@/lib/takeoff/diameters";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { isRectangularNotation, type PipeLabel } from "@/lib/takeoff/vectors/vocabulary";

// The outer diameter a label's size stands for. A plan prints « DN 100 » for a 110 mm cast iron tube, « DN 54 » for a
// 54 mm press tube and « DN 50 » for the same one at another design office: the table alone cannot tell which. Each way
// of reading a size (a series by its nominal DN, a series by its outer diameter, the printed number itself) is a size
// system; the drawing decides between them, by the pipes its own labels point at (read-tubes.ts).

export type SizeSystem = {
  id: string;
  outerDiameter: (dn: number) => number | null;
  /** The sizes of the series; none for the printed number itself. */
  sizes: ReadonlyArray<{ dn: number; outer: number }>;
};
type SizedLabel = Pick<PipeLabel, "dn" | "notation" | "material">;

export const PRINTED: SizeSystem = { id: "printed", outerDiameter: (dn) => dn, sizes: [] };

function series(id: string, entries: readonly DiameterEntry[], sizeOf: (entry: DiameterEntry) => number | null): SizeSystem | null {
  const outer = new Map<number, number>();
  for (const entry of entries) {
    const size = sizeOf(entry);
    if (size !== null) outer.set(size, entry.od_mm);
  }
  return outer.size ? { id, outerDiameter: (dn) => outer.get(dn) ?? null, sizes: [...outer].map(([dn, od]) => ({ dn, outer: od })) } : null;
}

const SYSTEMS = Object.entries(DIAMETER_FAMILIES).map(([family, info]) => {
  const entries = DIAMETER_TABLE.filter((entry) => entry.family === family);
  return { materials: info.materials, systems: [
    series(`${family}:nominal`, entries, (entry) => entry.nominal_dn),
    // An outer diameter is printed whole: « DN 76 » for 76.1.
    series(`${family}:outer`, entries, (entry) => Math.round(entry.od_mm)),
  ].filter((system) => system !== null) };
});

/** The outer diameters of vitrified clay pipes (EN 295) of normal load, as the KERA.Base catalogue of Steinzeug-Keramo gives them. */
const CLAY = new Map([[100, 131], [125, 159], [150, 186], [200, 242], [250, 299], [300, 355], [350, 417], [400, 486], [500, 581], [600, 687]]);
const CLAY_SYSTEM: SizeSystem = { id: "clay", outerDiameter: (dn) => CLAY.get(dn) ?? null, sizes: [...CLAY].map(([dn, outer]) => ({ dn, outer })) };

/** Concrete, or the strength class that stands for it (« Ø300 135A »); never the end of « Ø60A » nor « 60 A POSER », nor what a pipe goes through (« sous dalle béton »). */
const CONCRETE = /(?<!\b(?:dall(?:e|age)|enrob(?:[eé]e?|age)|voile|mur|poutre|radier|massif|regard|chambre|fourreau)[sx]?\s+(?:(?:en|de)\s+)?)\bb[eé]ton\b|(?<![Øø⌀∅N]\s?)\b(?:60|90|135|165|200)A\b/i;
/** The material of a sewer pipe the nomenclature does not know, by the words of its label. */
export function sewerMaterial({ label, text }: Pick<LabelBlock, "label" | "text">): "clay" | "concrete" | null {
  return label.material !== null ? null : /\bgr[eè]s\b/i.test(text) ? "clay" : CONCRETE.test(text) ? "concrete" : null;
}

/** Every way the plan may mean a size of this label's material; the printed number itself first, for a tie. */
export function sizeSystems(block: Pick<LabelBlock, "label" | "text">): readonly SizeSystem[] {
  if (sewerMaterial(block) === "clay") return [PRINTED, CLAY_SYSTEM];
  const { material } = block.label;
  const own = SYSTEMS.filter(({ materials }) => material !== null && materials.includes(material));
  return [PRINTED, ...(own.length ? own : SYSTEMS).flatMap(({ systems }) => systems)];
}

/** A round pipe's size: an air duct's section is none. */
export function isTubeSize(label: SizedLabel): label is SizedLabel & { dn: number } {
  return label.dn !== null && label.dn > 0 && !isRectangularNotation(label.notation);
}
