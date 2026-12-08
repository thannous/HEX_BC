import { describe, expect, it } from "vitest";

import { itemTemplateDefinitionSchema } from "./item-template";
import { guessItemTemplateColumns, itemTemplateHeaderRowIndex } from "./item-template-columns";
import {
  ITEM_TEMPLATE_EXAMPLE, ITEM_TEMPLATE_EXAMPLE_GUIDE_SHEET, itemTemplateExampleGuideRows, itemTemplateExampleWorkbook,
} from "./item-template-example";
import { ITEM_TEMPLATE_EXPORT_HEADERS } from "./item-template-file";
import { readItemTemplateFile } from "./item-template-file-read";
import { readItemTemplateRows } from "./item-template-import";

// The example a member downloads, read back as the dialog reads a picked file. Ways it could mislead: a column the
// import no longer recognises, the guide sheet chosen over the lines, a line in error or merged into another.
async function pickedExample() {
  const blob = await itemTemplateExampleWorkbook();
  const bytes = await blob.arrayBuffer();
  return { name: "Exemple_import_gabarit_MergeOne.xlsx", size: bytes.byteLength, arrayBuffer: async () => bytes };
}

describe("the item template example", () => {
  it("is a valid fictional definition with full lines next to minimal ones", () => {
    expect(itemTemplateDefinitionSchema.safeParse(ITEM_TEMPLATE_EXAMPLE).success).toBe(true);
    const lines = ITEM_TEMPLATE_EXAMPLE.families.flatMap((family) => family.lines);
    expect(lines.some((line) => line.reference && line.measurementBasis && line.synonyms.length
      && Object.keys(line.qualifiers).length >= 3)).toBe(true);
    expect(lines.some((line) => !line.reference && !line.measurementBasis && !line.synonyms.length
      && !Object.keys(line.qualifiers).length)).toBe(true);
  });

  it("reads back through the import: every column recognised, the « Gabarit » sheet chosen, nothing in error", async () => {
    const content = await readItemTemplateFile(await pickedExample());
    if ("refusal" in content || content.kind !== "sheets") throw new Error(JSON.stringify(content));
    expect(content.names).toEqual(["Gabarit", ITEM_TEMPLATE_EXAMPLE_GUIDE_SHEET]);
    expect(content.names[content.selected]).toBe("Gabarit");

    const { matrix } = content.sheet;
    const header = itemTemplateHeaderRowIndex(matrix);
    const columns = guessItemTemplateColumns(matrix[header]!);
    expect(columns.filter((column) => column.role)).toHaveLength(13);
    const reading = readItemTemplateRows(matrix, columns, header);
    expect(reading.shape).toBe("families");
    expect(reading.errors).toEqual([]);
    expect(reading.collapsed).toEqual([]);
    expect(reading.families.map((family) => [family.title, family.lines.length])).toEqual([
      ["Eau froide (EF)", 4], ["Évacuations (EU/EV)", 3], ["Appareils sanitaires", 2],
    ]);
    const tube = reading.families[0]!.lines[0]!;
    expect(tube).toMatchObject({ id: "tube-cuivre-14-16", reference: "K_ExTubCu_12", expectedUnit: "ml",
      qualifiers: { network: "EF", material: "Cuivre", diameter: "DN12" }, synonyms: ["Cuivre 14/16", "Tube Cu 14"] });
  });

  it("explains every column of the « Gabarit » sheet in its « Mode d’emploi » sheet", async () => {
    const content = await readItemTemplateFile(await pickedExample());
    if ("refusal" in content || content.kind !== "sheets") throw new Error(JSON.stringify(content));
    const guide = content.read(1).matrix;
    expect(guide[0]).toEqual(["Colonne", "Obligatoire ?", "Rôle"]);
    expect(guide.slice(1, 14).map((row) => row[0])).toEqual([...ITEM_TEMPLATE_EXPORT_HEADERS]);
    const filled = (rows: readonly (readonly string[])[]) => rows.map((row) => row.filter(Boolean));
    expect(filled(guide)).toEqual(filled(itemTemplateExampleGuideRows()));
    const text = guide.flat().join("\n");
    expect(text).toContain("Les colonnes de quantité et de prix sont ignorées");
    expect(text).toContain("MergeOne lit la feuille « Gabarit »");
  });
});
