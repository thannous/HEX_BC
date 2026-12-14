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
  /** Where giving the retention back stands. Absent when the sheet does not follow it. */
  release?: "watch" | "blocked" | "confirmed" | "released";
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

/** A line of the register or of the forecast, named by the document it comes from. */
export type DisplayedLine = { sourceId: string; value: number | null };

/**
 * What a screen, an export or a forecast shows. A line that names no document of the sheet is another
 * guarantee or another flow, and a displayed document the sheet does not have cannot be recomputed: both
 * are left alone. A document shown twice is controlled twice.
 */
export type DisplayedFigures = {
  documents: readonly DisplayedDocument[];
  /** Guarantee register: the retention withheld on each issued document. A released one may have left it. */
  retentions?: readonly DisplayedLine[];
  /** Expected cash-in: the balance of a document, or its retention given back. */
  receipts?: readonly (DisplayedLine & { kind: "balance" | "retention" })[];
};

export const BILLING_CONTROLS = {
  "SAI-01": {
    family: "Saisie",
    title: "Saisie exploitable",
    formula: "Identifiant unique. Montants entiers en centimes, de zéro à un milliard d’euros. Taux de 0 à 100 %.",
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
    formula: "Taux de 20 %, 10 %, 5,5 %, 2,1 %, ou 0 % en autoliquidation ou en exonération.",
    source: "Taux en vigueur en France continentale, vérifiés le 14 décembre 2026.",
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
    source: "Loi n° 71-584 du 16 juillet 1971, article 1er.",
  },
  "RET-04": {
    family: "Retenues",
    title: "Registre des garanties",
    formula:
      "La retenue d’une pièce émise figure une seule fois, pour son montant. Une retenue restituée peut en être sortie. Une situation à facturer n’y figure pas.",
    source: "Pièces émises et registre des garanties.",
  },
  "RET-05": {
    family: "Retenues",
    title: "Restitution prévue",
    formula:
      "Une restitution prévue égale la retenue de la facture émise, hors litige, et n’est comptée qu’une fois. Quand la feuille suit les restitutions, seule une restitution confirmée est attendue.",
    source: "Pièces émises et prévision de trésorerie.",
  },
  "AVO-01": {
    family: "Avoirs",
    title: "Rattachement de l’avoir",
    formula: "Avoir de montant positif, saisi une seule fois sous son propre identifiant, imputé sur une facture émise.",
    source: "Avoirs saisis et état de la facture.",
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
    formula: "Un avoir réduit le solde de sa facture. Aucune ligne de la prévision ne porte un avoir.",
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
    formula:
      "Un encaissement prévu égale le reste à encaisser de la facture émise, hors litige. Il est compté une seule fois.",
    source: "Pièces émises et prévision de trésorerie.",
  },
  "RAP-01": {
    family: "Rapprochement",
    title: "Rapprochement de la pièce",
    formula: "TTC affiché = retenue + règlements reçus + avoirs imputés + reste à encaisser.",
    source: "Montants affichés de la pièce et règlements saisis.",
  },
} as const satisfies Record<string, { family: string; title: string; formula: string; source: string }>;

export type BillingControlId = keyof typeof BILLING_CONTROLS;

export type BillingControlResult = {
  rule: BillingControlId;
  /** Reference and id of the document or credit note the control ran on. */
  subject: string;
  subjectId: string;
  /** « review » is unusual and may be right; « unchecked » lacked the figure to compare. */
  status: "ok" | "anomaly" | "review" | "unchecked";
  /** In cents, when the control compares two amounts. */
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
const countBy = <Row>(rows: readonly Row[], key: (row: Row) => string) => {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(key(row), (counts.get(key(row)) ?? 0) + 1);
  return counts;
};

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

/** Each document with its amounts: null when an entry is wrong, or when another document shares its id. */
function settle(sheet: BillingSheet): [BillingDocument, Settlement | null][] {
  const credited = new Map<string, number>();
  const entered = new Set<string>();
  for (const { id, invoiceId, value } of sheet.credits ?? []) {
    // A credit note entered twice counts once: AVO-01 reports the repeat.
    if (entered.has(id)) continue;
    entered.add(id);
    // A credit note without an exact amount leaves its invoice uncomputed: it is never read as zero.
    credited.set(invoiceId, (credited.get(invoiceId) ?? 0) + (isAmount(value) ? value : Number.NaN));
  }
  const uses = countBy(sheet.invoices, (document) => document.id);
  return sheet.invoices.map((document) => [
    document,
    uses.get(document.id) === 1 ? settleDocument(document, credited.get(document.id) ?? 0) : null,
  ]);
}

/**
 * The reference figures of a sheet: the amounts of each document, the retentions its guarantee register
 * lists, and the balances a cash forecast may show, one per issued invoice that is still owed. Retention
 * releases depend on their confirmation and their date: the forecast adds them, RET-05 controls them.
 */
export function settleSheet(sheet: BillingSheet) {
  const documents: (Settlement & { id: string })[] = [];
  const retentions: { sourceId: string; value: number }[] = [];
  const receipts: { kind: "balance"; sourceId: string; value: number }[] = [];
  for (const [{ id, state }, amounts] of settle(sheet)) {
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
type Subject = { id: string; reference: string };
const missing = (value: Shown): value is null | undefined => value === null || value === undefined;
/** The total of the lines, or null as soon as one of them shows no amount. */
const total = (lines: readonly DisplayedLine[]) =>
  lines.reduce<number | null>((sum, { value }) => (sum === null || missing(value) ? null : sum + value), 0);

/**
 * Runs every control of BILLING_CONTROLS that applies and returns their results, the conforming ones
 * included: one per control and document or credit note, and one per line for a document displayed twice
 * or a receipt forecast twice. Each displayed figure is compared with its own recomputation, so a wrong
 * VAT amount carried into the total shows on both. A wrong entry of the sheet never throws: SAI-01 reports it.
 */
export function controlBilling(sheet: BillingSheet, displayed: DisplayedFigures): BillingControlResult[] {
  const results: BillingControlResult[] = [];
  const report = (
    rule: BillingControlId,
    { id, reference }: Subject,
    status: BillingControlResult["status"],
    amounts: { expected?: number; found?: number } = {},
  ) => results.push({ rule, subject: reference, subjectId: id, status, ...amounts });
  const verdict = (rule: BillingControlId, subject: Subject, conforms: boolean, otherwise: "anomaly" | "review") =>
    report(rule, subject, conforms ? "ok" : otherwise);
  // A line that should not be there is an anomaly whatever it is worth, and even when its amount is not shown.
  const compare = (rule: BillingControlId, subject: Subject, expected: number, found: Shown, misplaced = false) => {
    if (missing(found)) return report(rule, subject, misplaced ? "anomaly" : "unchecked", { expected });
    return report(rule, subject, found === expected && !misplaced ? "ok" : "anomaly", { expected, found });
  };

  const known = new Map<string, { document: BillingDocument; amounts: Settlement }>();
  for (const [document, amounts] of settle(sheet)) {
    const { id, state, vat, retention, paid, release } = document;
    verdict("SAI-01", document, amounts !== null, "anomaly");
    if (!amounts) continue;
    known.set(id, { document, amounts });

    verdict("TVA-03", document, USUAL_VAT_BP.has(vat), "review");
    verdict("RET-03", document, retention <= RETENTION_CAP_BP, "review");
    verdict("ENC-03", document, amounts.outstanding >= 0, "anomaly");
    if (state === "draft") compare("ENC-01", document, 0, paid);

    const shown = displayed.documents.filter((figures) => figures.id === id);
    for (const figures of shown.length > 0 ? shown : [undefined]) {
      for (const [rule, figure] of FIGURE_CONTROLS) compare(rule, document, amounts[figure], figures?.[figure]);
      // The identity holds on the displayed figures themselves, whatever their recomputation says.
      const { gross, retained, credited, outstanding } = figures ?? {};
      if (missing(gross) || missing(retained) || missing(credited) || missing(outstanding)) {
        report("RAP-01", document, "unchecked");
      } else {
        compare("RAP-01", document, retained + paid + credited + outstanding, gross);
      }
    }

    // A line worth nothing withholds nothing. A retention given back may have left the register.
    const lines = displayed.retentions?.filter((line) => line.sourceId === id && line.value !== 0);
    const gone = state === "draft" || (release === "released" && lines?.length === 0);
    const due = gone ? 0 : amounts.retained;
    if (due > 0 || lines?.length) {
      compare("RET-04", document, due, lines && total(lines), lines && lines.length !== (due > 0 ? 1 : 0));
    }
  }

  const documents = new Map(sheet.invoices.map((document) => [document.id, document]));
  const credits = sheet.credits ?? [];
  const uses = countBy([...sheet.invoices, ...credits], (row) => row.id);
  for (const credit of credits) {
    const { id, invoiceId, value } = credit;
    const target = documents.get(invoiceId);
    const attached = target !== undefined && target.state !== "draft";
    verdict("AVO-01", credit, isAmount(value) && value > 0 && uses.get(id) === 1 && attached, "anomaly");
    // Under the id of a document, the lines of the credit note cannot be told from the document's own.
    if (displayed.receipts && !documents.has(id)) {
      verdict("AVO-03", credit, displayed.receipts.every((receipt) => receipt.sourceId !== id), "anomaly");
    } else {
      report("AVO-03", credit, "unchecked");
    }
  }

  const counted = new Set<string>();
  for (const { kind, sourceId, value } of displayed.receipts ?? []) {
    const { document, amounts } = known.get(sourceId) ?? {};
    if (!document || !amounts) continue;
    const first = !counted.has(kind + sourceId);
    counted.add(kind + sourceId);
    // Only a confirmed release is expected, when the sheet follows releases at all.
    const confirmed = document.release === undefined || document.release === "confirmed";
    const expected = document.state === "issued" && first && (kind === "balance" || confirmed);
    const due = kind === "balance" ? amounts.outstanding : amounts.retained;
    // A line worth nothing forecasts nothing, wherever it stands.
    compare(kind === "balance" ? "ENC-04" : "RET-05", document, expected ? Math.max(due, 0) : 0, value, !expected && value !== 0);
  }
  return results;
}
