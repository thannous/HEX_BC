import { matchPriceReuseLines } from "@/lib/estimates/price-reuse-matching";
import { supplierOfferIneligibility } from "@/lib/estimates/supplier-offer-eligibility";
import { conversionForLineUnit, hasPurchaseUnitConversion, purchaseQuantity } from "@/lib/estimates/supplier-offer-purchase-unit";
import type { EstimateSupplierComparison } from "@/lib/estimates/supplier-comparison";
import { quantityAmountCents } from "@/lib/money";
import type { Analysis, Card, ReviewQuery } from "./contract";
import type { Line, Money } from "./lines";

type Option = { supplier: string; name: string; cents: number; line: Line; delivery: boolean; article: string };
type Basket = { total: number; count: number; choices: Option[]; incomplete: boolean };
type Conditions = NonNullable<ReviewQuery["conditions"]>[number];

function evaluate(choices: Option[], conditions: Map<string, Conditions>): Basket {
  const suppliers = Map.groupBy(choices, option => option.supplier);
  let total = 0, incomplete = false;
  for (const [id, rows] of suppliers) {
    const terms = conditions.get(id);
    const gross = rows.reduce((sum, item) => sum + item.cents, 0);
    if (!Number.isSafeInteger(gross)) throw new Error("Panier hors limites.");
    const discount = Number((BigInt(gross) * BigInt(terms?.remiseBp ?? 0) + BigInt(5000)) / BigInt(10000));
    const net = gross - discount;
    const shipped = rows.every(r => r.delivery) || (terms?.francoCentimes != null && net >= terms.francoCentimes);
    if (!shipped && !terms) incomplete = true;
    total += net + (shipped ? 0 : terms?.portCentimes ?? 0);
    if (!Number.isSafeInteger(total)) throw new Error("Panier hors limites.");
  }
  return { total, count: suppliers.size, choices, incomplete };
}

/** Exhaust small baskets. For a large one, try price first and each supplier as lead, without claiming an optimum. */
function portfolios(rows: Option[][], conditions: Map<string, Conditions>) {
  const approximate = rows.reduce((n, row) => n * row.length, 1) * rows.length > 200000;
  const best: (Basket | undefined)[] = [];
  function consider(choices: Option[]) {
    const current = evaluate(choices, conditions);
    const [cost, grouped, compromise] = best;
    if (!cost || current.total < cost.total || (current.total === cost.total && current.count < cost.count)) best[0] = current;
    if (!grouped || current.count < grouped.count || (current.count === grouped.count && current.total < grouped.total)) best[1] = current;
    if (!compromise || BigInt(current.total) * BigInt(100 + current.count) < BigInt(compromise.total) * BigInt(100 + compromise.count)) best[2] = current;
  }
  if (approximate) {
    consider(rows.map(row => row[0]));
    for (const id of new Set(rows.flat().map(o => o.supplier))) consider(rows.map(row => row.find(o => o.supplier === id) ?? row[0]));
  } else {
    const visit = (chosen: Option[]) => {
      if (chosen.length === rows.length) return consider(chosen);
      for (const o of rows[chosen.length]) visit([...chosen, o]);
    };
    visit([]);
  }
  return { best, approximate };
}

export function baskets(lines: Line[], comparisons: EstimateSupplierComparison[], query: ReviewQuery, currency: string, money: Money): Analysis {
  const terms = new Map(query.conditions?.map(c => [c.fournisseur, c]));
  const byLine = new Map(comparisons.map(c => [c.item_id, c]));
  const missing: Card[] = [];
  const rows: Option[][] = [];
  const suppliers = new Map<string, string>();
  let unknown = false;
  for (const line of lines) {
    const options: Option[] = [];
    const reasons = new Set<string>();
    for (const offer of byLine.get(line.id)?.alternatives ?? []) {
      const refusal = supplierOfferIneligibility(offer, { currency, quantity: line.qty, unit: line.unit });
      if (refusal || offer.is_stale || !line.qty || line.qty <= 0) {
        reasons.add(refusal ?? (offer.is_stale ? "Tarif ancien" : "Quantité à vérifier"));
        continue;
      }
      const [match] = matchPriceReuseLines({
        targets: [{ id: line.id, title: line.name, unitCode: line.unit, sectionPath: [] }],
        references: [{ id: offer.supplier_price_id, title: offer.product_designation, unitCode: line.unit,
          sectionPath: [], priced: true, priceKey: offer.supplier_price_id }],
      });
      if (!match?.candidates.length) { reasons.add("Désignation ou dimensions incompatibles"); continue; }
      const converted = conversionForLineUnit(offer, line.unit);
      const quantity = purchaseQuantity(converted, line.qty);
      const purchase = hasPurchaseUnitConversion(offer);
      const price = purchase ? offer.adjusted_purchase_unit_price_cents : offer.adjusted_unit_price_cents;
      if (quantity == null || price == null || !Number.isSafeInteger(price) || price < 0 || price * quantity >= 1e15) {
        reasons.add("Conditionnement ou prix d’achat à vérifier");
        continue;
      }
      const supplier = offer.supplier_id;
      suppliers.set(supplier, offer.supplier_name);
      if (terms.get(supplier)?.indisponible) { reasons.add("Indisponible"); continue; }
      const delivery = offer.transport_mode === "included";
      if (!delivery && !terms.has(supplier)) unknown = true;
      options.push({ supplier, name: offer.supplier_name, delivery, line,
        article: [offer.supplier_reference, offer.product_designation, `${quantity} ${offer.unit ?? line.unit}`].filter(Boolean).join(" · "),
        cents: quantityAmountCents(quantity, price) });
    }
    if (options.length) rows.push(options.sort((a,b) => a.cents - b.cents));
    else missing.push({ ligne: line.id, titre: line.name, niveau: "alerte", constat: "Hors panier · " + ([...reasons].join(", ") || "Aucune offre applicable") });
  }
  const notes = [`${rows.length} ligne(s) couvertes sur ${lines.length}. Offres du comparateur uniquement. Conditionnement par ligne. Franco après remise. Vérifiez les références et la disponibilité.`];
  const supplierCards = [...suppliers].map(([id, name]): Card => ({ titre: name, niveau: "info", fournisseur: id, constat: "Conditions du panier à préciser si nécessaire." }));
  if (!rows.length) return { cards: [...supplierCards, ...missing], notes };
  if (unknown) notes.push("Transport non documenté sur certaines offres. Comparaison indicative, frais inconnus non comptés.");
  const { best, approximate } = portfolios(rows, terms);
  if (approximate) notes.push("Beaucoup de combinaisons. Comparaison limitée aux prix unitaires et aux regroupements autour d’un fournisseur.");
  const cards: Card[] = [];
  const names = [unknown ? "Simulation hors frais inconnus" : "Coût le plus bas testé", "Regroupement des achats", "Compromis · pénalité de 1 % par fournisseur pour le classement"];
  best.forEach((b, i) => {
    if (!b) return;
    cards.push({ titre: names[i], niveau: b.incomplete ? "controle" : "info",
      constat: `${money(b.total)} HT · ${b.count} fournisseur(s)${b.incomplete ? " · port à compléter" : ""}. ${[...new Set(b.choices.map(o => o.name))].join(", ")}` });
  });
  const detail = rows.map(([first], idx): Card => ({
    titre: first.line.name, ligne: first.line.id, niveau: "info",
    constat: best.map((b, i) => {
      const o = b!.choices[idx];
      return `${i+1}. ${o.name} · ${o.article} · ${money(o.cents)} avant port et remise`;
    }).join("\n"),
  }));
  return { cards: [...cards, ...supplierCards, ...missing, ...detail], notes };
}
