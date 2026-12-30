import Decimal from "decimal.js";
import { formatDecimalInput } from "@/lib/numeric-input/parsers";
import { itemPartsTotal } from "@/lib/takeoff/item-table";
import { asRecord, toNonEmptyString } from "@/lib/value-guards";
import type { Database } from "@/types/database";
import { sourceIdentity } from "./identity";
export { sourceIdentity } from "./identity";
import { isKitSection } from "../kit-presentation";
import { resolveEstimateLineNature } from "../line-nature";
import { ouvrageQuantity } from "../ouvrage-quantity";
import { priceProposalUnitToken } from "../price-proposal-plan";
import { exactDnArticleKey, normalizeDimensionText } from "../price-reuse-matching";
import { sectionPaths } from "../section-paths";
import { readTakeoffProvision } from "../takeoff-provision";
import type { Measure } from "./measurements";
import { priceReview, purchaseCost, worstPrice, type Cost, type PriceBook, type PriceState } from "./prices";

export type Item = Database["public"]["Tables"]["estimate_items"]["Row"];
export type Kit = { id: string; title: string; quantity: number };
export type Source = {
  code?: string | null;
  productId?: string | null;
  id: string; path: string[]; title: string; unit: string; quantity: number | null;
  identity: string; priceable?: boolean; dpgf?: boolean; kit: Kit | null; coefficient: number | null; cost: Cost; provisional: boolean;
};
export type Supply = {
  key: string; title: string; lot: string; unit: string; lines: Source[]; measures: Measure[]; issue: string;
};
export type Need = Supply & {
  // A grouped manual purchase can reference an article without targeting any estimate line.
  catalogue?: { id: string; reference: string };
  estimate: number | null; measured: number | null; proposed: number | null;
  kind: "Article" | "Composant" | "Kit" | "Hors catalogue"; details: string; state: PriceState;
};
type PriceContext = Pick<PriceBook, "today" | "currency">;

const clean = (s: string) => normalizeDimensionText(s).trim().replace(/\s+/gu, " ");
const matchKey = (title: string, unit: string, lot: string) =>
  JSON.stringify([exactDnArticleKey(title) ?? clean(title), priceProposalUnitToken(unit), clean(lot)]);
const pose = /\b(?:pose seule|main[ ’'\-]*d[ ’'\-]*(?:oe|œ)uvre seule)\b/iu;

function add(index: Map<string, Set<Supply>>, key: string, supply: Supply) {
  const values = index.get(key) ?? new Set();
  values.add(supply);
  index.set(key, values);
}

// Restore the exact basis saved by resizeOuvrage when the effective quantity is still its rounded
// result. An edited component, however, supersedes the saved basis.
export function componentCoefficient(item: Item, kit: Kit, parents: Item[]) {
  if (item.quantity == null || !kit.quantity) return null;
  const inner = parents.filter(isKitSection).slice(1).reduce((factor, node) => factor.mul(ouvrageQuantity(node)), new Decimal(1));
  const saved = asRecord(asRecord(asRecord(item.source_metadata)?.ouvrage_composition)?.quantity);
  if (saved && saved.applied === item.quantity && saved.factor === inner.mul(kit.quantity).toNumber() &&
      typeof saved.base === "number" && Number.isFinite(saved.base) && saved.base >= 0) return inner.mul(saved.base).toNumber();
  return new Decimal(item.quantity).div(kit.quantity).toNumber();
}

// A poste has at most one destination. Explicit provenance comes before exact technical identity.
// Splits across different articles, lots or units need human reconciliation, never repeated totals.
export function collectSupplies(items: Item[], measures: Measure[], book: PriceBook) {
  const byId = new Map(items.map(item => [item.id, item]));
  const path = sectionPaths(items);
  const groups = new Map<string, Supply>();
  const byPoste = new Map<string, Set<Supply>>();
  const byTitle = new Map<string, Set<Supply>>();
  const obligations = new Map<Supply, Set<string>>();
  const excluded = new Set<string>();
  for (const item of items) {
    if (item.item_type !== "line") continue;
    const parents: Item[] = [];
    let parent = item.parent_id ? byId.get(item.parent_id) : null;
    while (parent && !parents.includes(parent)) {
      parents.unshift(parent);
      parent = parent.parent_id ? byId.get(parent.parent_id) : null;
    }
    const root = parents.find(isKitSection);
    const kit = root ? { id: root.id, title: root.title, quantity: ouvrageQuantity(root) } : null;
    const lot = parents[0] && parents[0] !== root ? parents[0].title : "";
    const meta = asRecord(item.source_metadata);
    const poste = toNonEmptyString(asRecord(meta?.takeoff_item_send)?.item_id);
    const origin = item.source_provider === "dpgf" && meta?.import_id && meta.mapped_row_id
      ? JSON.stringify([meta.import_id, meta.mapped_row_id]) : null;
    const unit = item.unit_code?.trim() ?? "";
    const match = matchKey(item.title, unit, lot);
    if (!["priced", "not_priced"].includes(item.pricing_status) ||
        ["labor_only", "pose_only"].includes(resolveEstimateLineNature(item)) || pose.test(item.title)) {
      for (const id of [poste, origin, match]) if (id) excluded.add(id);
      continue;
    }
    const coefficient = kit ? componentCoefficient(item, kit, parents) : null;
    if (kit?.quantity === 0 || (kit && coefficient === 0)) continue;
    // Technical specifications can disambiguate equal titles. Never copy free estimate notes to the message.
    const key = JSON.stringify([match, kit ? "kit" : "article", item.product_id, clean(item.description ?? ""), unit && item.title.trim() ? null : item.id]);
    const group: Supply = groups.get(key) ?? { key, title: item.title, unit, lot, lines: [], measures: [], issue: "" };
    // resizeOuvrage has already applied all nested factors. Reapplying them would multiply twice.
    group.lines.push({ code: item.product_id ? book.codes?.get(item.product_id) : null, productId: item.product_id, priceable: item.pricing_status === "priced", dpgf: item.source_provider === "dpgf", identity: sourceIdentity(item), id: item.id, title: item.title, path: path(item), unit, quantity: item.quantity, kit, coefficient,
      provisional: !!readTakeoffProvision(item.source_metadata) || item.offer_choice?.kind === "provisional_quantity",
      cost: purchaseCost(item, book) });
    groups.set(key, group);
    if (poste) add(byPoste, poste, group);
    if (origin) add(byPoste, origin, group);
    const linked = poste ?? origin;
    if (linked) {
      const expected = obligations.get(group) ?? new Set();
      expected.add(linked);
      obligations.set(group, expected);
    }
    if (unit && item.title.trim()) add(byTitle, match, group);
  }

  for (const measure of measures) {
    const lot = measure.path[0] ?? "";
    const match = matchKey(measure.title, measure.unit, lot);
    const explicit = byPoste.get(measure.id) ?? (measure.dpgf ? byPoste.get(measure.dpgf) : undefined);
    if (excluded.has(measure.id) || (measure.dpgf && excluded.has(measure.dpgf)) || pose.test(measure.title) ||
        (!explicit && excluded.has(match))) continue;
    const matching = byTitle.get(match);
    const ordinary = new Set([...matching ?? []].filter(g => !g.lines[0].kit));
    const candidates = explicit ?? (ordinary.size ? ordinary : matching);
    if (candidates?.size === 1) {
      const [group] = candidates;
      group.measures.push(measure);
      obligations.get(group)?.delete(measure.id);
      if (measure.dpgf) obligations.get(group)?.delete(measure.dpgf);
      if (matchKey(group.title, group.unit, "") !== matchKey(measure.title, group.unit, ""))
        group.issue = "Désignation du poste modifiée";
      if (!group.unit || priceProposalUnitToken(measure.unit) !== priceProposalUnitToken(group.unit))
        group.issue = "Unités du devis et du métré incompatibles";
      else if (group.lines.some(line => line.kit)) group.issue = "Vérifier la ventilation de l’ouvrage";
    } else if (candidates?.size) {
      for (const group of candidates) {
        group.issue = "Plusieurs rapprochements possibles. Vérifier la répartition";
        group.measures.push(measure);
      }
    } else {
      const key = JSON.stringify(["poste", match]);
      const group: Supply = groups.get(key) ?? { key, title: measure.title, unit: measure.unit, lot, lines: [], measures: [], issue: "" };
      group.measures.push(measure);
      groups.set(key, group);
    }
  }
  for (const [group, expected] of obligations) {
    if (!group.issue && group.measures.length && expected.size) group.issue = "Métré partiel sur les postes du devis";
  }
  return [...groups.values()];
}

export function needReviews(need: Pick<Need, "kind" | "unit" | "lines">, quantity: number | null, context: PriceContext) {
  // A grouped consultation has no authority to pool the minimums of separate saved offers.
  const grouped = need.kind !== "Kit" && need.lines.length > 1;
  const splitUnknown = grouped && (need.lines.some(l => l.quantity == null) ||
    itemPartsTotal(need.lines.map(l => l.quantity!)) !== quantity);
  const reviews = need.lines.map(line => {
    const volume = need.kind === "Kit" ? quantity != null && line.coefficient != null
      ? new Decimal(quantity).mul(line.coefficient).toDecimalPlaces(3).toNumber() : null
      : grouped ? line.quantity : quantity;
    const review = priceReview(line.cost, volume, line.unit, context);
    if (splitUnknown) {
      if (review.state === "current") { review.state = "check"; review.reasons = []; }
      review.reasons.push("Vérifier la répartition du volume entre les lignes");
    }
    return review;
  });
  return { reviews, state: worstPrice(reviews.map(r => r.state)) };
}

function asNeed(group: Supply, context: PriceContext, kit?: Kit): Need {
  const { lines, measures } = group;
  const estimate = kit ? kit.quantity : lines.length && lines.every(l => l.quantity != null)
    ? itemPartsTotal(lines.map(l => l.quantity!)) : null;
  const issue = group.issue || (measures.some(m => m.provisional) || lines.some(l => l.provisional) ? "Quantité provisoire" : "");
  const measured = !group.issue && measures.length ? itemPartsTotal(measures.map(m => m.quantity)) : null;
  const proposed = issue ? null : measured ?? estimate;
  const kind = kit ? "Kit" : lines.some(l => l.kit) ? "Composant" : "Article";
  const details = kit ? lines.map(l =>
    `${formatDecimalInput(l.coefficient)} ${l.unit} de ${l.title} par kit`).join(", ") : "";
  const { state } = needReviews({ ...group, kind }, proposed, context);
  return { ...group, kind, estimate, measured, proposed, details, state, issue };
}

// Partition the leaves before summing. The same component may also be bought outside a kit.
export function consultationNeeds(groups: Supply[], whole: string[], context: PriceContext): Need[] {
  const result: Need[] = [];
  const kits = new Map<string, Supply>();
  for (const group of groups) {
    const lines: Source[] = [];
    for (const line of group.lines) {
      if (!line.kit || !whole.includes(line.kit.id)) { lines.push(line); continue; }
      const { id, title } = line.kit;
      const kit: Supply = kits.get(id) ?? { key: "kit/" + id, title, lot: group.lot, unit: "kit", lines: [], measures: [], issue: "" };
      kit.lines.push(line);
      if (group.measures.length) {
        kit.issue = "Vérifier les quantités des composants";
        kit.measures.push(...group.measures);
      }
      kits.set(id, kit);
    }
    if (lines.length || !group.lines.length) result.push(asNeed({ ...group, lines }, context));
  }
  for (const kit of kits.values()) result.push(asNeed(kit, context, kit.lines[0].kit!));
  return result.sort((a, b) => a.lot.localeCompare(b.lot, "fr") || a.title.localeCompare(b.title, "fr"));
}
