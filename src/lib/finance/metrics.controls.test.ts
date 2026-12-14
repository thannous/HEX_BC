import { describe, expect, it } from "vitest";

import { controlBilling, settleSheet, type DisplayedFigures } from "./billing-controls";
import { examplePlan } from "./example";
import { after, calculate } from "./metrics";
import { planSchema, type Plan } from "./plan";

const id = (n: number) => "490cab74-8a12-4876-8c30-" + String(n).padStart(12, "0");

// What the worksheet shows, read the way the billing controls expect it. The
// register is either complete or limited to the retentions still held.
function displayed(plan: Plan, options: { delayed?: string; heldOnly?: boolean } = {}): DisplayedFigures {
  const m = calculate(plan, options.delayed);
  const register = options.heldOnly ? m.retained : m.guarantees.filter((g) => g.kind === "retention");
  return {
    documents: m.invoices,
    retentions: register.map((g) => ({ sourceId: g.id, value: g.value })),
    receipts: m.weeks
      .flatMap((week) => week.movements)
      .map((flow) =>
        flow.id.startsWith("retention-")
          ? { kind: "retention" as const, sourceId: flow.id.slice("retention-".length), value: flow.value }
          : { kind: "balance" as const, sourceId: flow.id, value: flow.value },
      ),
  };
}

function flagged(plan: Plan, options?: { delayed?: string; heldOnly?: boolean }) {
  const results = controlBilling(plan, displayed(plan, options));
  return { checked: results.length, flagged: results.filter((result) => result.status !== "ok") };
}

describe("La feuille Finance face aux contrôles de facturation", () => {
  it("l’exemple fictif ne déclenche aucun contrôle", () => {
    const plan = planSchema.parse(examplePlan());
    const report = flagged(plan);
    expect(report.checked).toBeGreaterThan(40);
    expect(report.flagged).toEqual([]);
  });

  it("retrouve le cas de référence : 12 000 € HT, 2 400 € de TVA, 720 € de retenue, 1 140 € d’avoir, 12 540 € à encaisser", () => {
    const sheet = examplePlan();
    const day = sheet.company.day;
    sheet.invoices = [
      {
        id: id(900),
        name: "Les Rives",
        reference: "FAC-2612-014",
        state: "issued",
        due: after(day, 30),
        expected: after(day, 20),
        ht: 1_200_000,
        vat: 2000,
        retention: 500,
        paid: 0,
        release: "confirmed",
        releaseDay: after(day, 60),
      },
    ];
    sheet.credits = [{ id: id(901), invoiceId: id(900), reference: "AVO-2612-003", value: 114_000 }];
    sheet.guarantees = [];
    sheet.flows = [];
    const plan = planSchema.parse(sheet);
    const shown = displayed(plan);
    expect(shown.documents[0]).toMatchObject({
      tax: 240_000,
      gross: 1_440_000,
      retained: 72_000,
      net: 1_368_000,
      credited: 114_000,
      outstanding: 1_254_000,
    });
    // The credit note lowers the balance and never appears as cash-in.
    expect(shown.receipts).toEqual([
      { kind: "balance", sourceId: id(900), value: 1_254_000 },
      { kind: "retention", sourceId: id(900), value: 72_000 },
    ]);
    expect(flagged(plan).flagged).toEqual([]);
    expect(
      shown.documents.map(({ id, tax, gross, retained, net, credited, outstanding }) => ({
        id,
        tax,
        gross,
        retained,
        net,
        credited,
        outstanding,
      })),
    ).toEqual(settleSheet(plan).documents);
  });

  it("reste juste sur les états, taux, règlements partiels, avoirs et restitutions", () => {
    const day = examplePlan().company.day;
    let next = 1000;
    let checked = 0;
    const wrong: unknown[] = [];
    for (const state of ["draft", "issued", "dispute"] as const)
      for (const ht of [1, 15, 105, 995, 33_333, 1_234_567, 6_000_000])
        for (const vat of [0, 550, 1000, 2000])
          for (const retention of [0, 500])
            for (const release of ["watch", "blocked", "confirmed", "released"] as const)
              for (const settled of ["nothing", "a third", "everything"] as const) {
                const sheet = examplePlan();
                const invoiceId = id(next++);
                const tax = Math.round((ht * vat) / 10_000);
                const net = ht + tax - Math.round(((ht + tax) * retention) / 10_000);
                const paid =
                  state === "draft" || settled === "nothing" ? 0 : settled === "a third" ? Math.floor(net / 3) : net;
                sheet.invoices = [
                  {
                    id: invoiceId,
                    name: "Canopée",
                    reference: "FAC-" + next,
                    state,
                    due: state === "draft" ? null : after(day, -5),
                    expected: state === "draft" ? null : after(day, 10),
                    ht,
                    vat,
                    retention,
                    paid,
                    release,
                    releaseDay: release === "confirmed" ? after(day, 40) : null,
                  },
                ];
                const left = net - paid;
                sheet.credits =
                  state !== "draft" && left > 1
                    ? [{ id: id(next++), invoiceId, reference: "AVO-" + next, value: Math.floor(left / 2) }]
                    : [];
                sheet.guarantees = [];
                sheet.flows = [];
                const plan = planSchema.parse(sheet);
                for (const options of [{}, { delayed: invoiceId }, { heldOnly: true }]) {
                  const report = flagged(plan, options);
                  checked += report.checked;
                  if (report.flagged.length)
                    wrong.push({ state, ht, vat, retention, release, settled, ...options, flagged: report.flagged });
                }
              }
    expect(wrong).toEqual([]);
    expect(checked).toBeGreaterThan(70_000);
  });
});
