import { describe, expect, it } from "vitest";

import { computeTaxCents } from "@/lib/money";

import {
  BILLING_CONTROLS,
  controlBilling,
  settleDocument,
  settleSheet,
  type BillingDocument,
  type BillingSheet,
  type DisplayedFigures,
} from "./billing-controls";

// Fictional documents, amounts in cents. The first one is the reconciliation case of TI-832:
// 12 000 € HT, 2 400 € de TVA, 720 € de retenue, 1 140 € d’avoir, 12 540 € à encaisser.
const invoice: BillingDocument = {
  id: "fac-014",
  reference: "FAC-2612-014",
  state: "issued",
  ht: 1_200_000,
  vat: 2000,
  retention: 500,
  paid: 0,
};
const credit = { id: "avo-003", invoiceId: invoice.id, reference: "AVO-2612-003", value: 114_000 };
const reconciliation: BillingSheet = { invoices: [invoice], credits: [credit] };
const situation: BillingDocument = { ...invoice, id: "sit-009", reference: "SIT-2612-009", state: "draft" };
const dispute: BillingDocument = { ...invoice, id: "fac-011", reference: "FAC-2611-011", state: "dispute" };

/** Every result that is not conforming, as « rule subject status ». */
function flagged(sheet: BillingSheet, displayed: DisplayedFigures) {
  return controlBilling(sheet, displayed)
    .filter((result) => result.status !== "ok")
    .map((result) => `${result.rule} ${result.subject} ${result.status}`)
    .sort();
}

type Figures = ReturnType<typeof settleSheet>;
type Case = { name: string; sheet?: BillingSheet; display?: (figures: Figures) => DisplayedFigures; flagged: string[] };

const F = invoice.reference;
const A = credit.reference;

// Each case alters either what is displayed for the reconciliation case, or the sheet itself.
const cases: Case[] = [
  {
    name: "a VAT amount one cent short",
    display: (f) => ({ ...f, documents: [{ ...f.documents[0], tax: 239_999 }] }),
    flagged: [`TVA-01 ${F} anomaly`],
  },
  {
    name: "a total that forgets the VAT",
    display: (f) => ({ ...f, documents: [{ ...f.documents[0], gross: 1_200_000 }] }),
    flagged: [`RAP-01 ${F} anomaly`, `TVA-02 ${F} anomaly`],
  },
  {
    name: "a retention computed on the amount before tax and carried everywhere",
    display: (f) => ({
      documents: [{ ...f.documents[0], retained: 60_000, net: 1_380_000, outstanding: 1_266_000 }],
      retentions: [{ sourceId: invoice.id, value: 60_000 }],
      receipts: [{ kind: "balance", sourceId: invoice.id, value: 1_266_000 }],
    }),
    flagged: [`ENC-02 ${F} anomaly`, `ENC-04 ${F} anomaly`, `RET-01 ${F} anomaly`, `RET-02 ${F} anomaly`, `RET-04 ${F} anomaly`],
  },
  {
    name: "a credit note left out of the balance",
    display: (f) => ({ ...f, documents: [{ ...f.documents[0], credited: 0, outstanding: 1_368_000 }] }),
    flagged: [`AVO-02 ${F} anomaly`, `ENC-02 ${F} anomaly`],
  },
  {
    name: "a credit note forecast as cash-in",
    display: (f) => ({ ...f, receipts: [...f.receipts, { kind: "balance", sourceId: credit.id, value: credit.value }] }),
    flagged: [`AVO-03 ${A} anomaly`],
  },
  {
    name: "a forecast of the whole invoice instead of its balance",
    display: (f) => ({ ...f, receipts: [{ kind: "balance", sourceId: invoice.id, value: 1_440_000 }] }),
    flagged: [`ENC-04 ${F} anomaly`],
  },
  {
    name: "a balance forecast twice",
    display: (f) => ({ ...f, receipts: [...f.receipts, ...f.receipts] }),
    flagged: [`ENC-04 ${F} anomaly`],
  },
  {
    name: "a retention missing from the guarantee register",
    display: (f) => ({ ...f, retentions: [] }),
    flagged: [`RET-04 ${F} anomaly`],
  },
  {
    name: "a retention split over two lines of the register",
    display: (f) => ({ ...f, retentions: [36_000, 36_000].map((value) => ({ sourceId: invoice.id, value })) }),
    flagged: [`RET-04 ${F} anomaly`],
  },
  {
    name: "a retention release forecast above the retention",
    display: (f) => ({ ...f, receipts: [...f.receipts, { kind: "retention", sourceId: invoice.id, value: 144_000 }] }),
    flagged: [`RET-05 ${F} anomaly`],
  },
  {
    name: "a balance that is not displayed",
    display: (f) => ({ ...f, documents: [{ ...f.documents[0], outstanding: null }] }),
    flagged: [`ENC-02 ${F} unchecked`, `RAP-01 ${F} unchecked`],
  },
  {
    name: "no guarantee register and no forecast to compare",
    display: (f) => ({ documents: f.documents }),
    flagged: [`AVO-03 ${A} unchecked`, `RET-04 ${F} unchecked`],
  },
  {
    name: "a document that is not displayed at all",
    display: (f) => ({ ...f, documents: [] }),
    flagged: ["AVO-02", "ENC-02", "RAP-01", "RET-01", "RET-02", "TVA-01", "TVA-02"].map((rule) => `${rule} ${F} unchecked`),
  },
  {
    name: "a receipt on a situation that is not invoiced yet",
    sheet: { invoices: [{ ...situation, paid: 100 }] },
    flagged: [`ENC-01 ${situation.reference} anomaly`],
  },
  {
    name: "a retention registered for a situation that is not invoiced yet",
    sheet: { invoices: [situation] },
    display: (f) => ({ ...f, retentions: [{ sourceId: situation.id, value: 72_000 }] }),
    flagged: [`RET-04 ${situation.reference} anomaly`],
  },
  {
    name: "receipts and credit notes above the net amount",
    sheet: { invoices: [{ ...invoice, paid: 1_300_000 }], credits: [credit] },
    flagged: [`ENC-03 ${F} anomaly`],
  },
  {
    name: "a credit note on a situation, on an unknown invoice, or worth nothing",
    sheet: {
      invoices: [invoice, situation],
      credits: [
        { ...credit, invoiceId: situation.id, reference: "AVO-1" },
        { ...credit, id: "avo-2", invoiceId: "nowhere", reference: "AVO-2" },
        { ...credit, id: "avo-3", reference: "AVO-3", value: 0 },
      ],
    },
    flagged: ["AVO-01 AVO-1 anomaly", "AVO-01 AVO-2 anomaly", "AVO-01 AVO-3 anomaly"],
  },
  {
    name: "fractional cents and a rate above 100 %",
    sheet: {
      invoices: [
        { ...invoice, ht: 1_200_000.5 },
        { ...dispute, vat: 10_001 },
      ],
    },
    flagged: [`SAI-01 ${dispute.reference} anomaly`, `SAI-01 ${F} anomaly`],
  },
  {
    name: "a credit note in fractional cents",
    sheet: { invoices: [invoice], credits: [{ ...credit, value: 0.5 }] },
    flagged: [`AVO-01 ${A} anomaly`, `SAI-01 ${F} anomaly`],
  },
  {
    name: "an unusual VAT rate and a retention above the legal cap",
    sheet: { invoices: [{ ...invoice, vat: 1960, retention: 1000 }] },
    flagged: [`RET-03 ${F} review`, `TVA-03 ${F} review`],
  },
  {
    name: "a disputed invoice counted in the forecast, balance and retention release",
    sheet: { invoices: [dispute] },
    display: (f) => ({
      ...f,
      receipts: [
        { kind: "balance", sourceId: dispute.id, value: 1_368_000 },
        { kind: "retention", sourceId: dispute.id, value: 72_000 },
      ],
    }),
    flagged: [`ENC-04 ${dispute.reference} anomaly`, `RET-05 ${dispute.reference} anomaly`],
  },
];

describe("billing controls", () => {
  it("finds the reconciliation case in invoicing, the guarantee register and the cash forecast", () => {
    const figures = settleSheet(reconciliation);

    expect(figures).toEqual({
      documents: [
        { id: invoice.id, tax: 240_000, gross: 1_440_000, retained: 72_000, net: 1_368_000, credited: 114_000, outstanding: 1_254_000 },
      ],
      retentions: [{ sourceId: invoice.id, value: 72_000 }],
      // The credit note lowers the balance to collect: it never shows as cash-in.
      receipts: [{ kind: "balance", sourceId: invoice.id, value: 1_254_000 }],
    });
    expect(flagged(reconciliation, figures)).toEqual([]);
    expect(controlBilling(reconciliation, figures).map((result) => result.rule)).toEqual([
      "SAI-01", "TVA-03", "RET-03", "ENC-03", "TVA-01", "TVA-02", "RET-01", "RET-02", "AVO-02", "ENC-02", "RAP-01",
      "RET-04", "AVO-01", "AVO-03", "ENC-04",
    ]);
  });

  it("accepts the release of a retention for its exact amount, once the invoice is settled", () => {
    const sheet = { invoices: [{ ...invoice, paid: 1_254_000 }], credits: [credit] };
    const figures = settleSheet(sheet);

    expect(figures.receipts).toEqual([]);
    expect(flagged(sheet, { ...figures, receipts: [{ kind: "retention", sourceId: invoice.id, value: 72_000 }] })).toEqual([]);
  });

  it.each(cases)("reports $name", ({ sheet = reconciliation, display = (figures) => figures, flagged: expected }) => {
    expect(flagged(sheet, display(settleSheet(sheet)))).toEqual(expected);
  });

  it("has an altered case for every control", () => {
    const reported = new Set(cases.flatMap((c) => c.flagged.map((line) => line.split(" ")[0])));

    expect([...reported].sort()).toEqual(Object.keys(BILLING_CONTROLS).sort());
  });

  it("keeps a disputed invoice in the guarantee register and out of the forecast", () => {
    expect(settleSheet({ invoices: [dispute, situation] })).toMatchObject({
      retentions: [{ sourceId: dispute.id, value: 72_000 }],
      receipts: [],
    });
  });

  it("rounds each amount to the nearest cent, half away from zero, up to a billion euros", () => {
    expect(settleDocument({ ...invoice, ht: 105, vat: 1000, paid: 10 })).toEqual({
      tax: 11,
      gross: 116,
      retained: 6,
      net: 110,
      credited: 0,
      outstanding: 100,
    });
    expect(settleDocument({ ...invoice, ht: 99_999_999_999 })).toMatchObject({
      tax: 20_000_000_000,
      gross: 119_999_999_999,
      retained: 6_000_000_000,
      net: 113_999_999_999,
    });
    expect(settleDocument({ ...invoice, ht: 100_000_000_001 })).toBeNull();
    expect(settleDocument({ ...invoice, paid: -1 })).toBeNull();
  });

  it("reconciles every document of a sweep and agrees with the tax rounding of orders and estimates", () => {
    const invoices: BillingDocument[] = [];
    const credits = [];
    for (const ht of [1, 3, 15, 25, 105, 995, 33_333, 1_234_567, 99_999_999_999]) {
      for (const vat of [0, 210, 550, 1000, 2000]) {
        for (const retention of [0, 250, 500]) {
          const id = `${ht}-${vat}-${retention}`;
          const net = settleDocument({ ...invoice, ht, vat, retention })!.net;
          const paid = Math.floor(net / 3);
          invoices.push({ id, reference: id, state: "issued", ht, vat, retention, paid });
          if (net - paid > 1) credits.push({ id: `avo-${id}`, invoiceId: id, reference: `AVO-${id}`, value: Math.floor((net - paid) / 2) });
        }
      }
    }
    const sheet = { invoices, credits };
    const figures = settleSheet(sheet);

    expect(flagged(sheet, figures)).toEqual([]);
    expect(figures.documents).toHaveLength(135);
    for (const [index, { tax, gross, retained, credited, outstanding }] of figures.documents.entries()) {
      const { ht, vat, retention, paid } = invoices[index];
      expect(tax).toBe(computeTaxCents(ht, vat));
      expect(retained).toBe(computeTaxCents(gross, retention));
      expect(retained + paid + credited + outstanding).toBe(ht + tax);
    }
  });
});
