import { describe, expect, it } from "vitest";

import { assistantActionChips, assistantContextChip, assistantModeLabel, voiceMeter, voiceSubtitle } from "./dock-presentation";

describe("assistantModeLabel", () => {
  it("names the page tab after the page it reads", () => {
    expect(assistantModeLabel("page", "estimate")).toBe("Ce devis");
    expect(assistantModeLabel("page", "materials")).toBe("Demandes de matériel");
    expect(assistantModeLabel("page", undefined)).toBe("Cette page");
  });

  it("gives the other modes their short names", () => {
    expect([assistantModeLabel("project", "estimate"), assistantModeLabel("help", "estimate"), assistantModeLabel("workbook", "workbook")])
      .toEqual(["Affaire", "Aide", "Classeur"]);
  });
});

describe("assistantContextChip", () => {
  it("names the selected line, then the page, and general help in help mode", () => {
    expect(assistantContextChip({ help: false, line: "Tube cuivre 42×1,5", page: "estimate" })).toBe("Ligne · Tube cuivre 42×1,5");
    expect(assistantContextChip({ help: false, line: "  ", page: "estimate" })).toBe("Devis");
    expect(assistantContextChip({ help: false, line: null, page: undefined })).toBe("Cette page");
    expect(assistantContextChip({ help: true, line: "Tube cuivre 42×1,5", page: "estimate" })).toBe("Aide générale");
  });
});

describe("assistantActionChips", () => {
  const none = { explainable: false, missingPrices: null, cctp: null };

  it("shows no chip when no action can run", () => {
    expect(assistantActionChips(none)).toEqual([]);
    expect(assistantActionChips({ ...none, missingPrices: 0, cctp: { count: 0, more: false } })).toEqual([]);
  });

  it("shows each chip only from its own declared state, with its counter", () => {
    expect(assistantActionChips({ ...none, explainable: true }).map(({ kind }) => kind)).toEqual(["explain"]);
    expect(assistantActionChips({ ...none, missingPrices: 2 })).toEqual([{ kind: "missing_prices", count: "2", label: "lignes sans prix" }]);
    expect(assistantActionChips({ ...none, missingPrices: 1 })).toEqual([{ kind: "missing_prices", count: "1", label: "ligne sans prix" }]);
    expect(assistantActionChips({ ...none, cctp: { count: 1, more: false } }))
      .toEqual([{ kind: "cctp", count: "1", label: "exigence CCTP à arbitrer" }]);
    expect(assistantActionChips({ ...none, cctp: { count: 10, more: true } }))
      .toEqual([{ kind: "cctp", count: "10+", label: "exigences CCTP à arbitrer" }]);
  });

  it("shows the send chip on a draft the editor checks, with the blockers it read, without a count before its answer or at zero", () => {
    expect(assistantActionChips({ ...none, sendBlockers: { count: 2 } }))
      .toEqual([{ kind: "send_blockers", count: "2", label: "Ce qui bloque l’envoi" }]);
    expect(assistantActionChips({ ...none, sendBlockers: { count: 0 } })).toEqual([{ kind: "send_blockers", count: null, label: "Ce qui bloque l’envoi" }]);
    expect(assistantActionChips({ ...none, sendBlockers: { count: null } })).toEqual([{ kind: "send_blockers", count: null, label: "Ce qui bloque l’envoi" }]);
    expect(assistantActionChips({ ...none, sendBlockers: null })).toEqual([]);
  });
});

describe("voiceMeter", () => {
  it("shows the time since the session started over the maximum, and its cost at the active rate", () => {
    // 134 s at 0,05 $ per active minute: 0,1117 $.
    expect(voiceMeter(134_400, true)).toEqual({ elapsed: "02:14 / 10:00", cost: "≈ 0,11 $" });
    expect(voiceMeter(0, true)).toEqual({ elapsed: "00:00 / 10:00", cost: "≈ 0,00 $" });
  });

  it("stops at the maximum duration and hides the cost outside an API key session", () => {
    expect(voiceMeter(900_000, true)).toEqual({ elapsed: "10:00 / 10:00", cost: "≈ 0,50 $" });
    expect(voiceMeter(61_000, false)).toEqual({ elapsed: "01:01 / 10:00", cost: null });
  });
});

describe("voiceSubtitle", () => {
  it("keeps the last paragraph, cut at a word from its end when long", () => {
    expect(voiceSubtitle("Première réponse.\n\nOffre à 84 euros préparée.")).toBe("Offre à 84 euros préparée.");
    const long = "mot ".repeat(60).trim() + " fin.";
    const subtitle = voiceSubtitle(long);
    expect(subtitle.startsWith("…mot")).toBe(true);
    expect(subtitle.endsWith("mot fin.")).toBe(true);
    expect(subtitle.length).toBeLessThanOrEqual(141);
  });
});
