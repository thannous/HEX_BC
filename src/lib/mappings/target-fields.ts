/**
 * The fields an import column can map to, their labels and groups, without zod: the mapping screens load this module,
 * and schemas.ts builds the request schemas on it and re-exports it.
 */

// Value targets feed estimate lines. `h_mo_majoration` keeps the legacy meaning "unit not
// declared": the import refuses a non-empty value until the column declares % (100 = neutral),
// a coefficient or the OPTIMA additive convention (P-11, D11, sub-lot 2.3).
// `imposed_pu_ht`: the sale unit price set outside the tool, imposed on the engine 3 line (its PU de vente
// imposé); « Prix unitaire de vente » stays a check and « Prix fourniture » the supply cost.
const VALUE_MAPPING_TARGET_FIELDS = [
  "dpgf_number",
  "hex_code",
  "designation",
  "quantity",
  "unit",
  "unit_price_ht",
  "imposed_pu_ht",
  "total_ht",
  "category",
  "supply_type",
  "supplier_ref",
  "labor_hours",
  "labor_hours_per_unit",
  "h_mo_majoration",
  "h_mo_majoration_percent",
  "h_mo_majoration_coefficient",
  "h_mo_majoration_additive",
  "notes",
] as const;

// Role targets never become line values: `control_*` columns are recomputed amounts used to
// check the import, `param_*` columns are workbook parameters read from their parameter row,
// `unsupported_*` columns are recognised and reported as not supported (D11).
const CONTROL_MAPPING_TARGET_FIELDS = [
  "control_unit_price",
  "control_total_price",
  "control_supply_unit_price",
  "control_supply_total",
  "control_marked_up_hours_per_unit",
  "control_total_hours",
] as const;

const PARAMETER_MAPPING_TARGET_FIELDS = [
  "param_coeff_fo",
  "param_coeff_mo",
  "param_hourly_rate",
] as const;

const UNSUPPORTED_MAPPING_TARGET_FIELDS = [
  "unsupported_quantity_workshop",
  "unsupported_quantity_site",
  "unsupported_labor_price_workshop",
  "unsupported_labor_price_site",
  "unsupported_labor_total_workshop",
  "unsupported_labor_total_site",
] as const;

export const MAPPING_TARGET_FIELDS = [
  ...VALUE_MAPPING_TARGET_FIELDS,
  ...CONTROL_MAPPING_TARGET_FIELDS,
  ...PARAMETER_MAPPING_TARGET_FIELDS,
  ...UNSUPPORTED_MAPPING_TARGET_FIELDS,
] as const;

export type MappingTargetField = (typeof MAPPING_TARGET_FIELDS)[number];

/** The imposed sale unit price target (« PU de vente imposé HT »), read by the import's normalisation. */
export const IMPOSED_PU_MAPPING_TARGET = "imposed_pu_ht" satisfies MappingTargetField;
export type MappingTargetGroup = "value" | "control" | "param" | "unsupported";
export const REQUIRED_MAPPING_TARGET_FIELDS: MappingTargetField[] = [
  "designation",
];

export function getMappingTargetGroup(target: string): MappingTargetGroup | null {
  if ((VALUE_MAPPING_TARGET_FIELDS as readonly string[]).includes(target)) return "value";
  if ((CONTROL_MAPPING_TARGET_FIELDS as readonly string[]).includes(target)) return "control";
  if ((PARAMETER_MAPPING_TARGET_FIELDS as readonly string[]).includes(target)) return "param";
  if ((UNSUPPORTED_MAPPING_TARGET_FIELDS as readonly string[]).includes(target)) return "unsupported";
  return null;
}

export type MappingTargetFieldOption = {
  value: MappingTargetField;
  label: string;
  group: MappingTargetGroup;
  required?: boolean;
};

const MAPPING_TARGET_LABELS: Record<MappingTargetField, string> = {
  dpgf_number: "N° de poste DPGF",
  hex_code: "Référence article",
  designation: "Désignation",
  quantity: "Quantité",
  unit: "Unité",
  unit_price_ht: "Prix fourniture",
  imposed_pu_ht: "PU de vente imposé HT",
  total_ht: "Montant HT",
  category: "Catégorie",
  supply_type: "Famille FO",
  supplier_ref: "Référence fournisseur",
  labor_hours: "Heures MO (totales de la ligne)",
  labor_hours_per_unit: "Heures MO par unité (h/u × Q)",
  h_mo_majoration: "Majoration MO (unité à choisir)",
  h_mo_majoration_percent: "Majoration MO (%), 100 = neutre",
  h_mo_majoration_coefficient: "Majoration MO (coefficient), 1 = neutre",
  h_mo_majoration_additive: "Majoration MO additive OPTIMA, 0 = neutre",
  notes: "Notes",
  control_unit_price: "Prix unitaire de vente",
  control_total_price: "Prix total de vente",
  control_supply_unit_price: "Prix unitaire fourniture vendu",
  control_supply_total: "Total fourniture",
  control_marked_up_hours_per_unit: "Temps unitaire majoré",
  control_total_hours: "Temps total",
  param_coeff_fo: "Coefficient FO du classeur",
  param_coeff_mo: "Coefficient MO du classeur",
  param_hourly_rate: "Taux horaire du classeur",
  unsupported_quantity_workshop: "Quantité atelier",
  unsupported_quantity_site: "Quantité chantier",
  unsupported_labor_price_workshop: "PU MO atelier",
  unsupported_labor_price_site: "PU MO chantier",
  unsupported_labor_total_workshop: "Total MO atelier",
  unsupported_labor_total_site: "Total MO chantier",
};

export const MAPPING_TARGET_FIELD_OPTIONS: MappingTargetFieldOption[] = MAPPING_TARGET_FIELDS.map(
  (value) => ({
    value,
    label: MAPPING_TARGET_LABELS[value],
    group: getMappingTargetGroup(value) ?? "value",
    ...(REQUIRED_MAPPING_TARGET_FIELDS.includes(value) ? { required: true } : {}),
  })
);

export type SourceToTargetMapping = Record<string, MappingTargetField>;

export function filterMappingToSourceColumns<TTarget extends string>(
  mapping: Record<string, TTarget>,
  sourceColumns: string[]
): Record<string, TTarget> {
  if (sourceColumns.length === 0 || Object.keys(mapping).length === 0) {
    return mapping;
  }

  const sourceSet = new Set(sourceColumns);
  const filteredMapping: Record<string, TTarget> = {};
  let removedEntries = false;

  for (const [sourceColumn, targetField] of Object.entries(mapping)) {
    if (!sourceSet.has(sourceColumn)) {
      removedEntries = true;
      continue;
    }

    filteredMapping[sourceColumn] = targetField;
  }

  return removedEntries ? filteredMapping : mapping;
}
