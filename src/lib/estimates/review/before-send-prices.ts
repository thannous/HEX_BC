import { decimalFromInteger, decimalFromLiteral, multiply, roundHalfUp } from "@/lib/estimates/engine-v3/decimal";
import {
  ESTIMATE_LINE_NATURE_LABELS, lineNatureExpectsLabor, lineNatureExpectsSupply, resolveEstimateLineNature,
} from "@/lib/estimates/line-nature";
import { findPriceGaps, type PriceGap } from "@/lib/estimates/price-gaps";
import { consultationDn, consultationMaterial } from "@/lib/estimates/price-proposal-consultation";
import { isLineWithoutPrice } from "@/lib/estimates/price-proposal-plan";
import { normalizeDimensionText, singleDnArticle } from "@/lib/estimates/price-reuse-matching";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";
import type { Card } from "./contract";
import { figure, type Item, type Line, type Money } from "./lines";

/** Order of magnitude only. Compare the same quantity with the neighbouring PU, before discounts. */
export function grossDifference(quantity: number | null, cents: number) {
  if (!quantity || !Number.isFinite(quantity) || !Number.isSafeInteger(cents)) return undefined;
  const amount = roundHalfUp(multiply(decimalFromLiteral(Math.abs(quantity).toFixed(3), "quantité", 3),
    decimalFromInteger(BigInt(Math.abs(cents)))));
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amount) : undefined;
}

type Point = { dn: number; line: Line; cents: number; unit: string; family: string; scope: string };
function pricePoint(item: Item, line: Line): Point | null {
  const part = singleDnArticle(item.title);
  const unit = normalizeMeasurementUnit(item.unit_code).unitCode;
  const detail = normalizeDimensionText(item.description ?? "").replace(/\s+/g, " ").trim();
  const material = consultationMaterial(item.title + " " + detail);
  if (!part || !unit || !material || !line.pu || !line.priced ||
      !part.words.some(w => /[a-z]/.test(w) && !consultationMaterial(w) && !["mm", "ml", "m"].includes(w))) return null;
  const nature = resolveEstimateLineNature(item);
  return { dn: part.dn, line, cents: line.pu, unit: unit === "ml" ? "m" : unit,
    family: JSON.stringify([part.key, material, detail, unit, nature]), scope: ESTIMATE_LINE_NATURE_LABELS[nature] };
}

const percentage = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
function progression(points: Point[], cards: Card[], money: Money) {
  const groups = Map.groupBy(points, p => p.dn);
  const sizes = [...groups.keys()].sort((a, b) => a - b);
  const series = sizes.map(dn => {
    const tier = groups.get(dn)!.sort((a, b) => a.line.id.localeCompare(b.line.id));
    return tier.some(p => p.cents !== tier[0].cents) ? null : tier[0];
  });
  const label = (p: Point) => "DN " + figure(p.dn) + " · " + money(p.cents) + "/" + p.unit;
  let pairs = 0;
  for (let i = 1; i < series.length; i++) {
    const left = series[i - 1], next = series[i];
    // Multiple prices on one DN: never choose one price or bridge that gap.
    if (!left || !next) continue;
    pairs++;
    const delta = next.cents - left.cents;
    if (delta >= 0 && delta * 2 < left.cents) continue;
    const percent = Math.abs(delta) / left.cents * 100;
    const variation = percent < 0.05 ? "baisse de moins de 0,1 %" :
      (delta < 0 ? "−" : "+") + percentage.format(percent) + " %";
    const peers = series.slice(Math.max(0, i - 4), i + 4).filter(p => p !== null);
    for (const right of groups.get(next.dn)!) cards.push({
      titre: (delta < 0 ? "Baisse" : "Hausse inhabituelle") + " du PU HT · " + right.line.name,
      niveau: "controle", ligne: right.line.id, lignes: peers.map(p => p === next ? right.line.id : p.line.id),
      impactHtCentimes: grossDifference(right.line.qty, delta),
      constat: right.scope + " · " + peers.map(label).join(" → ") + "\n" +
        label(left) + " → " + label(right) + " (" + variation + "). Écart indicatif sur " +
        figure(right.line.qty ?? 0) + " " + right.unit + " avant remise, au PU du diamètre précédent.",
      proposition: "Prix à confirmer. Vérifiez la remise fournisseur, le conditionnement ou une contrainte de pose.",
    });
  }
  return { pairs, ambiguous: series.filter(p => p === null).length };
}

export function reviewPrices(items: Item[], lines: Line[], versionId: string, money: Money, missingRates = new Set<string>()) {
  const cards: Card[] = [], notes: string[] = [];
  const byId = new Map(items.map(item => [item.id, item]));
  const incomplete = new Set(missingRates);
  const points: Point[] = [];
  const duplicates = new Map<string, Line[]>();
  let uncertain = 0;
  const amount = (n: number | null | undefined) => n == null ? "absent" : money(n);
  for (const line of lines) {
    const item = byId.get(line.id)!;
    if (line.priced) {
      const key = JSON.stringify([line.parent, normalizeDimensionText(line.name).trim(), item.description, line.unit, line.nature, line.qty]);
      const peers = duplicates.get(key) ?? [];
      peers.push(line);
      duplicates.set(key, peers);
    }
    if (missingRates.has(line.id)) {
      cards.push({ titre: "Taux horaire manquant · " + line.name, ligne: line.id, niveau: "alerte",
        constat: "Complétez le taux de main-d’œuvre avant de comparer ce prix." });
      continue;
    }
    if (line.status === "not_priced" || (line.priced && (isLineWithoutPrice(item) || !line.pu))) {
      cards.push({ titre: "Prix manquant ou nul · " + line.name, ligne: line.id, niveau: "alerte",
        constat: (line.qty ?? "?") + " " + line.unit + " · PU HT " + amount(line.pu) + ". Vérifiez le prix ou le statut." });
    }
    if (!line.priced) continue;
    // A positive computed PU can be only half of "fournitures + pose". An imposed selling
    // price is independent of the breakdown. cadence combines workshop and site if split.
    const nature = resolveEstimateLineNature(item);
    if (line.pu && !line.imposed) {
      const supply = lineNatureExpectsSupply(nature) || (nature === "labor_only" && item.product_id);
      const missing = supply && !(Number(item.unit_price_ht_cents) > 0) ? "Coût de fourniture manquant"
        : lineNatureExpectsLabor(nature) && !(Number(line.cadence) > 0) ? "Temps de pose manquant" : null;
      if (missing) {
        incomplete.add(line.id);
        cards.push({ titre: missing + " · " + line.name, ligne: line.id, niveau: "alerte",
          constat: ESTIMATE_LINE_NATURE_LABELS[nature] + " · PU HT incomplet. Vérifiez la nature du poste et complétez le chiffrage." });
        continue;
      }
    }
    if (item.pu_ht_cents !== line.pu || item.line_total_ht_cents !== line.net) {
      cards.push({ titre: "Montant HT à rapprocher · " + line.name, ligne: line.id, niveau: "alerte",
        constat: "PU HT enregistré " + amount(item.pu_ht_cents) + ", recalculé " + amount(line.pu) +
          ". Pour " + (line.qty ?? "?") + " " + line.unit + ", brut " + amount(line.gross) +
          ", net recalculé " + amount(line.net) + ", net enregistré " + amount(item.line_total_ht_cents) + ".",
        impactHtCentimes: item.line_total_ht_cents == null || line.net == null ? undefined : Math.abs(item.line_total_ht_cents - line.net) });
    }
    if (line.net != null && line.cost != null && line.cost > line.net) cards.push({
      titre: "Vente sous le déboursé · " + line.name, niveau: "alerte", ligne: line.id,
      constat: "Vente nette HT " + money(line.net) + " pour " + money(line.cost) + " de déboursé.",
      impactHtCentimes: line.cost - line.net,
    });
    if (!consultationDn(line.name)) continue;
    const point = pricePoint(item, line);
    if (point) points.push(point);
    else uncertain++;
  }
  for (const group of duplicates.values()) {
    if (group.length < 2) continue;
    const first = group[0];
    cards.push({ titre: "Doublon possible · " + first.name, niveau: "controle", ligne: first.id,
      lignes: group.slice(0, 24).map(l => l.id),
      constat: group.length + " lignes de " + first.qty + " " + first.unit + " dans la même rubrique. Vérifiez le cumul et les variantes." });
  }
  const projected = new Map(lines.map(l => [l.id, l.pu]));
  const gaps = findPriceGaps(items.filter(i => !incomplete.has(i.id)).map(i =>
    projected.has(i.id) ? { ...i, pu_ht_cents: projected.get(i.id) ?? null } : i), versionId, true);
  const gapCards = new Map<PriceGap, Card>();
  for (const gap of gaps) {
    const rows = gap.occurrences.slice(0, 24);
    const card: Card = { titre: "PU différents à DN identique · " + gap.title, niveau: "controle", ligne: rows[0].id,
      lignes: rows.map(r => r.id), constat: gap.occurrences.length + " lignes · " +
        rows.map(r => [r.path.at(-1), money(r.cents) + "/" + gap.unit].filter(Boolean).join(" · ")).join(" / ") };
    cards.push(card);
    gapCards.set(gap, card);
  }
  let pairs = 0, ambiguous = 0, outside = 0;
  for (const group of Map.groupBy(points, p => p.family).values()) {
    const checked = progression(group, cards, money);
    pairs += checked.pairs;
    ambiguous += checked.ambiguous;
    if (!checked.pairs) outside += group.length;
  }
  const checks = [(lines.length - incomplete.size) + " lignes · prix, cumul possible, PU et montants HT recalculés avec les remises du devis.",
    pairs + " paires de DN voisins · toute baisse et toute hausse d’au moins 50 % du PU HT avant remise, à prestation comparable."];
  if (uncertain) notes.push(uncertain + " ligne(s) à DN non comparables. Vérifiez famille, matière, dimensions, prix et unité.");
  if (ambiguous) notes.push(ambiguous + " DN à plusieurs prix. Aucune progression déduite à partir de ces prix.");
  if (outside) notes.push(outside + " ligne(s) sans autre diamètre comparable à prix unique.");
  if (incomplete.size > missingRates.size) notes.push("Coût de fourniture ou temps de pose manquant. Le prix calculé est incomplet. Les lignes concernées sont exclues des comparaisons de prix.");
  return { cards, checks, notes, gapCards, incomplete };
}
