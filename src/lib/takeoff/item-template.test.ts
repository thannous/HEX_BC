import { describe, expect, it } from "vitest";

import {
  diffItemTemplateDefinitions,
  itemTemplateDefinitionFromTemplate,
  itemTemplateDefinitionSchema,
  itemTemplateFromDefinition,
} from "./item-template";
import { PLUMBING_TEMPLATE, templatePosteDrafts } from "./plumbing-template";

describe("item template definitions", () => {
  const shipped = itemTemplateDefinitionFromTemplate(PLUMBING_TEMPLATE);

  it("round-trips the shipped template into the same items", () => {
    const parsed = itemTemplateDefinitionSchema.parse(JSON.parse(JSON.stringify(shipped)));
    const back = itemTemplateFromDefinition({ key: PLUMBING_TEMPLATE.id, version: 1, publicationId: null, definition: parsed });
    expect(templatePosteDrafts(back)).toEqual(templatePosteDrafts(PLUMBING_TEMPLATE));
  });

  it("refuses two lines sharing an identifier and an unknown qualifier", () => {
    const duplicated = structuredClone(shipped);
    duplicated.families[1].lines.push({ ...duplicated.families[1].lines[0] });
    expect(itemTemplateDefinitionSchema.safeParse(duplicated).success).toBe(false);
    const qualified = structuredClone(shipped) as unknown as { families: Array<{ lines: Array<Record<string, unknown>> }> };
    qualified.families[0].lines[0].qualifiers = { couleur: "rouge" };
    expect(itemTemplateDefinitionSchema.safeParse(qualified).success).toBe(false);
  });

  it("names what a correction adds, removes and changes, by line identifier", () => {
    const next = structuredClone(shipped);
    next.families[1].lines = next.families[1].lines.filter((line) => line.id !== "baignoire")
      .map((line) => line.id === "lavabo" ? { ...line, label: "Lavabo sur colonne" } : line);
    next.families[1].lines.push({ id: "lave-mains", label: "Lave-mains", expectedUnit: "u", measurementBasis: null,
      qualifiers: {}, synonyms: [] });
    const diff = diffItemTemplateDefinitions(shipped, next);
    expect(diff.added.map(({ line }) => line.id)).toEqual(["lave-mains"]);
    expect(diff.removed.map(({ line }) => line.id)).toEqual(["baignoire"]);
    expect(diff.changed.map(({ after }) => after.id)).toEqual(["lavabo"]);
  });

  it("keeps a line's identity when it moves to another family", () => {
    const next = structuredClone(shipped);
    const [moved] = next.families[1].lines.splice(0, 1);
    next.families[2].lines.unshift(moved);
    const diff = diffItemTemplateDefinitions(shipped, next);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(diff.changed).toEqual([expect.objectContaining({ after: moved, familyChanged: true })]);
  });

  it("reads a definition saved before references existed, keeps a reference as written, and drops an empty one", () => {
    expect(itemTemplateDefinitionSchema.parse(shipped).families[0]!.lines[0]).not.toHaveProperty("reference", expect.anything());
    const referenced = structuredClone(shipped) as unknown as { families: Array<{ lines: Array<Record<string, unknown>> }> };
    referenced.families[0]!.lines[0]!.reference = "  K_TuyPVCDi_100 ";
    referenced.families[0]!.lines[1]!.reference = "   ";
    const parsed = itemTemplateDefinitionSchema.parse(referenced);
    expect(parsed.families[0]!.lines[0]!.reference).toBe("K_TuyPVCDi_100");
    expect(JSON.stringify(parsed.families[0]!.lines[1])).not.toContain("reference");
    referenced.families[0]!.lines[0]!.reference = "K".repeat(65);
    expect(itemTemplateDefinitionSchema.safeParse(referenced).error?.issues[0]?.message).toBe("Référence : 64 caractères au plus.");
  });

  it("names a changed reference in the publication preview and carries it to the items it makes", () => {
    const next = structuredClone(shipped);
    next.families[1]!.lines[0]!.reference = "Car.bri.250";
    expect(diffItemTemplateDefinitions(shipped, next).changed.map(({ after }) => [after.id, after.reference]))
      .toEqual([["lavabo", "Car.bri.250"]]);
    const drafts = templatePosteDrafts(itemTemplateFromDefinition({ key: "plomberie", version: 2, publicationId: null, definition: next }));
    const lavabo = drafts.find(({ origin }) => origin.kind === "template" && origin.lineId === "lavabo")!;
    expect(lavabo.origin).toEqual(expect.objectContaining({ lineId: "lavabo", reference: "Car.bri.250" }));
    // A line without a reference keeps the origin it had: the same provenance, the same digest.
    const wc = drafts.find(({ origin }) => origin.kind === "template" && origin.lineId === "wc")!;
    expect(Object.keys(wc.origin)).not.toContain("reference");
  });
});
