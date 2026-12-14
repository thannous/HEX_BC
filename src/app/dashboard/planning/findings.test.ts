import { describe, it, expect } from "vitest";
import { findings, findingsSummary } from "./findings";
import { changeShift, costs, keepStarts, parse, planProblem, summarize, total, type Part } from "./model";
import { previewWeek } from "./preview-week";
import { between, capacity, inspect, starts } from "./slots";

const list = (week = previewWeek()) =>
  findings(week).map((f) => [f.person.name, f.day, f.plan ? "prévu" : "réel", f.kind, f.hours, f.text]);

describe("planning slots", () => {
  it("lays a day out around the pause and offers every quarter-hour start outside it", () => {
    expect(capacity).toBe(7);
    expect(starts).toHaveLength(28);
    expect(starts).not.toContain(12);
    expect(between({ from: 0, to: 4 })).toBe("de 8 h à 12 h");
    expect(between({ from: 4, to: 7 })).toBe("de 13 h à 16 h");
    expect(between({ from: 3.25, to: 5.5 })).toBe("de 11 h 15 à 14 h 30");
    expect(inspect([{ site: "R", hours: 7 }], 0)).toEqual({ outside: false, overlaps: [], free: [] });
  });
  it("finds overlaps between two sites and with an absence, and the hours left free", () => {
    const double: Part[] = [
      { site: "C", hours: 4 },
      { site: "V", hours: 3, from: 11 },
    ];
    expect(inspect(double, 0)).toEqual({
      outside: false,
      overlaps: [{ from: 3, to: 4, a: "C", b: "V" }],
      free: [{ from: 6, to: 7 }],
    });
    expect(inspect([{ site: "P", hours: 7 }], 3).overlaps).toEqual([{ from: 4, to: 7, a: "P", b: null }]);
    expect(inspect([{ site: "P", hours: 2, from: 9 }], 3).free).toEqual([
      { from: 0, to: 1 },
      { from: 3, to: 4 },
    ]);
    // Slots that only touch do not overlap, across the pause included.
    expect(
      inspect(
        [
          { site: "R", hours: 4 },
          { site: "P", hours: 3, from: 13 },
        ],
        0,
      ),
    ).toEqual({ outside: false, overlaps: [], free: [] });
    for (const outside of [
      [{ site: "R", hours: 2, from: 15 }],
      [{ site: "R", hours: 1, from: 12 }],
      [{ site: "R", hours: 1, from: 7 }],
      [{ site: "R", hours: 1, from: 8.1 }],
      [
        { site: "R", hours: 3, from: 13 },
        { site: "P", hours: 1 },
      ],
    ])
      expect(inspect(outside, 0).outside).toBe(true);
  });
});

describe("planning findings", () => {
  it("explains every overlap and unassigned hour of the fictional week", () => {
    expect(list()).toEqual([
      ["Malik Benali", 3, "prévu", "overlap", 3, "École des Pins et l’absence se chevauchent de 13 h à 16 h (3 h)."],
      ["Hugo Lima", 4, "réel", "unassigned", 7, "Présence confirmée sans affaire renseignée (7 h)."],
      [
        "Robin Faure",
        1,
        "prévu",
        "overlap",
        1,
        "Clinique du Parc et La Verrière se chevauchent de 11 h à 12 h (1 h).",
      ],
      ["Robin Faure", 1, "prévu", "unassigned", 1, "Aucun créneau prévu de 15 h à 16 h (1 h)."],
      ["Maxime Aubry", 2, "réel", "cancelled", 7, "Intervention annulée, 7 h hors bon de régie."],
    ]);
    const found = findings(previewWeek());
    expect(findingsSummary(found.filter((f) => f.plan))).toBe("2 chevauchements · 1 h non affectée");
    expect(findingsSummary(found.filter((f) => !f.plan))).toBe("7 h non affectées");
    expect(findingsSummary([])).toBe("");
  });
  it("refuses a plan that overlaps and keeps the hours left free as an explanation", () => {
    const week = previewWeek();
    const robin = week.people[15];
    const overlapping: Part[] = [
      { site: "C", hours: 4 },
      { site: "V", hours: 3, from: 10 },
    ];
    expect(planProblem(overlapping, 0)).toBe("Clinique du Parc et La Verrière se chevauchent de 10 h à 12 h (2 h).");
    expect(planProblem([{ site: "C", hours: 2, from: 15 }], 0)).toMatch(/entre 8 h et 16 h/);
    expect(changeShift(week, robin.id, 1, { kind: "plan", parts: overlapping })).toEqual(week);

    const moved = changeShift(week, robin.id, 1, {
      kind: "plan",
      parts: [
        { site: "C", hours: 4 },
        { site: "V", hours: 3, from: 13 },
      ],
    });
    expect(list(moved).filter(([name]) => name === "Robin Faure")).toEqual([]);

    // Malik is away from 13 h on Thursday: the planned day cannot keep its afternoon.
    expect(changeShift(week, "M042", 3, { kind: "plan", parts: [{ site: "P", hours: 5 }] })).toEqual(week);
    const shorter = changeShift(moved, "M042", 3, { kind: "plan", parts: [{ site: "P", hours: 3 }] });
    expect(list(shorter).filter(([, , view]) => view === "prévu")).toEqual([
      ["Malik Benali", 3, "prévu", "unassigned", 1, "Aucun créneau prévu de 11 h à 12 h (1 h)."],
    ]);
    expect(summarize(shorter.people).planned).toBe(1697 - 4);
    // The plan never changes what was worked, nor its cost.
    expect(summarize(shorter.people).allocated).toBe(1680);
    expect(total(costs(shorter), (row) => row.labor)).toBe(total(costs(week), (row) => row.labor));
  });
  it("keeps the chosen start of each site that stays when a day's durations are retyped", () => {
    const before: Part[] = [
      { site: "C", hours: 4 },
      { site: "V", hours: 3, from: 11 },
    ];
    const retyped = (text: string) => keepStarts(parse(text, capacity, true) as Part[], before);
    expect(retyped("2C 3V")).toEqual([
      { site: "C", hours: 2 },
      { site: "V", hours: 3, from: 11 },
    ]);
    expect(inspect(retyped("2C 3V"), 0).free).toEqual([
      { from: 2, to: 3 },
      { from: 6, to: 7 },
    ]);
    // Shortening the second slot no longer moves it after the first one: the overlap stays and is refused.
    expect(planProblem(retyped("4C 2V"), 0)).toBe("Clinique du Parc et La Verrière se chevauchent de 11 h à 12 h (1 h).");
    expect(retyped("5C 2R")).toEqual([
      { site: "C", hours: 5 },
      { site: "R", hours: 2 },
    ]);
  });
  it("reads a plan up to the working day and a statement to the exact presence", () => {
    expect(parse("4R", 7, true)).toEqual([{ site: "R", hours: 4 }]);
    expect(parse("4R 4P", 7, true)).toBe("Planifiez au plus 7 h par jour.");
    expect(typeof parse("4R", 7)).toBe("string");
  });
});
