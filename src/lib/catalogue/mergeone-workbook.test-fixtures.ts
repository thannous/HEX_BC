import type { MergeOneWorkbookContent } from "@/lib/catalogue/mergeone-workbook-write";

export const EMPTY_ARTICLE_LAYING = { labor_hours_per_unit: null, labor_role_id: null, default_k_fo: null, default_k_mo: null };

/** A fictional company's catalogue, as an export writes it. No customer data. */
export const SAMPLE_IDS = {
  article: "11111111-1111-4111-8111-111111111111",
  article2: "11111111-1111-4111-8111-111111111112",
  tariff: "22222222-2222-4222-8222-222222222221",
  kit: "33333333-3333-4333-8333-333333333331",
};

export function sampleWorkbookContent(): MergeOneWorkbookContent {
  return {
    generatedAt: new Date("2026-12-09T10:00:00Z"),
    scope: "Exemple fictif : catalogue de démonstration.",
    lists: {
      units: ["u", "ml", "m²", "kg"],
      families: ["Démo Tube", "Démo Raccord"],
      suppliers: ["Comptoir Démo", "Négoce Exemple"],
      laborRoles: ["Monteur démo"],
      lineTypes: ["Fourniture", "Main-d’œuvre", "Matériel", "Sous-traitance"],
      yesNo: ["oui", "non"],
    },
    rows: {
      articles: [
        {
          id: SAMPLE_IDS.article, reference: "DEMO-TUBE-20", designation: "Tube démo Ø20", family: "Démo Tube",
          product_type: "Tube", material: "Acier", grade: null, dimensions: "Ø20", standard: null, unit: "ml",
          reference_price: 190, labor_hours_per_unit: 0.3125, labor_role: "Monteur démo",
          default_k_fo: 999_999_999.999999, default_k_mo: 0, archived: false,
        },
        {
          id: SAMPLE_IDS.article2, reference: "-DEMO-NEG", designation: "=HYPERLINK(\"http://exemple.test\")", family: null,
          product_type: null, material: null, grade: null, dimensions: null, standard: null, unit: "u",
          reference_price: null, archived: true,
        },
      ],
      tariffs: [
        {
          id: SAMPLE_IDS.tariff, supplier: "Comptoir Démo", product_reference: "DEMO-TUBE-20",
          product_designation: "Tube démo Ø20", supplier_sku: "CD-20", unit_price: 175, unit: "ml", currency: "EUR",
          min_quantity: 1, valid_from: "2026-11-01", valid_to: "2027-04-30", notes: "@remise chantier", state: "À jour",
          archived: false,
        },
      ],
      kits: [
        { id: SAMPLE_IDS.kit, code: "KIT-DEMO", name: "Kit démo réseau", unit: "ml", description: null, dry_cost: 1234, archived: false },
      ],
      kitLines: [
        {
          kit_id: SAMPLE_IDS.kit, kit_code: "KIT-DEMO", position: 1, line_type: "Fourniture", product_reference: "DEMO-TUBE-20",
          title: "Tube démo Ø20", quantity: 1, unit: "ml", k_fo: 1, h_mo: 0, labor_role: null, unit_cost: null, remove: false,
        },
        {
          kit_id: SAMPLE_IDS.kit, kit_code: "KIT-DEMO", position: 2, line_type: "Main-d’œuvre", product_reference: null,
          title: "Pose démo", quantity: 1, unit: "h", k_fo: 1, h_mo: 0.25, labor_role: "Monteur démo", unit_cost: 4500, remove: false,
        },
      ],
    },
  };
}
