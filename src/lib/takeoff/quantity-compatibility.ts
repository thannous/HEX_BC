import { ruleInputsFromDesignation } from "@/lib/takeoff/rules/inputs";
import { findNetworkDiameterEntries } from "@/lib/takeoff/rules/network-diameters";
import { isSquareMetres, requiresEquippedSurface, surfaceLineBasis, type EquippedSurfaceSource } from "@/lib/takeoff/quantity-policy";
import { normalizeTakeoffDpgfUnit } from "@/lib/takeoff/dpgf-unit";
import { readRuleInputs } from "@/lib/takeoff/rules/contracts";

type QuantityLine = EquippedSurfaceSource & {
  description?: string | null;
  quantity: number;
  category?: string | null;
  evidence?: string | null;
  metadata?: Record<string, unknown>;
};

type ParsedLabel = { inputs: ReturnType<typeof ruleInputsFromDesignation>; basis: ReturnType<typeof surfaceLineBasis> };

/** Scoped to one comparison. Only the textual reading is shared. Each line
 * keeps its own quantity, vector metadata and equipped-surface rules. */
export function createQuantityIdentityReader() {
  const readings = new Map<string, ParsedLabel>();
  const units = new Map<string, ReturnType<typeof readUnit>>();
  return (line: QuantityLine) => {
    let unit = units.get(line.unit);
    if (!unit) {
      unit = readUnit(line.unit);
      if (units.size < 64) units.set(line.unit, unit);
    }
    return readIdentity(line, unit, readings);
  };
}

export function quantityIdentity(line: QuantityLine) {
  return readIdentity(line, readUnit(line.unit));
}

function readUnit(unit: string) {
  return { code: normalizeTakeoffDpgfUnit(unit), square: isSquareMetres(unit) };
}

/**
 * Precompute once per line, rather than parsing both designations for every candidate pair. Sizes are read in the
 * series of the network the designation names, as the DN rule reads them (TI-684); a line naming none keeps the
 * material's pressure series, and never meets a line on a network anyway.
 */
function readIdentity(line: QuantityLine, unit: ReturnType<typeof readUnit>, readings?: Map<string, ParsedLabel>) {
  const designation = line.description ? [line.designation, line.description].filter(Boolean).join(" ") : line.designation;
  const key = readings ? JSON.stringify([designation, line.unit, line.category, line.evidence]) : "";
  let parsed = readings?.get(key);
  if (!parsed) {
    parsed = { inputs: ruleInputsFromDesignation({ ...line, designation }), basis: surfaceLineBasis(designation) };
    // Bound the text kept even with distinct evidence on every line.
    if (readings && readings.size < 512 && key.length <= 2048) readings.set(key, parsed);
  }
  // Without an explicit measurement rule, equipped status can only
  // come from the wording, which surfaceLineBasis already reads.
  const basis = (line.equipped_surface || line.rule_results?.length) && requiresEquippedSurface({ ...line, designation })
    ? "equipped" : parsed.basis;
  const { inputs } = parsed;
  const stored = unit.square ? readRuleInputs(line.metadata) : null;
  return { ...inputs, model_quantity: line.quantity, designation,
    unit: unit.code,
    sizes: new Set(inputs.dn === null ? [] : findNetworkDiameterEntries(inputs.dn, inputs.network, inputs.material)
      .map(entry => `${entry.family}:${entry.od_mm}`)),
    basis: stored?.source === "vector" && stored.kind === "surface" && basis !== "equipped" ? "net_floor" : basis };
}
export type QuantityIdentity = ReturnType<typeof quantityIdentity>;

export function haveSameQuantityIdentity(a: QuantityIdentity, b: QuantityIdentity) {
  if (!a.unit || !b.unit || a.unit !== b.unit) return false;
  if (a.kind === "network" || b.kind === "network" || a.kind === "insulation" || b.kind === "insulation") {
    if (a.kind !== b.kind || a.network !== b.network || a.material !== b.material) return false;
    if (a.dn === null || b.dn === null) return a.designation === b.designation;
    if (a.sizes.size === 0) return a.dn === b.dn;
    return [...b.sizes].some(size => a.sizes.has(size));
  }
  return a.basis === null && b.basis === null || a.basis !== null && a.basis === b.basis;
}

/** A lexical similarity never authorizes combining different materials, diameters or surface bases. */
export function haveComparableQuantities(left: QuantityLine, right: QuantityLine) {
  return haveSameQuantityIdentity(quantityIdentity(left), quantityIdentity(right));
}
