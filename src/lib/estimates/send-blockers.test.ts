import { describe, expect, it } from "vitest";

import { ESTIMATE_GATING_FLAG_KEYS } from "@/lib/estimates/gating-policy";

import { displaySendBlockers, editorSendAlertFlags, estimateLinesInOrder, presentSendBlockers, resolveEstimateDeliveryState, sendBlockersNameLines, type EstimateTreeRow } from "./send-blockers";

const versionId = "version-1";
const projectId = "affaire-1";
type Flag = Parameters<typeof presentSendBlockers>[0]["gating"]["blockingFlags"][number];

function flag(key: string, overrides: Partial<Flag> = {}): Flag {
  return { key, severity: "blocking", count: 1, item_ids: [], label: `Libellé ${key}`, description: `Description ${key}`, ...overrides };
}
function gating(blockingFlags: Flag[], warningFlags: Flag[] = []) {
  return { blockingFlags, warningFlags, checkedAt: "2026-12-01T13:05:00.000Z" };
}
const lines = [{ id: "l1", title: "Tube cuivre" }, { id: "l2", title: "Vanne à sphère" }, { id: "l3", title: "Calorifuge" },
  { id: "l4", title: "Collier" }, { id: "l5", title: "Manchon" }];

describe("presentSendBlockers", () => {
  it("renders every flag of the control, in its order and section, with the control's own label and description", () => {
    // A tenant may move a flag to the warnings: the sections follow the result, never a copied list.
    const keys = [...ESTIMATE_GATING_FLAG_KEYS];
    const blocking = keys.filter((_, index) => index % 3 !== 0).map((key, index) => flag(key, { label: `Bloquant ${index} du contrôle`, description: `Pourquoi ${index}` }));
    const warnings = keys.filter((_, index) => index % 3 === 0).map((key, index) => flag(key, { severity: "warning", label: `Avertissement ${index} du contrôle`, description: `Note ${index}` }));
    const reading = presentSendBlockers({ gating: gating(blocking, warnings), versionId, projectId, lines });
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
      versionId, projectId, lines,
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
      versionId, projectId, lines,
    });
    if (!reading.draft) throw new Error("A draft reading was expected.");
    expect(reading.blocking.map(({ target }) => target)).toEqual([
      { kind: "lines", lines: [{ id: "l1", title: "Tube cuivre" }, { id: "l2", title: "Vanne à sphère" }, { id: "l3", title: "Calorifuge" }], more: 2 },
      { kind: "lines", lines: [{ id: "l2", title: "Vanne à sphère" }], more: 0 },
      { kind: "version" },
    ]);
  });

  it("names the three lines that come first in the estimate, not the first identifiers, then counts the others", () => {
    // The control sorts a flag's identifiers; the grid shows a section before what it holds, siblings by position.
    const rows: EstimateTreeRow[] = [
      { id: "s-b", parent_id: null, position: 2, item_type: "section", title: "Lot 2" },
      { id: "s-a", parent_id: null, position: 1, item_type: "section", title: "Lot 1" },
      { id: "s-c", parent_id: "s-a", position: 2, item_type: "section", title: "Lot 1.1" },
      { id: "a-line", parent_id: "s-b", position: 1, item_type: "line", title: "Collier" },
      { id: "b-line", parent_id: "s-c", position: 1, item_type: "line", title: "Calorifuge" },
      { id: "c-line", parent_id: "s-a", position: 1, item_type: "line", title: "Tube cuivre" },
      { id: "d-line", parent_id: "s-a", position: 3, item_type: "line", title: "Vanne à sphère" },
      { id: "e-line", parent_id: null, position: 3, item_type: "line", title: "Manchon" },
    ];
    const reading = presentSendBlockers({
      gating: gating([flag("missing_price", { count: 5, item_ids: ["a-line", "b-line", "c-line", "d-line", "e-line"] })]),
      versionId, projectId, lines: estimateLinesInOrder(rows),
    });
    if (!reading.draft) throw new Error("A draft reading was expected.");
    expect(reading.blocking[0]!.target).toEqual({ kind: "lines", more: 2, lines: [
      { id: "c-line", title: "Tube cuivre" }, { id: "b-line", title: "Calorifuge" }, { id: "d-line", title: "Vanne à sphère" },
    ] });
    const display = displaySendBlockers([
      flag("missing_price", { item_ids: ["a-line", "b-line", "c-line", "d-line", "e-line", "other", "a-line", versionId] }),
      flag("no_pdf_generated", { item_ids: ["e-line"] }),
      flag("critical_open_questions", { item_ids: ["a-line"] }),
    ], versionId, rows);
    expect(display.map(({ target }) => target)).toEqual([reading.blocking[0]!.target, null, null]);
    expect(JSON.stringify(display)).not.toMatch(/Collier|Manchon|a-line|e-line|item_ids/);
  });

  it("gives a version flag no line, and a register flag the affaire's register filtered on its entries", () => {
    const reading = presentSendBlockers({
      gating: gating([
        // The budget flag is a quality flag by category: only its identifier says it names the version.
        flag("total_exceeds_budget", { item_ids: [versionId] }),
        flag("rule_violation", { category: "approvals" }),
        flag("critical_missing_pieces", { category: "documents", count: 2 }),
      ]),
      versionId, projectId, lines: [{ id: versionId, title: "Le devis lui-même" }],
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

describe("editorSendAlertFlags", () => {
  const pdf = { ...flag("no_pdf_generated"), itemIds: [versionId] };
  const other = { ...flag("version_zero_review_pending"), itemIds: [versionId] };

  it("keeps an empty draft quiet even after adding a lot", () => {
    const lots = [{ id: "lot", parent_id: null, position: 1, item_type: "section", title: "Lot 1" }];
    expect(editorSendAlertFlags([pdf], 0)).toEqual([]);
    expect(editorSendAlertFlags([pdf], estimateLinesInOrder(lots).length)).toEqual([]);
  });

  it("keeps the other alerts, the full send check and the alert from the first line", () => {
    const blockers = [pdf, other];
    expect(editorSendAlertFlags(blockers, 0)).toEqual([other]);
    expect(blockers).toEqual([pdf, other]);
    expect(editorSendAlertFlags(blockers, 1)).toEqual([pdf, other]);
  });
});

// TI-855: the send's state is the send control's answer to the draft as it stands, whatever the calculation criteria say.
describe("resolveEstimateDeliveryState", () => {
  const pdf = { ...flag("no_pdf_generated"), itemIds: [versionId] };
  const price = { ...flag("missing_price"), itemIds: ["l1"] };
  const draft = { isDraft: true, isChecking: false, hasUnsavedWork: false, previousBlockingFlags: [] };
  const answer = (blockingFlags: (typeof pdf)[], canSend = blockingFlags.length === 0) => ({ canSend, blockingFlags });

  it("keeps a draft blocked by its missing PDF alone, and names it", () => {
    expect(resolveEstimateDeliveryState({ ...draft, answer: answer([pdf]) })).toEqual({ kind: "blocked", flags: [pdf] });
    expect(resolveEstimateDeliveryState({ ...draft, answer: answer([price, pdf]) })).toEqual({ kind: "blocked", flags: [price, pdf] });
  });

  it("reads « ready » only from an answer to the current draft that allows the send", () => {
    expect(resolveEstimateDeliveryState({ ...draft, answer: answer([]) })).toEqual({ kind: "ready" });
    expect(resolveEstimateDeliveryState({ ...draft, answer: null, isChecking: true })).toEqual({ kind: "checking" });
    expect(resolveEstimateDeliveryState({ ...draft, answer: null })).toEqual({ kind: "unknown" });
    // A refusal whose reasons could not be read is not a « ready ».
    expect(resolveEstimateDeliveryState({ ...draft, answer: answer([], false) })).toEqual({ kind: "unknown" });
  });

  it("does not call ready a draft whose latest work is still on screen only", () => {
    const unsaved = { ...draft, hasUnsavedWork: true };
    expect(resolveEstimateDeliveryState({ ...unsaved, answer: answer([]) })).toEqual({ kind: "checking" });
    // What blocked the saved draft is still named: only the save can lift it.
    expect(resolveEstimateDeliveryState({ ...unsaved, answer: answer([pdf]) })).toEqual({ kind: "blocked", flags: [pdf] });
    expect(resolveEstimateDeliveryState({ ...unsaved, isDraft: false, answer: answer([]) })).toEqual({ kind: "issued" });
  });

  it("does not call a blocker lifted, nor a draft still ready, while a write is checked", () => {
    const checking = { ...draft, answer: null, isChecking: true };
    expect(resolveEstimateDeliveryState({ ...checking, previousBlockingFlags: [pdf] })).toEqual({ kind: "blocked", flags: [pdf] });
    // The earlier answer said « ready »: it answered another draft.
    expect(resolveEstimateDeliveryState({ ...checking, previousBlockingFlags: [] })).toEqual({ kind: "checking" });
    // The check failed: the earlier blockers are not repeated as today's.
    expect(resolveEstimateDeliveryState({ ...draft, answer: null, previousBlockingFlags: [pdf] })).toEqual({ kind: "unknown" });
  });

  it("claims nothing about the send of a version that already left", () => {
    expect(resolveEstimateDeliveryState({ ...draft, isDraft: false, answer: answer([pdf]) })).toEqual({ kind: "issued" });
  });
});

describe("estimateLinesInOrder", () => {
  it("puts a line whose parent is not read at the root by its position, and a line the root never reaches last", () => {
    const rows: EstimateTreeRow[] = [
      { id: "root-line", parent_id: null, position: 3, item_type: "line", title: "Manchon" },
      { id: "s-root", parent_id: null, position: 1, item_type: "section", title: "Lot 1" },
      { id: "in-root", parent_id: "s-root", position: 1, item_type: "line", title: "Tube cuivre" },
      { id: "orphan", parent_id: "s-unread", position: 2, item_type: "line", title: "Collier" },
      // Two sections that are each other's parent: nothing under them is reached from the root.
      { id: "s-x", parent_id: "s-y", position: 1, item_type: "section", title: "Lot X" },
      { id: "s-y", parent_id: "s-x", position: 2, item_type: "section", title: "Lot Y" },
      { id: "in-cycle", parent_id: "s-x", position: 1, item_type: "line", title: "Calorifuge" },
    ];
    expect(estimateLinesInOrder(rows).map(({ id }) => id)).toEqual(["in-root", "orphan", "root-line", "in-cycle"]);
  });
});

describe("sendBlockersNameLines", () => {
  it("asks for the version's lines only when a line flag names one: never for the version or a register flag", () => {
    const register = flag("critical_open_questions", { category: "register", item_ids: ["entry-1"] });
    expect(sendBlockersNameLines(gating([flag("no_pdf_generated", { item_ids: [versionId] }), register]), versionId)).toBe(false);
    expect(sendBlockersNameLines(gating([register], [flag("price_outlier", { severity: "warning", item_ids: ["l3"] })]), versionId)).toBe(true);
  });
});
