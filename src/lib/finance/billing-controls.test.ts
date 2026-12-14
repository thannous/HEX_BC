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
    name: "a disputed invoice counted in the forecast, balance and confirmed retention release",
    sheet: { invoices: [{ ...dispute, release: "confirmed" }] },
    display: (f) => ({
      ...f,
      receipts: [
        { kind: "balance", sourceId: dispute.id, value: 1_368_000 },
        { kind: "retention", sourceId: dispute.id, value: 72_000 },
      ],
    }),
    flagged: [`ENC-04 ${dispute.reference} anomaly`, `RET-05 ${dispute.reference} anomaly`],
  },
  {
    name: "a credit note whose amount is unknown",
    sheet: { invoices: [invoice], credits: [{ ...credit, value: null as unknown as number }] },
    flagged: [`AVO-01 ${A} anomaly`, `SAI-01 ${F} anomaly`],
  },
  {
    name: "a credit note entered twice, counted once",
    sheet: { invoices: [invoice], credits: [credit, credit] },
    display: () => settleSheet(reconciliation),
    flagged: [`AVO-01 ${A} anomaly`, `AVO-01 ${A} anomaly`],
  },
  {
    name: "two documents under one id",
    sheet: { invoices: [invoice, { ...dispute, id: invoice.id }] },
    flagged: [`SAI-01 ${dispute.reference} anomaly`, `SAI-01 ${F} anomaly`],
  },
  {
    name: "a document displayed twice, once with a wrong VAT amount",
    display: (f) => ({ ...f, documents: [{ ...f.documents[0], tax: 1 }, f.documents[0]] }),
    flagged: [`TVA-01 ${F} anomaly`],
  },
  {
    name: "a register line and a forecast line without their amount",
    display: (f) => ({
      ...f,
      retentions: [{ sourceId: invoice.id, value: null }],
      receipts: [{ kind: "balance", sourceId: invoice.id, value: null }],
    }),
    flagged: [`ENC-04 ${F} unchecked`, `RET-04 ${F} unchecked`],
  },
  {
    name: "a retention release forecast twice",
    display: (f) => ({ ...f, receipts: [1, 2].map(() => ({ kind: "retention", sourceId: invoice.id, value: 72_000 })) }),
    flagged: [`RET-05 ${F} anomaly`],
  },
  {
    name: "a retention release that is watched, blocked or already made",
    sheet: {
      invoices: [
        { ...invoice, release: "watch" },
        { ...dispute, state: "issued", release: "released" },
        { ...situation, state: "issued", release: "blocked" },
      ],
    },
    display: (f) => ({
      ...f,
      receipts: [
        ...f.receipts,
        ...[invoice, dispute, situation].map(({ id }) => ({ kind: "retention" as const, sourceId: id, value: 72_000 })),
      ],
    }),
    flagged: [`RET-05 ${dispute.reference} anomaly`, `RET-05 ${F} anomaly`, `RET-05 ${situation.reference} anomaly`],
  },
  {
    name: "a forecast on a situation that is not invoiced yet",
    sheet: { invoices: [situation] },
    display: (f) => ({ ...f, receipts: [{ kind: "balance", sourceId: situation.id, value: 1_368_000 }] }),
    flagged: [`ENC-04 ${situation.reference} anomaly`],
  },
  {
    name: "the negative balance of an overpaid invoice forecast as cash-in",
    sheet: { invoices: [{ ...invoice, paid: 1_400_000 }] },
    display: (f) => ({ ...f, receipts: [{ kind: "balance", sourceId: invoice.id, value: -32_000 }] }),
    flagged: [`ENC-03 ${F} anomaly`, `ENC-04 ${F} anomaly`],
  },
  {
    name: "a wrong entry alone, whatever the forecast says of its document",
    sheet: { invoices: [{ ...invoice, paid: -1 }] },
    display: (f) => ({ ...f, receipts: [{ kind: "balance", sourceId: invoice.id, value: 1 }] }),
    flagged: [`SAI-01 ${F} anomaly`],
  },
  {
    name: "a credit note forecast as a retention release",
    display: (f) => ({ ...f, receipts: [...f.receipts, { kind: "retention", sourceId: credit.id, value: 0 }] }),
    flagged: [`AVO-03 ${A} anomaly`],
  },
  {
    name: "lines that should not be there, even without their amount",
    sheet: { invoices: [invoice, situation], credits: [credit] },
    display: (f) => ({
      ...f,
      retentions: [...f.retentions, { sourceId: invoice.id, value: null }, { sourceId: situation.id, value: null }],
      receipts: [...f.receipts, ...[invoice, situation].map(({ id }) => ({ kind: "balance" as const, sourceId: id, value: null }))],
    }),
    flagged: [
      `ENC-04 ${F} anomaly`,
      `ENC-04 ${situation.reference} anomaly`,
      `RET-04 ${F} anomaly`,
      `RET-04 ${situation.reference} anomaly`,
    ],
  },
  {
    name: "a credit note under the id of a document",
    sheet: { invoices: [invoice], credits: [{ ...credit, id: invoice.id }] },
    flagged: [`AVO-01 ${A} anomaly`, `AVO-03 ${A} unchecked`],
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

  it("orients each result: what the entries give, what is displayed, and on which document", () => {
    const figures = settleSheet(reconciliation);
    const results = controlBilling(reconciliation, { ...figures, documents: [{ ...figures.documents[0], gross: 1_200_000 }] });

    expect(results.filter((result) => result.status === "anomaly")).toEqual([
      { rule: "TVA-02", subject: F, subjectId: invoice.id, status: "anomaly", expected: 1_440_000, found: 1_200_000 },
      { rule: "RAP-01", subject: F, subjectId: invoice.id, status: "anomaly", expected: 1_440_000, found: 1_200_000 },
    ]);
  });

  it("accepts the balance and the confirmed release of one invoice side by side", () => {
    const sheet = { invoices: [{ ...invoice, release: "confirmed" as const }], credits: [credit] };
    const figures = settleSheet(sheet);
    const release = { kind: "retention" as const, sourceId: invoice.id, value: 72_000 };

    expect(flagged(sheet, { ...figures, receipts: [...figures.receipts, release] })).toEqual([]);
    expect(flagged(reconciliation, { ...figures, receipts: [release] })).toEqual([]);
  });

  it("accepts an invoice settled to the cent and forecasts nothing more for it", () => {
    const sheet = { invoices: [{ ...invoice, paid: 1_254_000 }], credits: [credit] };
    const figures = settleSheet(sheet);

    expect(figures.documents[0].outstanding).toBe(0);
    expect(figures.receipts).toEqual([]);
    expect(flagged(sheet, figures)).toEqual([]);
  });

  it("accepts a credit note on a disputed invoice", () => {
    const sheet = { invoices: [dispute], credits: [{ ...credit, invoiceId: dispute.id }] };

    expect(flagged(sheet, settleSheet(sheet))).toEqual([]);
  });

  it("lets a released retention stay in the register or leave it, and ignores a line worth nothing", () => {
    const sheet = { invoices: [{ ...invoice, release: "released" as const }, { ...dispute, retention: 0 }] };
    const figures = settleSheet(sheet);
    const nothing = { sourceId: dispute.id, value: 0 };

    expect(figures.retentions).toEqual([{ sourceId: invoice.id, value: 72_000 }]);
    expect(flagged(sheet, { ...figures, retentions: [...figures.retentions, nothing] })).toEqual([]);
    expect(flagged(sheet, { ...figures, retentions: [nothing] })).toEqual([]);
    expect(flagged(sheet, { ...figures, retentions: [{ sourceId: invoice.id, value: 36_000 }] })).toEqual([
      `RET-04 ${F} anomaly`,
    ]);
    expect(flagged(sheet, { documents: figures.documents, receipts: figures.receipts })).toEqual([`RET-04 ${F} unchecked`]);
    // A forecast line worth nothing forecasts nothing, even on a dispute or a released retention.
    const empty = [invoice, dispute].map(({ id }) => ({ kind: "retention" as const, sourceId: id, value: 0 }));
    expect(flagged(sheet, { ...figures, receipts: [...figures.receipts, ...empty] })).toEqual([]);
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
    expect(settleDocument({ ...invoice, ht: 100_000_000_000, vat: 10_000, retention: 10_000 })).toMatchObject({
      tax: 100_000_000_000,
      retained: 200_000_000_000,
      net: 0,
    });
    for (const wrong of [{ ht: 100_000_000_001 }, { vat: 10_001 }, { retention: 10_001 }, { paid: -1 }, { ht: 0.5 }]) {
      expect(settleDocument({ ...invoice, ...wrong })).toBeNull();
    }
    expect(settleDocument(invoice, 100_000_000_001)).toBeNull();
  });

  it("agrees over a sweep with amounts recomputed the way orders and estimates round their tax", () => {
    const invoices: BillingDocument[] = [];
    const credits = [];
    for (const ht of [1, 3, 15, 25, 105, 995, 33_333, 1_234_567, 99_999_999_999]) {
      for (const vat of [0, 210, 550, 1000, 2000]) {
        for (const retention of [0, 250, 500]) {
          const id = `${ht}-${vat}-${retention}`;
          const gross = ht + computeTaxCents(ht, vat);
          const net = gross - computeTaxCents(gross, retention);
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
    for (const [index, document] of figures.documents.entries()) {
      const { id, ht, vat, retention, paid } = invoices[index];
      const tax = computeTaxCents(ht, vat);
      const retained = computeTaxCents(ht + tax, retention);
      const credited = credits.find((credit) => credit.invoiceId === id)?.value ?? 0;
      const outstanding = ht + tax - retained - paid - credited;
      expect(document).toEqual({ id, tax, gross: ht + tax, retained, net: ht + tax - retained, credited, outstanding });
      expect(outstanding).toBeGreaterThan(0);
    }
  });
});
