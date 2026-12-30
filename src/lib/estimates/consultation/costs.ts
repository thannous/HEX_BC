import Decimal from "decimal.js";
import { isValidDateOnly } from "@/lib/date-only";
import { readSiteCostSource, siteFoPriceOrigin } from "@/lib/estimates/fo-price-origin";
import { offerCents, packMatches, basisOf, provisionalDpgf, type Batch } from "./drafts";
import { sourceIdentity, type Item, type Need, type Source } from "./needs";

export type CostRow = {
  target: Source;
  marker?: string;
  old: number;
  price: number;
  protected: boolean;
  identical: boolean;
  proof: string;
};

export function costProof(batch: Batch, supplier: number, line: number) {
  const a = batch.recipients[supplier].articles[line];
  const marker = batch.lines[line].marker;
  // The internal article marker by itself is not proof of a supplier offer.
  if (!a.proof?.trim()) return "";
  return [marker, a.proof, a.quoteRef, a.articleName].filter(Boolean).join(" · ")
    .replace(/[\p{Cc}\s]+/gu, " ").slice(0, 200).trim();
}

// A price is applied only to the saved leaves behind the original demand. Never
// infer a new destination from a label or multiply a resized kit a second time.
export function consultationCosts(batch: Batch, supplier: number, needs: Need[], today: string,
  transport = batch.recipients[supplier].transport ?? "") {
  const recipient = batch.recipients[supplier];
  const errors: string[] = [];
  const rows: CostRow[] = [];
  const current = new Map(needs.map(need => [need.key, need]));
  const used = new Set<string>();
  if (batch.currency !== "EUR") return { rows, errors: ["La reprise des coûts nécessite une offre en euros."] };
  if (!isValidDateOnly(recipient.date) || recipient.date > today)
    return { rows, errors: ["Vérifiez la date de l’offre dans Réponses et comparaison."] };
  if (recipient.validUntil && (!isValidDateOnly(recipient.validUntil) || recipient.validUntil < today))
    return { rows, errors: ["Offre expirée ou date de validité incorrecte."] };
  for (const [i, line] of batch.lines.entries()) {
    const article = recipient.articles[i];
    if (article.excluded) continue;
    const price = offerCents(article.price);
    const need = current.get(line.key);
    const reject = (reason: string) => errors.push(line.title + " · " + reason);
    if (!price) { reject("Prix manquant ou invalide"); continue; }
    if (!need || need.issue || provisionalDpgf(need) || line.provisional || !need.lines.length ||
      need.kind === "Kit" || need.kind === "Hors catalogue" || basisOf(need) !== line.basis ||
      !line.unit || line.unit !== need.unit || line.title !== need.title || line.details !== need.details ||
      JSON.stringify(line.lines) !== JSON.stringify(need.lines.map(l => l.id))) {
      reject("Rapprochement manuel requis"); continue;
    }
    if ((recipient.kind ?? "supply") !== "supply" || article.unitOnly || !packMatches(line.quantity,article.pack) || article.title !== line.title ||
        article.details !== line.details || article.ref || line.quantity !== need.estimate ||
        need.lines.some(l => l.quantity == null || l.quantity <= 0 || (l.kit && !l.coefficient))) {
      reject("Vérifier les caractéristiques ou les quantités"); continue;
    }
    const proof = costProof(batch, supplier, i);
    for (const target of need.lines) {
      if (target.priceable === false) { reject("Ligne non chiffrée dans le devis"); continue; }
      if (used.has(target.id)) return { rows: [], errors: ["Plusieurs prix pour la même ligne. Vérifiez la consultation."] };
      used.add(target.id);
      const old = target.cost.cents ?? 0;
      rows.push({ target, old, price, proof, marker: line.marker,
        protected: target.cost.cents != null && (!target.cost.catalogueProof || old === 0),
        identical: old === price && target.cost.supplier === recipient.supplier && target.cost.date === recipient.date &&
          (target.cost.siteTransport ?? "") === transport && target.cost.siteDocument === (proof || null) && target.cost.siteReference === (recipient.reference.trim() || null) });
    }
  }
  return { rows, errors };
}

export function costTotals(rows: CostRow[], selected: Set<string>) {
  const extended = (cents: number, qty: number) => new Decimal(cents).mul(qty).round();
  const before = rows.reduce((sum, r) => sum.plus(extended(r.old, r.target.quantity!)), new Decimal(0));
  const after = rows.reduce((sum, r) => sum.plus(extended(selected.has(r.target.id) ? r.price : r.old, r.target.quantity!)), new Decimal(0));
  return { before: before.toNumber(), after: after.toNumber(), delta: after.minus(before).toNumber() };
}

export function costPatches(rows: CostRow[], selected: Set<string>, items: readonly Item[], versionId: string,
  batch: Batch, supplier: number, transportIncluded: boolean | null) {
  const recipient = batch.recipients[supplier];
  const byId = new Map(items.map(item => [item.id, item]));
  const entries = [];
  for (const row of rows) {
    if (!selected.has(row.target.id)) continue;
    const item = byId.get(row.target.id);
    if (!item || item.version_id !== versionId || item.pricing_status !== "priced" ||
      item.item_type !== "line" || sourceIdentity(item) !== row.target.identity) return null;
    const prior = readSiteCostSource(item.fo_price_origin);
    if (row.identical && prior?.document === (row.proof || null) && prior.offer_reference === (recipient.reference.trim() || null)) return null;
    const origin = siteFoPriceOrigin({ supplier: recipient.supplier, offerReference: recipient.reference,
      offerDate: recipient.date, document: row.proof, transportIncluded });
    if (!origin) return null;
    entries.push({ itemId: item.id, expectedIdentity: row.target.identity,
      patch: { unit_price_ht_cents: row.price, selected_supplier_price_id: null, fo_price_origin: origin } });
  }
  return entries.length && entries.length === selected.size ? entries : null;
}
