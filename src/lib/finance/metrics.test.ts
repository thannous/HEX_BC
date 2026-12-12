import { describe, expect, it } from "vitest";
import { examplePlan } from "./example";
import { after, calculate, simulate } from "./metrics";
import { emptyPlan, invoiceAmounts, planSchema } from "./plan";

describe("Finance – montants de la direction", () => {
  it("distingue l’inconnu d’un solde nul", () => {
    const plan = emptyPlan("2026-12-11");
    expect(calculate(plan)).toMatchObject({ lowest: { balance: null }, load: null, result: null, change: null });
    plan.company.balance = 0;
    expect(calculate(plan).lowest.balance).toBe(0);
  });

  it("ne compense pas les pertes de marge et sépare le résultat d’exploitation", () => {
    const plan = planSchema.parse(examplePlan());
    const m = calculate(plan);
    expect(m).toMatchObject({
      budget: 68600000,
      sales: 400000000,
      forecast: 64000000,
      decline: 6600000,
      result: 31200000,
      load: 0.8,
      change: 3800000,
    });
    expect(m.losses.map((l) => l.delta)).toEqual([-4800000, -1800000]);
    expect(simulate(m.losses[0].job, 1, 240000)).toMatchObject({ hours: 350, gain: 1440000, revised: 18240000 });
    expect(simulate(m.losses[0].job, 0, 0)).toBeNull();
    expect(calculate(plan).forecast).toBe(64000000);
  });

  it("reporte la créance une seule fois et franchit l’année", () => {
    const plan = examplePlan();
    const m = calculate(plan);
    const late = calculate(plan, plan.invoices[0].id);
    expect(m.weeks).toHaveLength(13);
    expect(m.lowest).toMatchObject({ day: "2027-01-15", balance: 14600000 });
    expect(late.lowest.balance).toBe(6200000);
    expect(late.weeks[12].balance).toBe(m.weeks[12].balance);
    expect(m.weeks[12].balance).toBe(40200000);
  });

  it("calcule la TVA puis la retenue sur le TTC au centime", () => {
    expect(invoiceAmounts({ ht: 6000000, vat: 2000, retention: 500, paid: 0 })).toMatchObject({
      net: 6840000,
      retained: 360000,
    });
    expect(invoiceAmounts({ ht: 105, vat: 1000, retention: 500, paid: 10 })).toEqual({
      tax: 11,
      gross: 116,
      net: 110,
      retained: 6,
      outstanding: 100,
    });
  });

  it("écarte brouillons, litiges même avec restitution confirmée, et cautions", () => {
    const plan = examplePlan();
    const due = after(plan.company.day, 7);
    plan.invoices = [
      { ...plan.invoices[1], paid: 100, retention: 500, release: "confirmed", releaseDay: due, expected: due },
      plan.invoices[2],
    ];
    plan.guarantees = [{ ...plan.guarantees[2], release: "confirmed", releaseDay: due }];
    plan.flows = [];
    const m = calculate(plan);
    expect(m.retained).toHaveLength(1);
    expect(m.retained[0].release).toBe("blocked");
    expect(m.weeks[0].income).toBe(0);
    expect(m.late).toHaveLength(1);
    plan.invoices[0].state = "issued";
    expect(calculate(plan).weeks[0].income).toBe(1199900);
    plan.invoices[0].release = "released";
    expect(calculate(plan).weeks[0].income).toBe(1139900);
  });

  it("ne recompte pas les journées rapprochées et exclut le 92e jour", () => {
    const p = emptyPlan("2028-02-28");
    p.company.balance = 10000;
    p.flows = [0, 1, 7, 8, 91, 92].map((n, i) => ({
      ...examplePlan().flows[i],
      value: 100,
      day: after(p.company.day, n),
    }));
    const m = calculate(p);
    expect(m.weeks[0].movements[0].day).toBe("2028-02-29");
    expect(m.weeks[0].balance).toBe(10200);
    expect(m.weeks[12].balance).toBe(10400);
  });

  it("refuse doubles références, règlements excessifs, montants fractionnaires et dates invalides", () => {
    const p = examplePlan();
    const row = p.invoices[0];
    for (const bad of [
      { paid: 10000000 },
      { ht: 1.55 },
      { vat: 10001 },
      { due: "2026-02-29" },
      { state: "draft", paid: 1 },
    ]) {
      expect(planSchema.safeParse({ ...p, invoices: [{ ...row, ...bad }] }).success).toBe(false);
    }
    p.invoices[1].reference = row.reference.toLowerCase();
    expect(planSchema.safeParse(p).success).toBe(false);
  });
});
