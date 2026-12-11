import type { OrderBank, OrderTemplate } from "./templates";

export function previewTemplate(bank: OrderBank, id = bank.preferred): OrderTemplate {
  const selected = bank.models.find(m => m.id === id);
  if (!selected) throw new Error("Modèle de commande introuvable.");
  return { version: 1, company: bank.company, model: selected };
}

export function companyLines(c: OrderTemplate["company"]) {
  const identity = [c.name, c.form, c.capital && `au capital de ${c.capital} €`].filter(Boolean).join(" ");
  const numbers = [c.siren && `SIREN ${c.siren}`, c.registry && `RCS ${c.registry}`,
    c.siret && `SIRET établissement ${c.siret}`, c.vat && `TVA ${c.vat}`].filter(Boolean).join(" · ");
  return [identity, c.seat && `Siège social · ${c.seat}`, numbers, c.additional].filter(Boolean);
}

/** The supplier may quote a different unit from the estimate quantity. */
export function priceUnitNote(line: { unit: string | null; priceUnit?: string | null; pricePer?: number }) {
  const basis = line.priceUnit?.trim();
  if (!basis) return "Unité du prix à confirmer";
  if (basis === line.unit?.trim()) return null;
  return line.pricePer && line.pricePer > 1 ? basis : `par ${basis}`;
}
