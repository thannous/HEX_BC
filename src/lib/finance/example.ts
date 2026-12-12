import { after } from "./metrics";
import type { Job, Plan } from "./plan";

// The local example stays separate from the company's plan, even when edited.
const id = (n: number) => "490cab74-8a12-4876-8c30-" + String(n).padStart(12, "0");
const k = (thousands: number) => thousands * 100_000;
const day = "2026-12-11";
const incomes = [50, 112, 22, 8, 56, 149, 186, 64, 158, 68, 124, 62, 162];
const expenses = [108, 80, 120, 154, 106, 81, 114, 110, 70, 100, 75, 91, 76];

function job(n: number, name: string, sales: number, costs: number[], changes: number[], comment: string): Job {
  const post = (i: number) => ({ budget: k(costs[i]), forecast: k(costs[i] + changes[i]) });
  return {
    id: id(n),
    name,
    sales: k(sales),
    projectId: null,
    labor: post(0),
    purchases: post(1),
    subcontract: post(2),
    other: post(3),
    comment,
    production: n === 1 ? { delivered: 600, left: 1400, spent: 750, hourlyCost: 4800, unit: "m" } : null,
  };
}

export function examplePlan(): Plan {
  return {
    version: 1,
    company: {
      day,
      balance: k(382),
      threshold: k(100),
      closing: "2026-12-31",
      realized: k(270),
      remaining: k(42),
      target: k(350),
      operatingCash: k(236),
      capital: k(428),
      previousCapital: k(390),
      signedHours: 6240,
      capacity: 7800,
      contribution: k(195),
    },
    jobs: [
      job(
        1,
        "Atrium",
        1200,
        [320, 400, 200, 64],
        [24, 18, 9, -3],
        "Plomberie · 500 h supplémentaires à 48 €/h. Les raccords et le calorifugeage dépassent aussi le budget.",
      ),
      job(
        2,
        "Les Rives",
        900,
        [210, 280, 190, 40],
        [6, -2, 14, 0],
        "Chauffage · Intervention de nuit à revoir avec le sous-traitant.",
      ),
      job(
        3,
        "Canopée",
        800,
        [200, 290, 150, 40],
        [-6, -12, 2, 0],
        "Ventilation · Économies sur le prix des gaines.",
      ),
      job(
        4,
        "Horizon",
        600,
        [145, 200, 125, 40],
        [3, -3, 0, 0],
        "Climatisation · Les achats compensent les heures de réglage.",
      ),
      job(5, "Belvédère", 500, [132, 163, 90, 35], [-2, -4, 0, 2], "Sanitaire · Pose plus rapide que prévu."),
    ],
    flows: incomes.flatMap((income, i) => [
      { id: id(100 + i), name: "Autres encaissements", day: after(day, 7 * i + 5), value: k(income) },
      { id: id(200 + i), name: "Fournisseurs et salaires", day: after(day, 7 * i + 7), value: -k(expenses[i]) },
    ]),
    invoices: [
      {
        id: id(10),
        name: "Les Rives",
        reference: "FA-042",
        state: "issued",
        due: "2026-11-27",
        expected: "2027-01-08",
        ht: k(70),
        vat: 2000,
        paid: 0,
        retention: 0,
        release: "watch",
        releaseDay: null,
      },
      {
        id: id(11),
        name: "Horizon",
        reference: "FA-037",
        state: "dispute",
        due: "2026-11-15",
        expected: null,
        ht: k(10),
        vat: 2000,
        paid: 0,
        retention: 0,
        release: "watch",
        releaseDay: null,
      },
      ...["Atrium", "Les Rives", "Horizon"].map((name, i) => ({
        id: id(12 + i),
        name,
        reference: "S-0" + (8 + i),
        state: "draft" as const,
        due: null,
        expected: null,
        ht: k(i === 0 ? 60 : 30),
        vat: 2000,
        paid: 0,
        retention: 500,
        release: "watch" as const,
        releaseDay: null,
      })),
    ],
    guarantees: [
      {
        id: id(20),
        name: "Les Forges",
        reference: "RG-019",
        kind: "retention",
        value: k(28),
        release: "watch",
        releaseDay: "2026-12-18",
      },
      {
        id: id(21),
        name: "Gymnase des Dunes",
        reference: "RG-012",
        kind: "retention",
        value: k(44),
        release: "blocked",
        releaseDay: "2026-12-20",
      },
      {
        id: id(22),
        name: "Canopée",
        reference: "CB-004",
        kind: "bond",
        value: k(15),
        release: "watch",
        releaseDay: "2027-02-01",
      },
    ],
  };
}
