import { describe, expect, it } from "vitest";

import { ESTIMATE_GATING_FLAG_KEYS } from "@/lib/estimates/gating-policy";

import { presentSendBlockers, sendBlockerCandidateLineIds } from "./send-blockers";

const versionId = "version-1";
const projectId = "affaire-1";
type Flag = Parameters<typeof presentSendBlockers>[0]["gating"]["blockingFlags"][number];

function flag(key: string, overrides: Partial<Flag> = {}): Flag {
  return { key, severity: "blocking", count: 1, item_ids: [], label: `Libellé ${key}`, description: `Description ${key}`, ...overrides };
}
function gating(blockingFlags: Flag[], warningFlags: Flag[] = []) {
  return { blockingFlags, warningFlags, checkedAt: "2026-12-01T13:05:00.000Z" };
}
const titles = new Map([["l1", "Tube cuivre"], ["l2", "Vanne à sphère"], ["l3", "Calorifuge"], ["l4", "Collier"], ["l5", "Manchon"]]);

describe("presentSendBlockers", () => {
  it("renders every flag of the control, in its order and section, with the control's own label and description", () => {
    // A tenant may move a flag to the warnings: the sections follow the result, never a copied list.
    const keys = [...ESTIMATE_GATING_FLAG_KEYS];
    const blocking = keys.filter((_, index) => index % 3 !== 0).map((key, index) => flag(key, { label: `Bloquant ${index} du contrôle`, description: `Pourquoi ${index}` }));
    const warnings = keys.filter((_, index) => index % 3 === 0).map((key, index) => flag(key, { severity: "warning", label: `Avertissement ${index} du contrôle`, description: `Note ${index}` }));
    const reading = presentSendBlockers({ gating: gating(blocking, warnings), versionId, projectId, titles });
    if (!reading.draft) throw new Error("A draft reading was expected.");
    const shown = (list: typeof reading.blocking) => list.map(({ key, label, description, severity }) => ({ key, label, description, severity }));
    const given = (list: Flag[]) => list.map(({ key, label, description, severity }) => ({ key, label, description, severity }));
    expect(shown(reading.blocking)).toEqual(given(blocking));
    expect(shown(reading.warnings)).toEqual(given(warnings));
    expect(reading.checkedAt).toBe("2026-12-01T13:05:00.000Z");
  });

  it("says the six decisions are never forced, any other blocker is forced by an administrator, and a warning is not forced", () => {
    const never = ["not_priced_unclassified", "priced_line_placeholder_amount", "excluded_without_reason", "offer_limits_required",
      "provisional_quantity_mention_missing", "offer_choice_unreadable"];
    const reading = presentSendBlockers({
      gating: gating([...never.map((key) => flag(key)), flag("missing_price"), flag("rule_violation")], [flag("price_outlier", { severity: "warning" })]),
      versionId, projectId, titles,
    });
    if (!reading.draft) throw new Error("A draft reading was expected.");
    expect(reading.blocking.map(({ key, forcing }) => [key, forcing])).toEqual([
      ...never.map((key) => [key, "never"]), ["missing_price", "admin"], ["rule_violation", "admin"],
    ]);
    expect(reading.warnings.map(({ forcing }) => forcing)).toEqual([null]);
  });

  it("names the first three lines of the version, counts the others, and never names an identifier that is not one of its lines", () => {
    const reading = presentSendBlockers({
      gating: gating([
        flag("missing_price", { count: 5, item_ids: ["l1", "l2", "l3", "l4", "l5"] }),
        flag("missing_quantity", { count: 2, item_ids: ["foreign", "l2"] }),
        flag("line_nature_mismatch", { count: 1, item_ids: ["foreign"] }),
      ]),
      versionId, projectId, titles,
    });
    if (!reading.draft) throw new Error("A draft reading was expected.");
    expect(reading.blocking.map(({ target }) => target)).toEqual([
      { kind: "lines", lines: [{ id: "l1", title: "Tube cuivre" }, { id: "l2", title: "Vanne à sphère" }, { id: "l3", title: "Calorifuge" }], more: 2 },
      { kind: "lines", lines: [{ id: "l2", title: "Vanne à sphère" }], more: 0 },
      { kind: "version" },
    ]);
  });

  it("gives a version flag no line, and a register flag the affaire's register filtered on its entries", () => {
    const reading = presentSendBlockers({
      gating: gating([
        // The budget flag is a quality flag by category: only its identifier says it names the version.
        flag("total_exceeds_budget", { item_ids: [versionId] }),
        flag("rule_violation", { category: "approvals" }),
        flag("critical_missing_pieces", { category: "documents", count: 2 }),
      ]),
      versionId, projectId, titles: new Map([[versionId, "Le devis lui-même"]]),
    });
    if (!reading.draft) throw new Error("A draft reading was expected.");
    const [budget, rules, register] = reading.blocking;
    expect(budget.target).toEqual({ kind: "version" });
    expect(rules.target).toEqual({ kind: "version" });
    if (register.target.kind !== "register") throw new Error("The register flag must point at the register.");
    const href = new URL(register.target.href, "https://mergeone.test");
    expect(href.pathname).toBe(`/dashboard/affaires/${projectId}`);
    expect([...href.searchParams.values()].sort()).toEqual(["critical", "missing_piece", "open"]);
  });
});

describe("sendBlockerCandidateLineIds", () => {
  it("asks only the titles a card names: three per line flag, never the version or a register flag", () => {
    expect(sendBlockerCandidateLineIds(gating([
      flag("missing_price", { item_ids: ["l1", "l2", "l3", "l4"] }),
      flag("no_pdf_generated", { item_ids: [versionId] }),
      flag("critical_open_questions", { category: "register", item_ids: ["entry-1"] }),
    ], [flag("price_outlier", { severity: "warning", item_ids: ["l3", "l5"] })]), versionId)).toEqual(["l1", "l2", "l3", "l5"]);
  });
});
