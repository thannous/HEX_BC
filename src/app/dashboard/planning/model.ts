import { between, capacity, inspect, layout } from "./slots";

// Fictional completed work packages only. Hours are exact quarter-hour multiples.
export const sites = {
  R: { name: "Les Roches", code: "A-241", budget: 84 },
  P: { name: "École des Pins", code: "A-258", budget: 104 },
  C: { name: "Clinique du Parc", code: "A-261", budget: 380 },
  V: { name: "La Verrière", code: "A-263", budget: 378 },
  Q: { name: "Quai Ouest", code: "A-270", budget: 210 },
  L: { name: "Lycée Lumière", code: "A-278", budget: 241 },
  D: { name: "Dépôt", code: "", budget: 0 },
};
export type Site = keyof typeof sites;
export const keys = Object.keys(sites) as Site[];
export const days = ["Lun. 7", "Mar. 8", "Mer. 9", "Jeu. 10", "Ven. 11"];
// `from` is the clock time a planned slot starts at. Without it the slot follows the previous one.
export type Part = { site: Site; hours: number; from?: number };
export type Shift = {
  plan: Part[];
  present: number;
  absence: number;
  parts: Part[];
  approved: Part[];
  pending: boolean;
};
export type Person = { id: string; name: string; team: string; supplier: boolean; shifts: Shift[] };
export type Ticket = {
  team: string;
  site: Site;
  work: string;
  ref: string;
  contract: string;
  invoice: string;
  rate: number;
  budget: number;
  limit: number;
  disputed: boolean;
  stage: "disputed" | "returned" | "ready" | "approved" | "matched";
};
export type Week = { people: Person[]; tickets: Ticket[] };
export const rate = 40;
const fr = new Intl.NumberFormat("fr-FR");
export const h = (n: number) => fr.format(n) + " h";
export const euro = (n: number) => fr.format(n) + " €";
export const total = <T>(a: T[], pick: (x: T) => number) => a.reduce((z, x) => z + pick(x), 0);
export const hours = (parts: Part[]) => total(parts, (p) => p.hours);
export const notation = (parts: Part[]) => parts.map((p) => fr.format(p.hours) + p.site).join(" ");
/** `atMost` reads a plan, which may leave hours free. A statement accounts for every hour of presence. */
export function parse(text: string, expected: number, atMost = false): Part[] | string {
  const parts: Part[] = [];
  for (const word of text
    .trim()
    .toUpperCase()
    .split(/[\s+/]+/)) {
    const match = word.replace(",", ".").match(/^(\d+(?:\.\d{1,2})?)([A-Z])$/);
    const site = match?.[2] as Site;
    const duration = Number(match?.[1]);
    if (!keys.includes(site) || duration <= 0 || !Number.isInteger(duration * 4))
      return "Indiquez les heures par quart d’heure et le code du site, par exemple 4R 3P.";
    if (parts.some((p) => p.site === site)) return "Regroupez les heures du même site.";
    parts.push({ site, hours: duration });
  }
  if (atMost) return hours(parts) <= expected ? parts : "Planifiez au plus " + h(expected) + " par jour.";
  return hours(parts) === expected ? parts : "Répartissez exactement " + h(expected) + " de présence nette.";
}

export const available = (shift: Shift) => capacity - shift.absence;
// The grid cell shows durations only: retyping them keeps the start already chosen for each site that stays.
export const keepStarts = (parts: Part[], before: Part[]) =>
  parts.map((part) => {
    const from = before.find((old) => old.site === part.site)?.from;
    return from === undefined ? part : { ...part, from };
  });
export const planKey = (parts: Part[]) =>
  layout(parts)
    .map((slot) => slot.from + slot.site + slot.to)
    .join(" ");
type Overlap = ReturnType<typeof inspect<Site>>["overlaps"][number];
export const overlapText = (o: Overlap) =>
  sites[o.a].name +
  " et " +
  (o.b ? sites[o.b].name : "l’absence") +
  " se chevauchent " +
  between(o) +
  " (" +
  h(o.to - o.from) +
  ").";
/** Why a plan cannot be kept as it is, or null. Free hours are explained elsewhere and never block. */
export function planProblem(parts: Part[], absence: number) {
  const { outside, overlaps } = inspect(parts, absence);
  if (outside) return "Placez chaque créneau entre 8 h et 16 h, pause de 12 h à 13 h exclue.";
  return overlaps.length ? overlapText(overlaps[0]) : null;
}

export function changeShift(
  week: Week,
  id: string,
  index: number,
  action: { kind: "submit" | "plan"; parts: Part[] } | { kind: "approve" },
): Week {
  return {
    ...week,
    people: week.people.map((p) =>
      p.id !== id || p.supplier
        ? p
        : {
            ...p,
            shifts: p.shifts.map((s, i) => {
              if (i !== index || !s.present) return s;
              if (action.kind === "approve")
                return s.pending && hours(s.parts) === s.present
                  ? { ...s, pending: false, approved: s.parts }
                  : s;
              if (action.kind === "plan") return planProblem(action.parts, s.absence) ? s : { ...s, plan: action.parts };
              // Keep the previous validated allocation in Finance until approval replaces it.
              if (hours(action.parts) !== s.present || notation(action.parts) === notation(s.parts)) return s;
              return { ...s, parts: action.parts, pending: true };
            }),
          },
    ),
  };
}

export const tickLabels = {
  disputed: "Écart de 1 h",
  returned: "Retour demandé",
  ready: "À viser",
  approved: "Visé",
  matched: "Rapproché",
};
export const tickAction = {
  disputed: "Demander la correction",
  returned: "Recevoir le bon corrigé",
  ready: "Viser le bon",
  approved: "Rapprocher la facture",
  matched: "Facture rapprochée",
};
const nextStage = {
  disputed: "returned",
  returned: "ready",
  ready: "approved",
  approved: "matched",
  matched: "matched",
} as const;
export const accepted = (t: Ticket) => t.stage === "approved" || t.stage === "matched";
export function ticketDetails(week: Week, t: Ticket) {
  const people = week.people.filter((p) => p.supplier && p.team === t.team);
  const byDay = days.map((_, i) => total(people, (p) => p.shifts[i].present));
  const observed = total(byDay, (n) => n);
  const added = t.stage === "disputed" || t.stage === "returned" ? 1 : 0;
  return { people, byDay, observed, added, claimed: observed + added, cost: accepted(t) ? observed * t.rate : 0 };
}
export function advance(week: Week, ticket: Ticket): Week {
  if (ticket.stage === "ready" && ticketDetails(week, ticket).claimed > ticket.limit) return week;
  return {
    ...week,
    tickets: week.tickets.map((t) =>
      t.ref === ticket.ref && t.stage === ticket.stage ? { ...t, stage: nextStage[t.stage] } : t,
    ),
  };
}

export function summarize(people: Person[]) {
  const shifts = people.flatMap((p) => p.shifts);
  const planned = total(shifts, (s) => hours(s.plan));
  const present = total(shifts, (s) => s.present);
  const absence = total(shifts, (s) => s.absence);
  const allocated = total(shifts, (s) => hours(s.parts));
  const depot = total(shifts, (s) => total(s.parts, (p) => (p.site === "D" ? p.hours : 0)));
  return { planned, present, absence, allocated, depot };
}
export const staff = (week: Week) => week.people.filter((p) => !p.supplier);
export const issues = (week: Week) =>
  staff(week).flatMap((person) => person.shifts.flatMap((s, day) => (s.pending ? [{ person, day }] : [])));
export function costs(week: Week) {
  const shifts = staff(week).flatMap((p) => p.shifts);
  return keys
    .filter((k) => k !== "D")
    .map((k) => {
      const site = sites[k],
        ticket = week.tickets.find((t) => t.site === k);
      const laborHours = total(shifts, (s) => total(s.approved, (p) => (p.site === k ? p.hours : 0)));
      const labor = rate * laborHours;
      const supplier = ticket ? ticketDetails(week, ticket).cost : 0;
      const budget = site.budget * rate + (ticket ? ticket.budget * ticket.rate : 0);
      const pending =
        (ticket && !accepted(ticket)) ||
        shifts.some((s) => s.pending && [...s.parts, ...s.approved, ...s.plan].some((p) => p.site === k));
      return { site, laborHours, labor, supplier, budget, delta: budget - labor - supplier, pending };
    });
}

const date = (j: number) => "2026-12-" + String(7 + j).padStart(2, "0");
// Only fixture identifiers, fixed labels and numeric values can reach these simulated exports.
export function exportCsv(week: Week, kind: "paie" | "regie") {
  const lines: string[] = [];
  if (kind === "paie") {
    if (issues(week).length) return null;
    lines.push("lot;matricule;date;rubrique;affaire;minutes");
    for (const person of staff(week)) {
      person.shifts.forEach((s, j) => {
        const prefix = ["INT-S50", person.id, date(j)];
        for (const p of s.approved)
          lines.push(
            [...prefix, p.site === "D" ? "DEPOT" : "CHANTIER", sites[p.site].code, p.hours * 60].join(";"),
          );
        if (s.absence) lines.push([...prefix, s.absence === 7 ? "CP" : "ABS_AUT", "", s.absence * 60].join(";"));
      });
    }
  } else {
    if (!week.tickets.every(accepted)) return null;
    lines.push("lot;entreprise;contrat;bon;revision;affaire;jour;minutes_visees;tarif_ht_eur_h;montant_ht_eur");
    for (const t of week.tickets) {
      ticketDetails(week, t).byDay.forEach((n, j) =>
        lines.push(
          [
            "REG-S50",
            t.team,
            t.contract,
            t.ref,
            t.disputed ? 2 : 1,
            sites[t.site].code,
            date(j),
            n * 60,
            t.rate,
            n * t.rate,
          ].join(";"),
        ),
      );
    }
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
