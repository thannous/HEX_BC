import { roundHalfAwayFromZero } from "@/lib/money";

// TI-835. What a billing sheet must show, recomputed from its entries alone, and the controls that compare
// it with what a screen, an export or a cash forecast actually shows. Amounts are integer cents, rates are
// basis points (2000 = 20 %). Nothing here reads or writes data.

export type BillingDocument = {
  id: string;
  reference: string;
  /** A draft is a « situation à facturer »: nothing is due on it yet. */
  state: "draft" | "issued" | "dispute";
  ht: number;
  vat: number;
  /** Retention rate, applied to the amount including tax. */
  retention: number;
  /** Receipts already banked for this document. */
  paid: number;
};

/** A credit note: an amount including tax taken off the balance of one issued document. */
export type CreditNote = { id: string; invoiceId: string; reference: string; value: number };

export type BillingSheet = { invoices: readonly BillingDocument[]; credits?: readonly CreditNote[] };

export type Settlement = {
  tax: number;
  gross: number;
  retained: number;
  net: number;
  credited: number;
  outstanding: number;
};

/** A figure that is not shown is null or absent. It is never read as zero. */
export type DisplayedDocument = { id: string } & { [Figure in keyof Settlement]?: number | null };

export type DisplayedFigures = {
  documents: readonly DisplayedDocument[];
  /** Guarantee register: the retentions held, each named by the document it was withheld on. */
  retentions?: readonly { sourceId: string; value: number }[];
  /** Expected cash-in: the balance of a document, or the release of its retention. */
  receipts?: readonly { kind: "balance" | "retention"; sourceId: string; value: number }[];
};

export const BILLING_CONTROLS = {
  "SAI-01": {
    family: "Saisie",
    title: "Montants exploitables",
    formula: "Montants entiers en centimes, de zéro à un milliard d’euros. Taux de 0 à 100 %.",
    source: "Saisie de la pièce et de ses avoirs.",
  },
  "TVA-01": {
    family: "TVA",
    title: "Montant de TVA",
    formula: "HT × taux de TVA, arrondi au centime. Le demi-centime monte au centime supérieur.",
    source: "Montant HT et taux de TVA de la pièce.",
  },
  "TVA-02": {
    family: "TVA",
    title: "Total TTC",
    formula: "HT + TVA.",
    source: "Montant HT et taux de TVA de la pièce.",
  },
  "TVA-03": {
    family: "TVA",
    title: "Taux de TVA usuel",
    formula: "Taux de 20 %, 10 %, 5,5 %, 2,1 % ou 0 % en autoliquidation.",
    source: "Taux en vigueur en France métropolitaine, vérifiés le 14 décembre 2026.",
  },
  "RET-01": {
    family: "Retenues",
    title: "Retenue de garantie",
    formula: "TTC × taux de retenue, arrondi au centime. Le demi-centime monte au centime supérieur.",
    source: "Total TTC et taux de retenue de la pièce.",
  },
  "RET-02": {
    family: "Retenues",
    title: "Net à payer",
    formula: "TTC − retenue de garantie.",
    source: "Total TTC et taux de retenue de la pièce.",
  },
  "RET-03": {
    family: "Retenues",
    title: "Plafond de la retenue",
    formula: "Taux de retenue inférieur ou égal à 5 %.",
    source: "Loi n° 71-584 du 16 juillet 1971, article 1.",
  },
  "RET-04": {
    family: "Retenues",
    title: "Registre des garanties",
    formula: "La retenue d’une pièce émise figure une seule fois, pour son montant. Une situation à facturer n’y figure pas.",
    source: "Pièces émises et registre des garanties.",
  },
  "RET-05": {
    family: "Retenues",
    title: "Restitution prévue",
    formula: "Restitution prévue = retenue de la facture émise, une seule fois, hors litige.",
    source: "Pièces émises et prévision de trésorerie.",
  },
  "AVO-01": {
    family: "Avoirs",
    title: "Rattachement de l’avoir",
    formula: "Avoir de montant positif, imputé sur une facture émise.",
    source: "Avoirs saisis.",
  },
  "AVO-02": {
    family: "Avoirs",
    title: "Avoirs imputés",
    formula: "Somme des avoirs rattachés à la pièce.",
    source: "Avoirs saisis.",
  },
  "AVO-03": {
    family: "Avoirs",
    title: "Avoir sans encaissement",
    formula: "Un avoir réduit le solde de sa facture. Il ne crée aucun encaissement.",
    source: "Avoirs saisis et prévision de trésorerie.",
  },
  "ENC-01": {
    family: "Encaissements",
    title: "Situation à facturer sans règlement",
    formula: "Aucun règlement reçu sur une situation à facturer.",
    source: "Règlements saisis sur la pièce.",
  },
  "ENC-02": {
    family: "Encaissements",
    title: "Reste à encaisser",
    formula: "Net à payer − règlements reçus − avoirs imputés.",
    source: "Règlements saisis sur la pièce et avoirs saisis.",
  },
  "ENC-03": {
    family: "Encaissements",
    title: "Solde jamais négatif",
    formula: "Règlements reçus + avoirs imputés ≤ net à payer.",
    source: "Règlements saisis sur la pièce et avoirs saisis.",
  },
  "ENC-04": {
    family: "Encaissements",
    title: "Prévision d’encaissement",
    formula: "Encaissement prévu = reste à encaisser de la facture émise, une seule fois, hors litige.",
    source: "Pièces émises et prévision de trésorerie.",
  },
  "RAP-01": {
    family: "Rapprochement",
    title: "Rapprochement de la pièce",
    formula: "TTC = retenue + règlements reçus + avoirs imputés + reste à encaisser.",
    source: "Montants affichés de la pièce et règlements saisis.",
  },
} as const satisfies Record<string, { family: string; title: string; formula: string; source: string }>;

export type BillingControlId = keyof typeof BILLING_CONTROLS;

export type BillingControlResult = {
  rule: BillingControlId;
  /** Reference of the document or credit note the control ran on. */
  subject: string;
  /** « review » is unusual and may be right; « unchecked » lacked the figure to compare. */
  status: "ok" | "anomaly" | "review" | "unchecked";
  expected?: number;
  found?: number;
};

// One billion euros: every sum and every amount × rate product below stays an exact integer.
const MAX_AMOUNT_CENTS = 100_000_000_000;
const MAX_RATE_BP = 10_000;
const USUAL_VAT_BP = new Set([2000, 1000, 550, 210, 0]);
const RETENTION_CAP_BP = 500;

const isAmount = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= MAX_AMOUNT_CENTS;
const isRate = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= MAX_RATE_BP;
const share = (amountCents: number, rateBp: number) =>
  Number(roundHalfAwayFromZero(BigInt(amountCents) * BigInt(rateBp), BigInt(MAX_RATE_BP)));

/** The amounts of one document, or null when its entries cannot be computed exactly. */
export function settleDocument(document: BillingDocument, credited = 0): Settlement | null {
  const { ht, vat, retention, paid } = document;
  if (![ht, paid, credited].every(isAmount) || !isRate(vat) || !isRate(retention)) return null;
  const tax = share(ht, vat);
  const gross = ht + tax;
  const retained = share(gross, retention);
  const net = gross - retained;
  return { tax, gross, retained, net, credited, outstanding: net - paid - credited };
}

function settlements(sheet: BillingSheet) {
  const credited = new Map<string, number>();
  for (const credit of sheet.credits ?? []) {
    credited.set(credit.invoiceId, (credited.get(credit.invoiceId) ?? 0) + credit.value);
  }
  return new Map(sheet.invoices.map((d) => [d.id, settleDocument(d, credited.get(d.id) ?? 0)]));
}

/** The reference figures of a sheet: what its documents, guarantee register and cash forecast must show. */
export function settleSheet(sheet: BillingSheet) {
  const settled = settlements(sheet);
  const documents: (Settlement & { id: string })[] = [];
  const retentions: { sourceId: string; value: number }[] = [];
  const receipts: { kind: "balance"; sourceId: string; value: number }[] = [];
  for (const { id, state } of sheet.invoices) {
    const amounts = settled.get(id);
    if (!amounts) continue;
    documents.push({ id, ...amounts });
    if (state !== "draft" && amounts.retained > 0) retentions.push({ sourceId: id, value: amounts.retained });
    // A dispute is still owed, but nobody can count on its date: it stays out of the forecast.
    if (state === "issued" && amounts.outstanding > 0) {
      receipts.push({ kind: "balance", sourceId: id, value: amounts.outstanding });
    }
  }
  return { documents, retentions, receipts } satisfies DisplayedFigures;
}

const FIGURE_CONTROLS = [
  ["TVA-01", "tax"],
  ["TVA-02", "gross"],
  ["RET-01", "retained"],
  ["RET-02", "net"],
  ["AVO-02", "credited"],
  ["ENC-02", "outstanding"],
] as const;

type Shown = number | null | undefined;
const missing = (value: Shown): value is null | undefined => value === null || value === undefined;
const sumFor = (rows: readonly { sourceId: string; value: number }[], sourceId: string) =>
  rows.reduce((total, row) => (row.sourceId === sourceId ? total + row.value : total), 0);

/**
 * Runs every control of BILLING_CONTROLS that applies and returns one result per control and subject,
 * the conforming ones included. Each displayed figure is compared with its own recomputation, so a wrong
 * VAT amount carried into the total shows on both. A wrong entry never throws: SAI-01 reports it.
 */
export function controlBilling(sheet: BillingSheet, displayed: DisplayedFigures): BillingControlResult[] {
  const results: BillingControlResult[] = [];
  const verdict = (rule: BillingControlId, subject: string, conforms: boolean, otherwise: "anomaly" | "review") =>
    results.push({ rule, subject, status: conforms ? "ok" : otherwise });
  const compare = (rule: BillingControlId, subject: string, expected: number, found: Shown, conforms = found === expected) =>
    results.push(
      missing(found)
        ? { rule, subject, status: "unchecked", expected }
        : { rule, subject, status: conforms ? "ok" : "anomaly", expected, found },
    );

  const settled = settlements(sheet);
  const documents = new Map(sheet.invoices.map((d) => [d.id, d]));
  const shown = new Map(displayed.documents.map((d) => [d.id, d]));

  for (const { id, reference, state, vat, retention, paid } of sheet.invoices) {
    const amounts = settled.get(id);
    verdict("SAI-01", reference, Boolean(amounts), "anomaly");
    if (!amounts) continue;

    verdict("TVA-03", reference, USUAL_VAT_BP.has(vat), "review");
    verdict("RET-03", reference, retention <= RETENTION_CAP_BP, "review");
    verdict("ENC-03", reference, amounts.outstanding >= 0, "anomaly");
    if (state === "draft") compare("ENC-01", reference, 0, paid);

    const figures = shown.get(id);
    for (const [rule, figure] of FIGURE_CONTROLS) compare(rule, reference, amounts[figure], figures?.[figure]);
    // The identity holds on the displayed figures themselves, whatever their recomputation says.
    const { gross, retained, credited, outstanding } = figures ?? {};
    if (missing(gross) || missing(retained) || missing(credited) || missing(outstanding)) {
      results.push({ rule: "RAP-01", subject: reference, status: "unchecked" });
    } else {
      compare("RAP-01", reference, gross, retained + paid + credited + outstanding);
    }

    const due = state === "draft" ? 0 : amounts.retained;
    const held = displayed.retentions?.filter((line) => line.sourceId === id);
    if (due > 0 || held?.length) {
      compare("RET-04", reference, due, held && sumFor(held, id), held?.length === (due > 0 ? 1 : 0) && sumFor(held, id) === due);
    }
  }

  for (const { id, invoiceId, reference, value } of sheet.credits ?? []) {
    const target = documents.get(invoiceId);
    verdict("AVO-01", reference, isAmount(value) && value > 0 && target !== undefined && target.state !== "draft", "anomaly");
    compare("AVO-03", reference, 0, displayed.receipts && sumFor(displayed.receipts, id));
  }

  const counted = new Set<string>();
  for (const { kind, sourceId, value } of displayed.receipts ?? []) {
    const document = documents.get(sourceId);
    const amounts = settled.get(sourceId);
    if (!document || !amounts) continue;
    const first = !counted.has(kind + sourceId);
    counted.add(kind + sourceId);
    const due = kind === "balance" ? amounts.outstanding : amounts.retained;
    const expected = document.state === "issued" && first ? Math.max(due, 0) : 0;
    compare(kind === "balance" ? "ENC-04" : "RET-05", document.reference, expected, value);
  }
  return results;
}
