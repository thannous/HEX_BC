import type { DocumentNumbers, Plan } from "./plan";

export const financeSeries = {
  SIT: {
    title: "Situation de travaux",
    rule: "Numéro donné au premier enregistrement.",
  },
  FAC: {
    title: "Facture",
    rule: "Numéro distinct de celui de la situation.",
  },
  AVO: {
    title: "Avoir",
    rule: "Un numéro par avoir ; il réduit le solde sans encaissement.",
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
