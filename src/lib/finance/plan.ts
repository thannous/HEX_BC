import { z } from "zod";

import { isValidDateOnly } from "@/lib/date-only";
import { computeTaxCents } from "@/lib/money";

// Signed amounts in cents, percentages in basis points. Bounds also keep every
// sum and rate product (including retention on TTC) within exact JS integers.
const amount = z.int().min(-100_000_000_000).max(100_000_000_000);
const positive = amount.positive();
const cost = amount.nonnegative();
const rate = z.int().min(0).max(10_000);
const hours = z.number().min(0).max(10_000_000);
const day = z
  .string()
  .refine(isValidDateOnly)
  .refine((d) => d >= "1900-01-01" && d <= "9998-12-31");
const label = z.string().trim().min(1).max(100);
const id = z.uuid();
const release = z.enum(["watch", "blocked", "confirmed", "released"]);

const company = z
  .strictObject({
    day,
    balance: amount.nullable(),
    threshold: cost.nullable(),
    closing: day.nullable(),
    realized: amount.nullable(),
    remaining: amount.nullable(),
    target: amount.nullable(),
    operatingCash: amount.nullable(),
    capital: amount.nullable(),
    previousCapital: amount.nullable(),
    signedHours: hours.nullable(),
    capacity: hours.positive().nullable(),
    contribution: amount.nullable(),
  })
  .refine((c) => !c.closing || c.closing >= c.day, "La clôture doit suivre la date de situation.");

const pair = z.strictObject({ budget: cost, forecast: cost });
const job = z.strictObject({
  id,
  name: label,
  projectId: id.nullable(),
  sales: positive,
  labor: pair,
  purchases: pair,
  subcontract: pair,
  other: pair,
  production: z
    .strictObject({
      delivered: hours.positive(),
      left: hours,
      spent: hours.positive(),
      hourlyCost: cost.positive().max(1_000_000),
      unit: z.string().trim().min(1).max(12),
    })
    .nullable(),
  comment: z.string().trim().max(360),
});

const flow = z.strictObject({ id, name: label, day, value: amount.refine((v) => v !== 0) });

// Bank receipts and credits stay separate. A credit is the TTC amount
// actually allocated to an issued balance, after any retention adjustment.
const credit = z.strictObject({ id, invoiceId: id, reference: label, value: positive });
export type Credit = z.infer<typeof credit>;
export const documentNumbersSchema = z.record(
  id,
  z.object({
    SIT: label.optional(),
    FAC: label.optional(),
    AVO: label.optional(),
    project: label.optional(),
    customer: label.optional(),
  }),
);
export type DocumentNumbers = z.infer<typeof documentNumbersSchema>;

const invoiceFields = z.strictObject({
  id,
  name: label,
  reference: label,
  jobId: id.optional(),
  state: z.enum(["draft", "issued", "dispute"]),
  due: day.nullable(),
  expected: day.nullable(),
  ht: positive,
  vat: rate,
  retention: rate,
  paid: cost,
  release,
  releaseDay: day.nullable(),
});

export type Invoice = z.infer<typeof invoiceFields>;

export function invoiceAmounts(i: Pick<Invoice, "ht" | "vat" | "retention" | "paid">) {
  const tax = computeTaxCents(i.ht, i.vat);
  const gross = i.ht + tax;
  const retained = computeTaxCents(gross, i.retention);
  const net = gross - retained;
  return { tax, gross, retained, net, outstanding: net - i.paid };
}

const invoice = invoiceFields.superRefine((i, ctx) => {
  const { outstanding, retained } = invoiceAmounts(i);
  if (outstanding < 0) ctx.addIssue({ code: "custom", message: "Le règlement dépasse le net à payer." });
  if (i.state === "draft" && i.paid)
    ctx.addIssue({ code: "custom", message: "Une situation à facturer ne peut pas être réglée." });
  if (i.state !== "draft" && !i.due)
    ctx.addIssue({ code: "custom", message: "Indiquez l’échéance de la facture." });
  if (i.state !== "draft" && retained && i.release === "confirmed" && !i.releaseDay) {
    ctx.addIssue({ code: "custom", message: "Indiquez la date de restitution confirmée." });
  }
});
const guarantee = z
  .strictObject({
    id,
    name: label,
    reference: label,
    kind: z.enum(["retention", "bond"]),
    value: positive,
    release,
    releaseDay: day.nullable(),
  })
  .refine((g) => g.release !== "confirmed" || g.releaseDay, "Indiquez la date de libération confirmée.");

export const planSchema = z
  .strictObject({
    version: z.literal(1),
    company,
    jobs: z.array(job).max(500),
    flows: z.array(flow).max(1000),
    invoices: z.array(invoice).max(1000),
    credits: z.array(credit).max(1000).optional(),
    guarantees: z.array(guarantee).max(500),
  })
  .superRefine((plan, ctx) => {
    const unique = (values: string[], message: string) => {
      if (new Set(values).size !== values.length) ctx.addIssue({ code: "custom", message });
    };
    const credits = plan.credits ?? [];
    const jobs = new Set(plan.jobs.map((j) => j.id));
    const invoices = new Map(plan.invoices.map((i) => [i.id, i]));
    const applied = new Map<string, number>();
    for (const c of credits) {
      const bill = invoices.get(c.invoiceId);
      if (!bill || bill.state === "draft") {
        ctx.addIssue({
          code: "custom",
          message: "Un avoir doit rester lié à une facture émise. Retirez d’abord les avoirs associés.",
        });
        break;
      }
      const total = (applied.get(c.invoiceId) ?? 0) + c.value;
      if (total > invoiceAmounts(bill).outstanding) {
        ctx.addIssue({ code: "custom", message: "Les avoirs et règlements dépassent le net à payer." });
        break;
      }
      applied.set(c.invoiceId, total);
    }
    if (plan.invoices.some((i) => i.jobId && !jobs.has(i.jobId)))
      ctx.addIssue({ code: "custom", message: "Une situation ou facture est encore liée à cette affaire." });
    unique(
      [...plan.jobs, ...plan.flows, ...plan.invoices, ...plan.guarantees, ...credits].map((row) => row.id),
      "Ligne en double.",
    );
    unique(
      plan.jobs.flatMap((j) => (j.projectId ? [j.projectId] : [])),
      "Cette affaire est déjà suivie.",
    );
    unique(
      plan.invoices.map((i) => i.reference.toUpperCase()),
      "Cette référence de facture existe déjà.",
    );
    unique(
      [...plan.guarantees, ...plan.invoices, ...credits].map((i) => i.reference.toUpperCase()),
      "Cette référence existe déjà dans les factures, avoirs ou garanties.",
    );
  });

export type Plan = z.infer<typeof planSchema>;
export type Company = Plan["company"];
export type Job = Plan["jobs"][number];
export type Flow = Plan["flows"][number];
export type Guarantee = Plan["guarantees"][number];
export type ProjectSource = {
  id: string;
  name: string;
  sales: number | null;
  cost: number | null;
  origin: string;
  orders: number | null;
  orderCount: number;
};

export function emptyPlan(today: string): Plan {
  return {
    version: 1,
    jobs: [],
    flows: [],
    invoices: [],
    guarantees: [],
    company: {
      day: today,
      balance: null,
      threshold: null,
      closing: null,
      realized: null,
      remaining: null,
      target: null,
      operatingCash: null,
      capital: null,
      previousCapital: null,
      signedHours: null,
      capacity: null,
      contribution: null,
    },
  };
}
