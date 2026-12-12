import { describe, it, expect } from "vitest";
import {
  advance,
  changeShift,
  costs,
  exportCsv,
  issues,
  parse,
  staff,
  summarize,
  ticketDetails,
  total,
} from "./model";
import { previewWeek } from "./preview-week";

describe("planning preview", () => {
  it("keeps the original planned, present and allocated totals independent", () => {
    const week = previewWeek();
    expect(new Set(week.people.map((p) => p.id)).size).toBe(50);
    expect(summarize(week.people)).toEqual({
      planned: 1697,
      present: 1687,
      allocated: 1680,
      absence: 56,
      depot: 14,
    });
    expect(summarize(staff(week)).present).toBe(1414);
    expect(issues(week).map((i) => [i.person.id, i.day])).toEqual([["M044", 4]]);
    expect(parse("4R 3P", 7)).toEqual([
      { site: "R", hours: 4 },
      { site: "P", hours: 3 },
    ]);
    expect(parse("3,25R 3,75P", 7)).toEqual([
      { site: "R", hours: 3.25 },
      { site: "P", hours: 3.75 },
    ]);
    for (const bad of ["7R 3P", "4R 3R", "7X", "7", "NaN", "3.1P 3.9R"])
      expect(typeof parse(bad, 7)).toBe("string");
    const plan = changeShift(week, "M042", 2, { kind: "plan", parts: [{ site: "P", hours: 7 }] });
    expect(plan.people[1].shifts[2].plan).toEqual([{ site: "P", hours: 7 }]);
    expect(plan.people[1].shifts[2].parts).toEqual(week.people[1].shifts[2].parts);
    expect(changeShift(week, "M042", 3, { kind: "submit", parts: [{ site: "P", hours: 7 }] })).toEqual(week);
    expect(changeShift(week, "DP-01", 2, { kind: "submit", parts: [{ site: "P", hours: 7 }] })).toEqual(week);
  });
  it("validates the last revision once, retaining the previous costs until then", () => {
    const initial = previewWeek();
    const changed = changeShift(initial, "M042", 2, {
      kind: "submit",
      parts: [
        { site: "R", hours: 3 },
        { site: "P", hours: 4 },
      ],
    });
    const original = costs(initial)[0].labor;
    expect(costs(changed)[0].labor).toBe(original);
    const approved = changeShift(changed, "M042", 2, { kind: "approve" });
    expect(costs(approved)[0].labor).toBe(original - 40);
    expect(changeShift(approved, "M042", 2, { kind: "approve" })).toEqual(approved);
  });
  it("excludes external hours from payroll and never adds matched invoices a second time", () => {
    let w = previewWeek();
    expect(exportCsv(w, "paie")).toBeNull();
    expect(exportCsv(w, "regie")).toBeNull();
    expect(changeShift(w, "M044", 4, { kind: "approve" })).toEqual(w);
    w = changeShift(w, "M044", 4, { kind: "submit", parts: [{ site: "P", hours: 7 }] });
    expect(exportCsv(w, "paie")).toBeNull();
    w = changeShift(w, "M044", 4, { kind: "approve" });
    const payroll = exportCsv(w, "paie")!;
    expect(
      new Set(
        payroll
          .trim()
          .split("\r\n")
          .slice(1)
          .map((l) => l.split(";")[1]),
      ).size,
    ).toBe(42);
    expect(payroll).not.toMatch(/DP-|EF-/);
    expect(payroll).toContain("M042;2026-12-10;ABS_AUT;;180");
    expect(ticketDetails(w, w.tickets[0]).claimed).toBe(141);
    for (const cost of [0, 0, 7000, 7000]) {
      w = advance(w, w.tickets[0]);
      expect(ticketDetails(w, w.tickets[0]).cost).toBe(cost);
    }
    expect(exportCsv(w, "regie")).toBeNull();
    w = advance(w, w.tickets[1]);
    expect(exportCsv(w, "regie")!.trim().split("\r\n")).toHaveLength(11);
    expect(exportCsv(w, "paie")).toBe(payroll);
    expect(total(costs(w), (r) => r.supplier)).toBe(14980);
    expect(total(costs(w), (r) => r.labor)).toBe(56000);
    expect(total(costs(w), (r) => r.delta)).toBe(-320);
  });
});
