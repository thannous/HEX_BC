import type { DocumentNumbers, Plan } from "./plan";

export const financeSeries = {
  SIT: {
    title: "Situation de travaux",
    rule: "Une situation à facturer reçoit son numéro au premier enregistrement. Il reste visible lorsque la facture est saisie.",
  },
  FAC: {
    title: "Facture",
    rule: "Le suivi d’une facture émise reçoit un numéro distinct de celui de la situation. Un règlement ou un litige conserve ce numéro.",
  },
  AVO: {
    title: "Avoir",
    rule: "Chaque avoir imputé à une facture émise reçoit son propre numéro. Il réduit le solde de la facture sans créer d’encaissement.",
  },
} as const;
export type FinanceSeries = keyof typeof financeSeries;
export const financeKinds = Object.keys(financeSeries) as FinanceSeries[];

// Disposable numbers for the example only. The real counters are database-owned.
export function previewExampleNumbers(plan: Plan, previous: DocumentNumbers = {}): DocumentNumbers {
  const result = { ...previous };
  const counts = { SIT: 0, FAC: 0, AVO: 0 };
  for (const row of Object.values(previous)) for (const key of financeKinds) if (row[key]) counts[key]++;
  function assign(id: string, key: FinanceSeries) {
    if (!result[id]?.[key]) result[id] = { ...result[id], [key]: "BRL-" + key + "-2612-" + ++counts[key] };
  }
  for (const i of plan.invoices) assign(i.id, i.state === "draft" ? "SIT" : "FAC");
  for (const c of plan.credits ?? []) assign(c.id, "AVO");
  return result;
}
