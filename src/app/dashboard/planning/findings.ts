import { h, hours, overlapText, type Person, type Week } from "./model";
import { between, inspect } from "./slots";

/** One thing to explain on a day. `plan` tells which view of the week shows it: planned or actual. */
export type Finding = {
  person: Person;
  day: number;
  plan: boolean;
  kind: "overlap" | "unassigned" | "cancelled";
  hours: number;
  text: string;
};

export function findings(week: Week): Finding[] {
  return week.people.flatMap((person) =>
    person.shifts.flatMap((shift, day) => {
      const found: Finding[] = [];
      const add = (plan: boolean, kind: Finding["kind"], duration: number, text: string) =>
        found.push({ person, day, plan, kind, hours: duration, text });
      // A supplier is ordered for a need: no absence to cross, and no free hour to explain.
      const { overlaps, free } = inspect(shift.plan, person.supplier ? 0 : shift.absence);
      for (const overlap of overlaps) add(true, "overlap", overlap.to - overlap.from, overlapText(overlap));
      if (person.supplier) {
        const missed = hours(shift.plan) - shift.present;
        if (missed > 0)
          add(
            false,
            "cancelled",
            missed,
            (shift.present ? "Intervention écourtée, " : "Intervention annulée, ") + h(missed) + " hors bon de régie.",
          );
        return found;
      }
      for (const gap of free)
        add(
          true,
          "unassigned",
          gap.to - gap.from,
          "Aucun créneau prévu " + between(gap) + " (" + h(gap.to - gap.from) + ").",
        );
      const open = shift.present - hours(shift.parts);
      if (open > 0)
        add(
          false,
          "unassigned",
          open,
          shift.parts.length
            ? "Répartition incomplète, " + h(open) + " de présence à imputer."
            : "Présence confirmée sans affaire renseignée (" + h(open) + ").",
        );
      return found;
    }),
  );
}

export const dayFindings = (found: Finding[], person: Person, day: number, plan: boolean) =>
  found.filter((f) => f.person.id === person.id && f.day === day && f.plan === plan);

/** « 2 chevauchements · 7 h non affectées », or nothing when the view is clean. */
export function findingsSummary(found: Finding[]) {
  const overlaps = found.filter((f) => f.kind === "overlap").length;
  const free = found.reduce((sum, f) => sum + (f.kind === "unassigned" ? f.hours : 0), 0);
  return [
    overlaps && overlaps + " chevauchement" + (overlaps > 1 ? "s" : ""),
    free && h(free) + " non affectée" + (free >= 2 ? "s" : ""),
  ]
    .filter(Boolean)
    .join(" · ");
}
