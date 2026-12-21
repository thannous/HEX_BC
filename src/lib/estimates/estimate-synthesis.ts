import { computeInitialDiscountCents, hasActiveLaborSplitPayload } from "@/lib/estimate-calculations";
import { resolveEstimateEngineVersionForDisplay } from "./calc-engine-version";
import { usesSaleCoefficients } from "./engine/capabilities";
import { computeVersionBreakdown } from "./engine/compute";
import { allocateExactByDecimal } from "./engine-v3/allocate";
import { DECIMAL_ONE, DECIMAL_ZERO, decimalFromLiteral, multiply } from "./engine-v3/decimal";
import { normalizeEstimateV3Input } from "./engine-v3/input";
import { estimateLinesInOrder } from "./send-blockers";
import { buildEstimateV3Input, toEstimateV3VersionTotals } from "./v3-persistence";
import type { getEstimateVersionDetails } from "./version-read-server";

type Source = Awaited<ReturnType<typeof getEstimateVersionDetails>>;
type Item = Source["items"][number];
type Share = { roleId: string | null; hours: number; cents: number };
type Allocation = { net: number | null; supplies: number; labor: Share[] };

function v3Costs(source: Source, rates: Map<string, number>) {
  const { version, items } = source;
  const v3 = buildEstimateV3Input({
    version, lines: items, laborRatesById: rates, laborSplitEnabled: source.is_labor_split_enabled === true,
  });
  const result = computeVersionBreakdown({ calcEngineVersion: 3, v3 });
  if (result.warnings.some(w => w.code === "ESTIMATE_V3_LABOR_RATE_MISSING")) return null;
  const totals = toEstimateV3VersionTotals(result);
  if ((Object.keys(totals) as (keyof typeof totals)[]).some(key => totals[key] !== version[key])) return null;

  // Only distribute the engine's rounded cost. Imposed sale prices, discounts
  // and commercial rounding never change the purchase or labor weights.
  const normalized = new Map(normalizeEstimateV3Input(v3).lines.map(line => [line.id, line]));
  const byId = new Map(result.lines.map(line => [line.id, line]));
  return (item: Item): Allocation => {
    const line = byId.get(item.id)!;
    if (line.pricing_status !== "priced") return { net: null, supplies: 0, labor: [] };
    const n = normalized.get(item.id)!;
    const parts = line.labor_split ? [
      { roleId: item.labor_role_atelier_id, hours: Number(line.h_mo_atelier), time: n.hoursAtelierPerUnit,
        rate: n.laborRateAtelierCents, k: n.kMoAtelier },
      { roleId: item.labor_role_chantier_id, hours: Number(line.h_mo_chantier), time: n.hoursChantierPerUnit,
        rate: n.laborRateChantierCents, k: n.kMoChantier },
    ] : [
      { roleId: item.labor_role_id, hours: Number(line.h_mo), time: n.hoursPerUnit, rate: n.laborRateCents, k: n.kMo },
    ];
    const [supplies, ...labor] = allocateExactByDecimal(BigInt(line.cost_ht_cents), [
      { key: "fo", weight: multiply(multiply(n.unitPriceCents, n.foProvision), n.kFo) },
      ...parts.map(({ time, rate, k }, i) => ({
        key: "mo" + i,
        weight: multiply(multiply(time ?? DECIMAL_ZERO, rate ?? DECIMAL_ZERO), multiply(k ?? DECIMAL_ONE, n.majoration)),
      })),
    ]).map(Number);
    return {
      net: line.line_total_ht_cents, supplies,
      labor: parts.map(({ roleId, hours }, i) => ({ roleId, hours, cents: labor[i] })),
    };
  };
}

function legacyCosts(source: Source, rates: Map<string, number>) {
  const { version, items } = source;
  const split = source.is_labor_split_enabled === true;
  const result = computeVersionBreakdown({
    calcEngineVersion: 1, items, marginMultiplier: version.margin_multiplier,
    marginMode: version.margin_mode, marginTiers: source.margin_tiers, globalCoefficient: version.global_coefficient,
    discountMode: version.discount_mode, discountCents: computeInitialDiscountCents(version, items, rates, split, rates, rates),
    vatReverseCharge: version.contractor_role === "subcontractor",
    discountStepsBp: version.discount_steps, taxRateBp: version.tax_rate_bp,
    roundingMode: version.rounding_mode, roundingStepCents: version.rounding_step_cents,
    isLaborSplitEnabled: split, laborRateById: rates, laborRateAtelierById: rates, laborRateChantierById: rates,
  });
  if (result.totals.isCapped || result.totals.saleTotalCents !== version.total_ht_cents) return null;
  return (item: Item): Allocation => {
    const line = result.lineById.get(item.id)!;
    const parts = split && hasActiveLaborSplitPayload(item) ? [
      { roleId: item.labor_role_atelier_id, hours: item.h_mo_atelier ?? 0, k: item.k_mo_atelier },
      { roleId: item.labor_role_chantier_id, hours: item.h_mo_chantier ?? 0, k: item.k_mo_chantier },
    ] : [{ roleId: item.labor_role_id, hours: item.h_mo ?? 0, k: item.k_mo }];
    const product = (...values: number[]) => values.reduce((acc, value) =>
      multiply(acc, decimalFromLiteral(String(Math.max(0, value)), "cost", 12)), DECIMAL_ONE);
    const [supplies, ...labor] = allocateExactByDecimal(BigInt(line.costLineCents), [
      { key: "fo", weight: product(item.quantity ?? 0, item.unit_price_ht_cents ?? 0, item.k_fo ?? 1) },
      ...parts.map(({ roleId, hours, k }, i) => ({
        key: "mo" + i,
        weight: product(hours, rates.get(roleId ?? "") ?? 0, k ?? 1, item.h_mo_majoration ?? 1),
      })),
    ]).map(Number);
    return { net: line.saleGrossCents, supplies,
      labor: parts.map(({ roleId, hours }, i) => ({ roleId, hours, cents: labor[i] })) };
  };
}

export type SynthesisRole = { id: string; label: string; rate: number | null; cents: number; hours: number };
export type SynthesisLine = {
  id: string; title: string; lot: string; lotId: string; type: string; supplies: number;
  net: number | null; hours: number; labor: number;
};
export type EstimateSynthesis = {
  lines: SynthesisLine[]; roles: SynthesisRole[]; lots: number;
  lineTotal: number; grossLines: boolean; missingRate: boolean;
  supplies: number; labor: number; net: number; hours: number;
};

export function buildEstimateSynthesis(source: Source): EstimateSynthesis | null {
  if (source.is_labor_split_enabled === null) return null;
  const engine = resolveEstimateEngineVersionForDisplay(source.version);
  const roles = new Map(source.labor_roles.map(role => [role.id, role]));
  const rates = new Map(source.labor_roles.map(role => [role.id, role.hourly_rate_cents]));
  const types = new Map(source.supply_types.map(type => [type.id, type.name]));
  if (engine === null) return null;
  const grossLines = !usesSaleCoefficients(engine);
  const allocate = grossLines ? legacyCosts(source, rates) : v3Costs(source, rates);
  if (!allocate) return null;
  const groups = new Map<string, SynthesisRole>();
  const items = new Map(source.items.map(item => [item.id, item]));
  const ordered = estimateLinesInOrder(source.items);
  if (ordered.length !== source.items.filter(item => item.item_type === "line").length) return null;
  let supplies = 0, labor = 0, net = 0, hours = 0;
  const lines = ordered.map(({ id, title }) => {
    const item = items.get(id)!;
    let parent = items.get(item.parent_id ?? "");
    const visited = new Set<string>();
    while (parent?.parent_id && !visited.has(parent.id)) {
      visited.add(parent.id);
      parent = items.get(parent.parent_id);
    }
    const cost = allocate(item);
    let lineHours = 0, lineLabor = 0;
    for (const share of cost.labor) {
      if (!share.hours && !share.cents) continue;
      const roleId = share.roleId ?? "unknown";
      const role = roles.get(roleId);
      const group = groups.get(roleId) ?? { id: roleId, label: role?.name ?? "Non renseigné",
        rate: role?.hourly_rate_cents ?? null, cents: 0, hours: 0 };
      group.hours += share.hours;
      group.cents += share.cents;
      groups.set(roleId, group);
      lineHours += share.hours;
      lineLabor += share.cents;
    }
    hours += lineHours;
    labor += lineLabor;
    supplies += cost.supplies;
    net += cost.net ?? 0;
    return { id, title, lot: parent?.title || "Hors lot", lotId: parent?.id ?? "",
      type: types.get(item.supply_type_id ?? "") || "Non renseigné", supplies: cost.supplies,
      net: cost.net, hours: lineHours, labor: lineLabor };
  });
  // The legacy engine applies commercial adjustments to the footer only.
  const lineTotal = net;
  net = source.version.total_ht_cents;
  if (!grossLines && lineTotal !== net) return null;
  const missingRate = [...groups.values()].some(role => role.hours > 0 && !role.rate);
  return { lines, lots: new Set(lines.map(line => line.lotId).filter(Boolean)).size,
    lineTotal, grossLines, missingRate,
    roles: [...groups.values()].sort((a, b) => b.hours - a.hours), supplies, labor, hours, net };
}
