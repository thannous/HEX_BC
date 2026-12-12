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

type ParsedLabel = ReturnType<typeof ruleInputsFromDesignation>;

/** Scoped to one comparison. Only the textual reading is shared. Each line
 * keeps its own quantity, vector metadata and equipped-surface rules. */
export function createQuantityIdentityReader() {
  const readings = new Map<string, ParsedLabel>();
  return (line: QuantityLine) => readIdentity(line, readings);
}

export function quantityIdentity(line: QuantityLine) {
  return readIdentity(line);
}

/**
 * Precompute once per line, rather than parsing both designations for every candidate pair. Sizes are read in the
 * series of the network the designation names, as the DN rule reads them (TI-684); a line naming none keeps the
 * material's pressure series, and never meets a line on a network anyway.
 */
function readIdentity(line: QuantityLine, readings?: Map<string, ParsedLabel>) {
  const designation = [line.designation, line.description].filter(Boolean).join(" ");
  const key = readings ? JSON.stringify([designation, line.unit, line.category, line.evidence]) : "";
  let parsed = readings?.get(key);
  if (!parsed) {
    parsed = ruleInputsFromDesignation({ ...line, designation });
    readings?.set(key, parsed);
  }
  const basis = requiresEquippedSurface({ ...line, designation }) ? "equipped" : surfaceLineBasis(designation);
  const stored = readRuleInputs(line.metadata);
  return { ...parsed, model_quantity: line.quantity, designation,
    unit: normalizeTakeoffDpgfUnit(line.unit),
    sizes: new Set(parsed.dn === null ? [] : findNetworkDiameterEntries(parsed.dn, parsed.network, parsed.material)
      .map(entry => `${entry.family}:${entry.od_mm}`)),
    basis: isSquareMetres(line.unit) && stored?.source === "vector" && stored.kind === "surface" && basis !== "equipped" ? "net_floor" : basis };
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
