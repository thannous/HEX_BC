import Decimal from "decimal.js";
import { byText } from "@/lib/text/compare";
import { asRecord, toNonEmptyString } from "@/lib/value-guards";
import { componentCoefficient } from "../consultation/needs";
import { readFoPriceOrigin } from "../fo-price-origin";
import { grossOfQuantity } from "../offer-contract-v2-parser";
import { readTakeoffProvision } from "../takeoff-provision";
import { isKitSection } from "../kit-presentation";
import { resolveEstimateLineNature } from "../line-nature";
import { ouvrageMetadata } from "../ouvrage-quantity";
import type { Item } from "./lines";

export type SaleReference = {
  project: string; version: string; number: number; date: string; quantity: number; cents: number;
  lineId: string; occurrences: number;
};
export type HistoryResult = { references: SaleReference[]; partial: boolean; comparable: boolean };
export type SaleSubject = { key: string; id: string; quantity: number; unit: string; lines: Item[]; kit: boolean };

function positive(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value) && value > 0;
}

// This deliberately does not use the proposal engine's approximate matches. Keep dimensions,
// case-sensitive units, conditions and catalogue identity. A manual title never identifies a product.
function article(item: Item, kit?: string) {
  if (item.pricing_status !== "priced" || item.offer_choice || readTakeoffProvision(item.source_metadata) || !item.unit_code?.trim() ||
      !positive(item.quantity) || !item.title.trim()) return null;
  const origin = asRecord(asRecord(item.source_metadata)?.library_origin);
  const nature = resolveEstimateLineNature(item);
  const labor = nature === "labor_only" || nature === "pose_only";
  const member = kit && origin?.assembly_id === kit ? toNonEmptyString(origin.assembly_item_id) : null;
  if (!item.product_id?.trim() && !(labor && member)) return null;
  return [item.product_id, member, item.unit_code.trim(), nature, item.title.trim(),
    item.description?.trim() ?? "", item.supply_type_id, item.labor_role_id, item.labor_role_atelier_id,
    item.labor_role_chantier_id, item.h_mo_per_unit, item.h_mo_atelier_per_unit, item.h_mo_chantier_per_unit,
    item.h_mo_majoration, item.k_mo, item.k_mo_atelier, item.k_mo_chantier, readFoPriceOrigin(item.fo_price_origin)?.transport_mode];
}

// A kit is a sale only as a whole. Match the complete tree, including subassemblies and
// multiplicities. Never fall back to quantity 1 for historical sections.
export function saleSubjects(items: Item[], unreadable = new Set<string>()): SaleSubject[] {
  const children = Map.groupBy(items, item => item.parent_id);
  const result: SaleSubject[] = [];
  // Serialize the signature once at the root. Escaping a nested serialized key at each level
  // makes the key exponentially large for deeply nested kits.
  function kitKey(root: Item, quantity: number, lines: Item[], parents: Item[]): unknown[] | null {
    const meta = ouvrageMetadata(root);
    const assembly = toNonEmptyString(meta.assembly_id);
    const members = children.get(root.id);
    if (root.offer_choice || !isKitSection(root) || !assembly || !toNonEmptyString(meta.ouvrage_unit) ||
        !members?.length || parents.length > 16) return null;
    const path = [...parents, root];
    const parts: unknown[][] = [];
    for (const item of members) {
      if (unreadable.has(item.id)) return null;
      if (item.item_type === "section") {
        const sub = ouvrageMetadata(item).ouvrage_quantity;
        if (typeof sub !== "number" || !positive(sub)) return null;
        const key = kitKey(item, quantity, lines, path);
        if (!key) return null;
        parts.push(["kit", sub, key]);
      } else {
        const coefficient = componentCoefficient(item, { id: path[0].id, title: path[0].title, quantity }, path);
        if (!positive(coefficient)) return null;
        // Included catalogue members define the perimeter but carry no extra sale.
        if (item.pricing_status === "included") {
          const origin = asRecord(asRecord(item.source_metadata)?.library_origin);
          const member = toNonEmptyString(origin?.assembly_item_id);
          if (origin?.assembly_id !== assembly || !member || item.offer_choice || readTakeoffProvision(item.source_metadata)) return null;
          parts.push(["included", member, item.product_id, item.title, item.description, item.unit_code, item.line_nature, coefficient]);
          continue;
        }
        const key = article(item, assembly);
        if (!key || !item.quantity) return null;
        lines.push(item);
        parts.push(["line", key, coefficient]);
      }
    }
    const ordered = parts.map(part => ({ part, order: JSON.stringify(part) }))
      .sort((a, b) => byText(a.order, b.order)).map(p => p.part);
    return [assembly, meta.ouvrage_unit, root.title.trim(), root.description?.trim(), ordered];
  }
  function visit(parent: string | null, depth: number) {
    if (depth > 32) return;
    for (const row of children.get(parent) ?? []) {
      if (unreadable.has(row.id) || row.offer_choice) continue;
      if (isKitSection(row)) {
        const meta = ouvrageMetadata(row);
        const quantity = meta.ouvrage_quantity, unit = toNonEmptyString(meta.ouvrage_unit);
        if (typeof quantity !== "number" || !positive(quantity) || !unit) continue;
        const lines: Item[] = [];
        const key = kitKey(row, quantity, lines, []);
        if (key && lines.length) result.push({ id: row.id, key: "K" + JSON.stringify(key), unit, quantity, lines, kit: true });
      } else if (row.item_type === "section") visit(row.id, depth + 1);
      else {
        const key = article(row);
        if (key && row.quantity && row.unit_code) result.push({ id: row.id, key: "A" + JSON.stringify(key),
          unit: row.unit_code, quantity: row.quantity, lines: [row], kit: false });
      }
    }
  }
  visit(null, 0);
  return result;
}

export function unitCents(total: Decimal, quantity: Decimal) {
  if (!quantity.gt(0)) return null;
  const value = total.div(quantity).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function frozenSale(items: Item[], key: string, unreadable = new Set<string>()) {
  const matches = saleSubjects(items, unreadable).filter(s => s.key === key);
  if (!matches.length) return null;
  let quantity = new Decimal(0), total = new Decimal(0);
  for (const subject of matches) {
    quantity = quantity.plus(subject.quantity);
    for (const line of subject.lines) {
      const pu = line.snapshot_pu_ht_cents, gross = line.snapshot_gross_ht_cents;
      if (!positive(pu) || !Number.isSafeInteger(pu) || !positive(gross) || !Number.isSafeInteger(gross)) return null;
      if (line.pu_ht_cents !== pu || !positive(line.quantity) || grossOfQuantity(line.quantity, pu) !== BigInt(gross)) return null;
      // The printed unit price is authoritative on a standalone article, including fractional quantities.
      total = total.plus(subject.kit ? gross : new Decimal(pu).mul(subject.quantity));
    }
  }
  const cents = unitCents(total, quantity);
  return cents === null ? null : { cents, quantity: quantity.toNumber(), lineId: matches[0].id, occurrences: matches.length };
}

export function saleComparison(references: SaleReference[], current: number | null) {
  const prices = references.map(r => r.cents).sort((a, b) => a - b);
  if (!prices.length) return null;
  const middle = Math.floor(prices.length / 2);
  const median = prices.length % 2 ? prices[middle] : Math.round((prices[middle - 1] + prices[middle]) / 2);
  const delta = positive(current) && median > 0 ? current - median : null;
  return { median, delta, percent: delta == null ? null : delta * 100 / median };
}

type Version = { project_id: string; id: string; status: string; version_number: number; project_name: string; title: string | null };
export function historicalVersions<T extends Version>(versions: T[], projectId: string, status: "sent" | "accepted") {
  const latest = new Map<string, T>();
  for (const v of versions) {
    if (v.project_id === projectId || v.status !== "accepted" && v.status !== "sent") continue;
    const prev = latest.get(v.project_id);
    if (!prev || (v.status === "accepted" && prev.status !== "accepted") ||
        (v.status === prev.status && v.version_number > prev.version_number)) latest.set(v.project_id, v);
  }
  return [...latest.values()].filter(v => v.status === status &&
    !/\b(?:test|démo|demo|essai|fictif)\b/iu.test(v.project_name + " " + (v.title ?? "")));
}
