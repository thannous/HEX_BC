import type { EstimateAssemblyLaborRole, EstimateAssemblySupplyType } from "@/lib/estimates/assemblies-client";
import { assemblyKfo } from "@/lib/estimates/assembly-kfo";
import { foProvisionsBySupplyType } from "@/lib/estimates/fo-provision";
import { computeAssemblyMetrics } from "@/lib/estimates/assembly-metrics";
import { isArticleToChooseLine } from "@/lib/estimates/assembly-article-link";
import { QUANTITY_FORMAT } from "@/lib/format/fr";
import {
  draftCost,
  readFiniteNumber,
  readLineQuantity,
  metadataRecord,
  toCountedLine,
  type AssemblyDraftItem,
} from "./assembly-editor-draft";

export type CostGroup = {
  label: string;
  amount: number;
  hours: number;
  incomplete: boolean;
};

function accumulate(
  groups: Map<string, CostGroup>,
  key: string,
  label: string,
  cents: number,
  hours: number,
  incomplete: boolean,
) {
  const group = groups.get(key) ?? { label, amount: 0, hours: 0, incomplete: false };
  group.amount += cents;
  group.hours += hours;
  group.incomplete ||= incomplete;
  groups.set(key, group);
}

export function formatHours(hours: number) {
  return Number.isFinite(hours) ? QUANTITY_FORMAT.format(hours) + " h" : "Hors limite";
}

/** Preview of the direct lines only. A child ouvrage only supplies its aggregate cost. */
export function assemblyCostPreview(
  items: AssemblyDraftItem[],
  roles: EstimateAssemblyLaborRole[],
  families: EstimateAssemblySupplyType[],
) {
  const rates = new Map(roles.map((role) => [role.id, role.hourly_rate_cents]));
  const company = foProvisionsBySupplyType(families);
  const purchases = new Map<string, CostGroup>();
  const trades = new Map<string, CostGroup>();
  let total = 0;
  let supplies = 0;
  let adjustedHours = 0;
  const lines = items.map((item) => {
    const counted = toCountedLine(item);
    const laborOnly = item.costType === "labor";
    const role = roles.find((option) => option.id === item.laborRoleId);
    const family = families.find((option) => option.id === item.supplyTypeId);
    const hours = Math.max(readFiniteNumber(item.laborHours, 0), 0);
    const kMo = Math.max(readFiniteNumber(item.kMo, 1), 0);
    const metadata = metadataRecord(item.sourceMetadata);
    const transport = item.linkedArticle?.reference_transport_mode;
    const { kFo, automatic } = assemblyKfo(readFiniteNumber(item.kFo, 1), metadata, item.supplyTypeId, transport, company);
    const line = {
      default_quantity: readLineQuantity(item),
      unit_cost_ht_cents: counted.unit_cost_ht_cents,
      cost_type: item.costType,
      h_mo: hours,
      k_fo: kFo,
      k_mo: kMo,
      labor_role_id: item.laborRoleId || null,
    };
    // Same exact calculation and rounding as the saved cost. Allocate the rounding
    // residual to labour so the two displayed amounts always add up to the line.
    const cents = draftCost(() => computeAssemblyMetrics([line], rates).directCostCents);
    const fo = draftCost(() => computeAssemblyMetrics([{ ...line, h_mo: 0 }], rates).directCostCents);
    const mo = cents - fo;
    const hasTime = hours > 0 || ((item.laborHoursPerUnit ?? 0) > 0 && line.default_quantity > 0);
    const missingRate = !role && (hasTime || laborOnly || !!item.laborRoleId);
    const missingPrice = !laborOnly && (item.productId ? !item.linkedArticle?.has_reference_price :
      isArticleToChooseLine(counted) || (counted.unit_cost_ht_cents === 0 && !metadata.supply_reason));
    const missingHours = !hasTime && (laborOnly || !metadata.labor_reason);
    const adjusted = hours * kMo;
    if (!laborOnly) {
      accumulate(purchases, family?.id ?? "", family?.name ?? "Non classé", fo, 0, missingPrice);
    }
    if (hasTime || laborOnly || role) {
      accumulate(trades, role?.id ?? "", role?.name ?? "Métier à préciser", mo, adjusted, missingRate);
    }
    total += cents;
    supplies += fo;
    adjustedHours += adjusted;
    return { kFo, transport, cents, fo, mo, role, family, hours, adjusted, hasTime, missingPrice, missingHours, missingRate, automatic };
  });
  const missingTrades = lines.filter((line) => line.missingRate).length;
  const incompleteTime = lines.some((line) => line.missingHours);
  const incompleteFO = lines.some((line) => line.missingPrice);
  return {
    lines, total, supplies, labor: total - supplies, adjustedHours, purchases, trades,
    missingTrades, incompleteTime, incompleteFO,
    partial: incompleteFO || incompleteTime || missingTrades > 0,
  };
}

export type AssemblyCostPreview = ReturnType<typeof assemblyCostPreview>;
