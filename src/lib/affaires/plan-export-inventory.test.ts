import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { matchDaluxFiles } from "./dalux-file-list";
import { applyPlanFolderChoices, groupPlanRepresentations, inspectPlanExport, reconcilePlanSelection } from "./plan-export-inventory";
import { planExportOriginSchema } from "./plan-export-origin";

const bytes = new TextEncoder().encode("plan de test");
const drawing = (path: string) => {
  const file = new File([bytes], path.split("/").at(-1)!);
  Object.defineProperty(file, "webkitRelativePath", { value: path });
  return file;
};

describe("plan export originals", () => {
  it("keeps relative paths, opens the selected bytes, and offers Excel only as a file list", async () => {
    const zip = zipSync({ "DCE/P101.pdf": bytes, "DCE/P101.dwg": bytes, "DCE/index.xlsx": bytes, "DCE/note.txt": bytes });
    const { drawings, registers } = await inspectPlanExport([new File([new Uint8Array(zip)], "DCE.zip")]);
    expect(registers.map(file => file.path)).toEqual(["DCE/index.xlsx"]);
    expect(drawings.map(file => file.path)).toEqual(["DCE/P101.pdf", "DCE/P101.dwg"]);
    const selected = await drawings[0].file();
    expect(selected.name).toBe("P101.pdf");
    expect(new Uint8Array(await selected.arrayBuffer())).toEqual(bytes);
    // A Box file list may cover only the published PDF.
    const groups = groupPlanRepresentations(drawings, new Map([["DCE/P101.pdf", { sheetNumber: "ARC-101", declaredRevision: "B" }]]));
    expect(groups).toEqual([drawings]);
  });
  it("lets a member select one representation for each of two buildings with homonymous plans", async () => {
    const paths = ["A/PDF/Plan.pdf", "A/DWG/Plan.dwg", "B/PDF/Plan.pdf", "B/DWG/Plan.dwg"];
    const { drawings } = await inspectPlanExport(paths.map(drawing));
    expect(groupPlanRepresentations(drawings, new Map()).map(group => group.map(d => d.path))).toEqual([paths.slice(0, 2), paths.slice(2)]);
    expect(groupPlanRepresentations([drawings[0], drawings[3]], new Map())).toEqual([[drawings[0]], [drawings[3]]]);
  });
  it("does not infer a Box row from an ambiguous basename or a conflicting explicit folder", () => {
    const paths = ["Export/A/Plan.pdf", "Export/B/Plan.pdf"];
    const matches = matchDaluxFiles([{ name: "Plan.pdf", folder: "A", daluxVersion: "7" }, { name: "Plan.pdf", folder: "B", daluxVersion: "3" }], paths);
    expect(matches.get(paths[0])).toMatchObject({ automatic: true, options: [{ daluxVersion: "7" }] });
    expect(matchDaluxFiles([{ name: "Plan.pdf" }], paths).get(paths[1])?.automatic).toBe(false);
    expect(matchDaluxFiles([{ name: "Plan.pdf", folder: "Z" }], [paths[0]]).get(paths[0])?.automatic).toBe(false);
    const repeated = ["Livraison 1/A/Plan.pdf", "Livraison 2/A/Plan.pdf"];
    expect(matchDaluxFiles([{ name: "Plan.pdf", folder: "A" }], repeated).get(repeated[0])?.automatic).toBe(false);
  });
  it("arbitrates an explicit sheet and index across folders until the estimator distinguishes the folders", () => {
    const plans = ["Plans publiés/ARC-101.pdf", "Fichiers natifs/ARC-101.dwg"].map(path => ({ path }));
    const groups = groupPlanRepresentations(plans, new Map(plans.map(file => [file.path, { sheetNumber: "ARC-101", declaredRevision: "B" }])));
    const paths = plans.map(file => file.path);
    expect(groups).toEqual([plans]);
    expect(reconcilePlanSelection(groups, paths)).toEqual([]);
    expect(reconcilePlanSelection(applyPlanFolderChoices(groups, new Set(paths)), paths)).toEqual(paths);
  });
  it("keeps revision hints on their own sheet and validates split deposits using only declared identities", () => {
    const paths = ["Plan.pdf", "Plan.dwg", "Plan.dxf"];
    const plans = paths.map(path => ({ path }));
    const facts = new Map([
      [paths[0], { sheetNumber: "S-1", declaredRevision: "" }],
      [paths[1], { sheetNumber: "S-1", declaredRevision: "A" }],
      [paths[2], { sheetNumber: "S-2", declaredRevision: "B" }],
    ]);
    expect(reconcilePlanSelection(groupPlanRepresentations(plans, facts), paths)).toEqual([paths[2]]);
    expect(reconcilePlanSelection(groupPlanRepresentations(plans.slice(0, 2), facts, "deposit"), paths.slice(0, 2))).toEqual(paths.slice(0, 2));
    facts.set(paths[0], { sheetNumber: "S-1", declaredRevision: "B" });
    expect(reconcilePlanSelection(groupPlanRepresentations(plans, facts), paths)).toEqual(paths);
    facts.set(paths[0], { sheetNumber: "S-1", declaredRevision: "A" });
    facts.set(paths[2], { sheetNumber: "S-2", declaredRevision: "A" });
    expect(reconcilePlanSelection(groupPlanRepresentations(plans, facts), paths)).toEqual([paths[2]]);
    expect(reconcilePlanSelection(groupPlanRepresentations(plans.slice(0, 2), facts, "deposit"), paths.slice(0, 2))).toEqual([]);
  });
  it("rejects ambiguous paths and limits the entire delivery including unselected files", async () => {
    await expect(inspectPlanExport([drawing("DCE/a.pdf"), drawing("DCE/A.pdf")])).rejects.toThrow(/plusieurs fois/);
    const annex = drawing("DCE/annexe.txt");
    Object.defineProperty(annex, "size", { value: 500 * 1024 * 1024 });
    await expect(inspectPlanExport([annex, drawing("DCE/plan.pdf")])).rejects.toThrow(/500 Mio/);
  });
  it.each(["autocad", "gstarcad", "other_cad", "dalux_box", "dalux_sync", "dalux_tender"])("preserves the declared source %s", source => {
    const origin = { source, importId: crypto.randomUUID(), relativePath: "Livraison/étage.dxf" };
    expect(planExportOriginSchema.parse(origin)).toEqual(origin);
    expect(planExportOriginSchema.safeParse({ ...origin, daluxVersion: "3" }).success).toBe(source.startsWith("dalux_"));
  });
});
