import { describe, expect, it } from "vitest";

import { assistantContextLabels, assistantLabelContext, assistantPageSelection, assistantScreenLabel } from "./context-label";

const projectId = "8a0d1c7e-2b9f-4e61-8c3a-7d4e2f1b0001";
const versionId = "8a0d1c7e-2b9f-4e61-8c3a-7d4e2f1b0002";
const lineId = "8a0d1c7e-2b9f-4e61-8c3a-7d4e2f1b0003";
const editor = { kind: "project" as const, projectId, screen: { screen: "estimate_editor" as const, versionId } };

describe("assistantScreenLabel", () => {
  it("names the screen after the page it reads", () => {
    expect(assistantScreenLabel("estimate")).toBe("Ce devis");
    expect(assistantScreenLabel("takeoff_review")).toBe("Revue du métré");
    expect(assistantScreenLabel("materials")).toBe("Demandes de matériel");
    expect(assistantScreenLabel(undefined)).toBe("Cette page");
  });
});

describe("assistantPageSelection", () => {
  it("keeps a named line of the context's own estimate only", () => {
    expect(assistantPageSelection(editor, "estimate", { versionId, lineId, label: " Tube cuivre " }))
      .toEqual({ versionId, lineId, label: "Tube cuivre" });
    expect(assistantPageSelection(editor, "estimate", { versionId, lineId, label: "  " })).toBeNull();
    expect(assistantPageSelection(editor, "estimate", { versionId, lineId: null, label: "Tube cuivre" })).toBeNull();
    expect(assistantPageSelection(editor, "estimate", { versionId: projectId, lineId, label: "Tube cuivre" })).toBeNull();
    expect(assistantPageSelection({ kind: "catalogue" }, "catalogue", { versionId, lineId, label: "Tube cuivre" })).toBeNull();
  });
});

describe("assistantContextLabels", () => {
  const selection = { versionId, lineId, label: "Tube cuivre" };

  it("offers the selection, the screen and the affaire, most precise first", () => {
    expect(assistantContextLabels({ context: editor, page: "estimate", selection, projectId })).toEqual([
      { level: "selection", label: "Ligne · Tube cuivre" }, { level: "screen", label: "Ce devis" }, { level: "affaire", label: "Affaire" },
    ]);
    expect(assistantContextLabels({ context: editor, page: "estimate", selection: null, projectId }).map(({ label }) => label))
      .toEqual(["Ce devis", "Affaire"]);
  });

  it("waits for the affaire it does not know yet, and gives the affaire's own page one label", () => {
    expect(assistantContextLabels({ context: { kind: "estimate", versionId }, page: "estimateDiff", selection: null, projectId: undefined })
      .map(({ label }) => label)).toEqual(["Comparaison de versions"]);
    expect(assistantContextLabels({ context: { kind: "project", projectId, screen: { screen: "affaire" } }, page: "project", selection: null, projectId })
      .map(({ label }) => label)).toEqual(["Affaire"]);
  });

  it("offers the page alone outside an affaire, and nothing on a page that is only help", () => {
    expect(assistantContextLabels({ context: { kind: "catalogue" }, page: "catalogue", selection: null, projectId: null }))
      .toEqual([{ level: "screen", label: "Catalogue" }]);
    expect(assistantContextLabels({ context: { kind: "help" }, page: "profile", selection: null, projectId: null }).map(({ label }) => label))
      .toEqual(["Mon profil"]);
    expect(assistantContextLabels({ context: { kind: "help" }, page: undefined, selection: null, projectId: null })).toEqual([]);
  });
});

describe("assistantLabelContext", () => {
  it("sends the page for its selection or screen, the affaire alone, then MergeOne's help", () => {
    expect(assistantLabelContext("selection", editor, projectId)).toBe(editor);
    expect(assistantLabelContext("screen", editor, projectId)).toBe(editor);
    expect(assistantLabelContext("affaire", editor, projectId)).toEqual({ kind: "project", projectId, screen: { screen: "affaire" } });
    expect(assistantLabelContext(null, editor, projectId)).toEqual({ kind: "help" });
    expect(assistantLabelContext("affaire", { kind: "catalogue" }, null)).toEqual({ kind: "help" });
  });
});
