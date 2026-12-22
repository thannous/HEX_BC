import { DIAMETER_FAMILIES, DIAMETER_TABLE, type DiameterEntry } from "@/lib/takeoff/diameters";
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

const PRINTED: SizeSystem = { id: "printed", outerDiameter: (dn) => dn, sizes: [] };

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

/** Every way the plan may mean a size of this material; the printed number itself first, for a tie. */
export function sizeSystems(material: PipeLabel["material"]): readonly SizeSystem[] {
  const own = SYSTEMS.filter(({ materials }) => material !== null && materials.includes(material));
  return [PRINTED, ...(own.length ? own : SYSTEMS).flatMap(({ systems }) => systems)];
}

/** A round pipe's size: an air duct's section is none. */
export function isTubeSize(label: SizedLabel): label is SizedLabel & { dn: number } {
  return label.dn !== null && label.dn > 0 && !isRectangularNotation(label.notation);
}
