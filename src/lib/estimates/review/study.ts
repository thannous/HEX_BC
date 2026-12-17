import Decimal from "decimal.js";
import { priceReview, purchaseCost, type PriceBook } from "../consultation/prices";
import { readFoPriceOrigin } from "../fo-price-origin";
import { ESTIMATE_LINE_NATURE_LABELS, lineNatureExpectsLabor, lineNatureExpectsSupply, resolveEstimateLineNature } from "../line-nature";
import { sectionPaths } from "../section-paths";
import { readTakeoffProvision } from "../takeoff-provision";
import type { DisplaySendBlocker } from "../send-blocker-display";
import { saleSubjects, unitCents } from "./sales-history";
import type { Demand } from "./before-send-documents";
import type { Card } from "./contract";
import type { Item, Line } from "./lines";

export type StudyPlan = { id: string; setId: string; name: string; hash: string; pages: number[]; count: number | null };
export const priceLabels = {
  missing: "PU absent", replace: "À remplacer", check: "À vérifier", documented: "Documenté",
} as const;
export type PurchaseState = keyof typeof priceLabels;
export type StudyRow = {
  id: string; title: string; path: string; group: string; groupName: string; kit: boolean;
  lot: string; unit: string; quantity: number | null; provisional: boolean; active: boolean;
  nature: string; state: PurchaseState | null; reasons: string[]; source: string; cost: number | null;
  hours: string | number | null; laborIssue: string | null; sale: number | null; gross: number | null;
  controls: number[]; fingerprint: string; technicalKey: string; purchaseKey: string;
};
export type StudySubject = { id: string; title: string; unit: string; quantity: number; kit: boolean;
  cents: number | null; lines: string[] };
export type Study = {
  rows: StudyRow[]; subjects: StudySubject[]; cards: string[]; titles: string[]; blockers: DisplaySendBlocker[] | null;
  canConsult: boolean; bookRead: boolean; emptyKits: string[];
};

export function reviewPurchase(item: Item, book: PriceBook | null) {
  const nature = resolveEstimateLineNature(item);
  const cost = item.unit_price_ht_cents;
  const expected = lineNatureExpectsSupply(nature) || (nature === "labor_only" && !!item.product_id);
  if (!expected || !["priced", "not_priced"].includes(item.pricing_status)) return null;
  if (!book) {
    const missing = !(Number(cost) > 0) && !item.selected_supplier_price_id;
    return { state: missing ? "missing" as const : "check" as const,
      source: "Tarifs indisponibles", reasons: [missing ? "Coût de fourniture absent" : "Justificatif non contrôlé"] };
  }
  const saved = purchaseCost(item, book);
  const review = priceReview(saved, item.quantity, item.unit_code ?? "", book);
  const origin = readFoPriceOrigin(item.fo_price_origin);
  const site = origin?.kind === "site" ? origin.site : null;
  const source = [saved.origin, saved.supplier, site?.offer_reference, site?.document, saved.date].filter(Boolean).join(" · ");
  let state: PurchaseState = review.state === "missing" ? "missing" : review.state === "expired" ? "replace"
    : review.state === "current" ? "documented" : "check";
  // A documentary source and the applicability of the quoted volume are two different things.
  // Keep quantity and conditions visible even when the saved price itself is evidenced.
  if (state === "check" && review.documented && (saved.siteProof || (item.quantity == null && !saved.tariff))) {
    state = "documented";
  }
  return { state, reasons: review.reasons, source };
}

export function studyRows(items: Item[], lines: Line[], book: PriceBook | null, rates: Set<string>,
  cards: Card[], related: Map<Card, string[]>, digest: (facts: unknown) => string, unreadable?: Set<string>,
  evidence?: ReadonlyMap<Card, Demand>) {
  const byId = new Map(items.map(item => [item.id, item]));
  const pathFor = sectionPaths(items);
  const controls = new Map<string, number[]>();
  const fingerprints = cards.map((card, index) => {
    const links = related.get(card) ?? Array.from(new Set([...(card.lignes ?? []), ...(card.ligne ? [card.ligne] : [])]));
    for (const id of links) {
      const list = controls.get(id) ?? [];
      list.push(index);
      controls.set(id, list);
    }
    return digest([{ ...card, lignes: undefined }, evidence?.get(card), links.slice().sort().map(id => {
      const i = byId.get(id);
      return [id, i?.quantity, i?.unit_code, i?.pu_ht_cents, i?.unit_price_ht_cents, i?.fo_price_origin, i?.line_nature,
        i?.pricing_status, i?.h_mo_per_unit, i?.parent_id, i?.source_metadata];
    })]);
  });
  const rows = lines.map((line): StudyRow => {
    const item = byId.get(line.id)!;
    const path = pathFor(item);
    const active = line.priced || item.pricing_status === "not_priced";
    const nature = resolveEstimateLineNature(item);
    const price = reviewPurchase(item, book);
    const laborIssue = !active ? null : rates.has(line.id) ? "Taux absent" :
      lineNatureExpectsLabor(nature) && !(Number(line.cadence) > 0) ? "Temps de pose absent" : null;
    const provisional = !!readTakeoffProvision(item.source_metadata) || item.offer_choice?.kind === "provisional_quantity";
    const group = line.kitId ?? line.parent ?? "loose";
    return {
      id: line.id, title: line.name, group, groupName: line.kitTitle ?? line.section ?? "Lignes hors rubrique",
      kit: line.kit, lot: path[0] ?? "Hors rubrique", path: path.join(" › "), active, quantity: line.qty,
      provisional, unit: line.unit, nature: active ? ESTIMATE_LINE_NATURE_LABELS[nature] : ({
        included: "Inclus", out_of_scope: "Hors lot", not_applicable: "Sans objet", for_memory: "Pour mémoire",
      } as Record<string, string>)[item.pricing_status] ?? "À qualifier",
      state: price?.state ?? null, reasons: price?.reasons ?? [], source: price?.source ?? "",
      cost: price ? line.supply : null, hours: line.hours, laborIssue, sale: line.pu ?? null, gross: line.gross,
      technicalKey: digest([item.id, item.title, item.description, item.unit_code, item.quantity, item.parent_id,
        item.product_id, item.source_page, item.source_job_id, item.source_metadata, item.offer_choice]),
      purchaseKey: digest([item.product_id ?? item.id, item.description, item.unit_code,
        item.selected_supplier_price_id, item.fo_price_origin?.kind === "site" ? item.fo_price_origin.site : null]),
      controls: controls.get(line.id) ?? [], fingerprint: digest([item.id, item.product_id, item.title, item.unit_code,
        item.unit_price_ht_cents, item.fo_price_origin, item.selected_supplier_price_id, item.quantity, price]),
    };
  });
  const rowMap = new Map(rows.map(row => [row.id, row]));
  const subjects: StudySubject[] = saleSubjects(items, unreadable).map(subject => {
    const components = subject.lines.map(line => rowMap.get(line.id)!);
    const valid = components.every(r => r && r.sale && r.sale > 0 && r.gross != null && !r.provisional &&
      !r.laborIssue && r.state !== "missing" && r.state !== "replace");
    const cents = !valid ? null : subject.kit
      ? unitCents(components.reduce((sum, row) => sum.plus(row.gross!), new Decimal(0)), new Decimal(subject.quantity))
      : components[0].sale;
    return { id: subject.id, title: byId.get(subject.id)!.title, unit: subject.unit,
      quantity: subject.quantity, kit: subject.kit, cents, lines: subject.lines.map(line => line.id) };
  });
  return { rows, subjects, cards: fingerprints, titles: cards.map(c => c.titre.slice(0, 170)) };
}

export function toObtain(row: StudyRow) {
  return row.state === "missing" || row.state === "replace";
}
export function quantityIssue(row: StudyRow) {
  return row.active && (row.quantity == null || row.quantity <= 0 || row.provisional);
}

// Coverage concerns the saved, active rows with known quantities, purchase evidence and labor.
// Only line amounts from the engine are additive here. Exclude all global adjustments and group totals.
export function studyCoverage(rows: StudyRow[]) {
  const active = rows.filter(r => r.active);
  const valued = active.filter(r => !quantityIssue(r) && !r.laborIssue && (r.state === null || r.state === "documented") &&
    r.sale != null && r.sale > 0 && r.gross != null && Number.isSafeInteger(r.gross) && r.gross > 0);
  const cents = valued.reduce((sum, r) => sum + r.gross!, 0);
  return { covered: valued.length, total: active.length, cents: valued.length && Number.isSafeInteger(cents) ? cents : null };
}

export function studyCounts(rows: StudyRow[]) {
  const purchases = rows.filter(r => r.state);
  const count = (state: PurchaseState) => purchases.filter(r => r.state === state).length;
  return { purchases: purchases.length, missing: count("missing"), replace: count("replace"),
    check: count("check"), documented: count("documented"), labor: rows.filter(r => r.laborIssue).length,
    quantities: rows.filter(quantityIssue).length, controls: new Set(rows.flatMap(r => r.controls)).size };
}
