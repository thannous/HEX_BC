import { readRolePolicy } from "@/lib/auth/role-policy-server";
import { type TenderInsert } from "@/lib/affaires/tender-details";
import { readFoPriceOrigin } from "@/lib/estimates/fo-price-origin";
import { createFoPriceResolver } from "@/lib/estimates/fo-price-origin-server";
import { readAllRows } from "@/lib/supabase/read-all";
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { EstimateItemRecord } from "@/lib/estimate-calculations";
import type { RpcImportItemPayload } from "@/lib/affaires/import-flow-server";
import type { ImportStructureDecision } from "@/lib/imports/structure";
import type { DpgfStructuralExclusion } from "@/lib/takeoff/poste-list-dpgf";
import {
  calcPolicyContextChanged,
  isCalcPolicyContextChangedError,
  readTenantCalcPolicy,
  resolveNewEstimateEngine,
  type TenantCalcPolicy,
} from "@/lib/estimates/calc-policy-server";
import { DEFAULT_TAX_RATE_BP } from "@/lib/estimates/constants";
import { defaultEstimateDate } from "@/lib/estimates/creation-date";
import { PARIS_DATE_TIME_FORMAT } from "@/lib/format/fr";
import { EstimateEngineUnavailableError } from "@/lib/estimates/engine/capabilities";
import { badRequest, forbidden, internalError, mapSupabaseError } from "@/lib/http/api-response";
import {
  assertTemplateLaborRolesOwnedForV3,
  templateHoursWithoutQuantityMessage,
} from "@/lib/estimates/estimate-template-helpers";
import { projectUnifiedKfo, loadSupplyTypeFoProvisions } from "@/lib/estimates/fo-provision";
import {
  buildHierarchyIndex,
  DEFAULT_MAX_SECTION_DEPTH,
  MAX_SECTION_DEPTH,
  resolveSectionLevel,
} from "@/lib/estimates/hierarchy";
import {
  listTemplateLinesConvertedForV3,
  templateLineHoursPerUnitForV3,
  type TemplateV3ConvertedLine,
} from "@/lib/estimates/template-v3-hours";
import { resolveTemplateV3VersionSettings, type TemplateV3DroppedSetting } from "@/lib/estimates/template-v3-settings";
import { assertEstimateV3VersionShape, toEstimateV3VersionTotals } from "@/lib/estimates/v3-persistence";
import { calculateEstimateV3SnapshotForItems } from "@/lib/estimates/version-totals";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";
import type { Database, Json } from "@/types/database";
import { toNonEmptyString } from "@/lib/value-guards";

type Supabase = SupabaseClient<Database>;
type EstimateProjectRow = Database["public"]["Tables"]["estimate_projects"]["Row"];
type EstimateVersionRow = Database["public"]["Tables"]["estimate_versions"]["Row"];
type EstimateItemInsert = Database["public"]["Tables"]["estimate_items"]["Insert"];
type CanonicalEstimateCreationItem = Omit<EstimateItemInsert, "version_id">;
type EstimateTemplateRow = Database["public"]["Tables"]["estimate_templates"]["Row"];
type EstimateTemplateItemRow =
  Database["public"]["Tables"]["estimate_template_items"]["Row"];

type ExistingProjectTarget = {
  kind: "existing";
  id: string;
};

type NewProjectTarget = {
  kind: "new";
  tender?: TenderInsert;
  id?: string;
  name: string;
  reference?: string | null;
  clientName?: string | null;
  notes?: string | null;
};

type CanonicalVersionOverrides = Partial<
  Pick<
    EstimateVersionRow,
    | "title"
    | "date_devis"
    | "validite_jours"
    | "margin_multiplier"
    | "margin_mode"
    | "currency"
    | "margin_bp"
    | "discount_bp"
    | "discount_amount_cents"
    | "discount_mode"
    | "discount_steps"
    | "global_coefficient"
    | "tax_rate_bp"
    | "rounding_mode"
    | "rounding_step_cents"
    | "max_section_depth"
    | "contractor_role"
    | "sale_coefficient_fo"
    | "sale_coefficient_mo"
  >
>;

export type CanonicalTemplateItem = Pick<
  EstimateItemInsert,
  | "id"
  | "parent_id"
  | "item_type"
  | "position"
  | "title"
  | "description"
  | "quantity"
  | "unit_price_ht_cents"
  | "tax_rate_bp"
  | "k_fo"
  | "h_mo"
  | "k_mo"
  | "h_mo_atelier"
  | "labor_role_atelier_id"
  | "h_mo_chantier"
  | "labor_role_chantier_id"
  | "pu_ht_cents"
  | "labor_role_id"
  | "category_id"
  | "supply_type_id"
  | "line_total_ht_cents"
  | "line_tax_cents"
  | "line_total_ttc_cents"
> & {
  h_mo_majoration: number | null;
  k_mo_atelier: number | null;
  k_mo_chantier: number | null;
  k_fo_manual?: boolean | null;
  kit_metier?: boolean;
  line_nature?: EstimateItemInsert["line_nature"];
  fo_price_origin?: unknown;
} & Partial<Pick<
  EstimateItemInsert,
  "unit_code" | "pricing_status" | "h_mo_per_unit" | "h_mo_atelier_per_unit" | "h_mo_chantier_per_unit"
>>;

/** Réglages de version et coefficients de vente d'un modèle (M6 : coefficients nuls hors modèle issu d'une v3). */
export type CanonicalTemplateSettings = Pick<
  EstimateTemplateRow,
  | "margin_multiplier"
  | "margin_mode"
  | "currency"
  | "margin_bp"
  | "discount_bp"
  | "discount_amount_cents"
  | "discount_mode"
  | "discount_steps"
  | "global_coefficient"
  | "tax_rate_bp"
  | "rounding_mode"
  | "rounding_step_cents"
  | "sale_coefficient_fo"
  | "sale_coefficient_mo"
>;

type CanonicalCreationSource =
  | {
      kind: "blank";
      importId?: string | null;
    }
  | {
      kind: "template";
      items: CanonicalTemplateItem[];
      /**
       * Réglages représentables du modèle et coefficients du modèle s’ils existent.
       * La conversion liste les réglages écartés. Les coefficients d’entreprise servent de défaut.
       */
      settings?: CanonicalTemplateSettings;
    }
  | {
      kind: "import";
      importId: string;
      mappingId: string | null;
      filename: string;
      sectionTitle?: string | null;
      items: RpcImportItemPayload[];
      /**
       * Lot 2, sous-lot 2.8 (D16) : 3 quand les lignes ont été normalisées pour le moteur 3 (heures par
       * unité, unité du référentiel, statut). Seul un tel import entre dans une v3 ; sans lui, refus nommé.
       */
      engine?: number;
    };

export type PersistCanonicalEstimateInput = {
  supabase: Supabase;
  tenantId: string;
  actorUserId: string;
  project: ExistingProjectTarget | NewProjectTarget;
  version?: CanonicalVersionOverrides;
  source: CanonicalCreationSource;
  /**
   * Moteur pour lequel le client a préparé ses projections. Une attente absente ou
   * incompatible lève `CONTEXT_CHANGED`.
   */
  expectedCalcEngineVersion?: number | null;
  /**
   * Lot 4 (migration A) : une création depuis un import enregistre, dans la même transaction, les décisions de structure
   * de sa confirmation, les lignes écartées (avec leur raison), la correspondance visée, les lignes mappées vérifiées et
   * l'empreinte des lignes que le membre a vues (`persist_dpgf_import_estimate_atomic` refuse sous son verrou des lignes
   * qui ne sont plus celles-là). Sans elle, la création est celle d'avant, inchangée.
   */
  importConfirmation?: { mappingId: string; decisions: readonly ImportStructureDecision[];
    exclusions: readonly DpgfStructuralExclusion[]; mappedRowIds: readonly string[]; rowsDigest: string };
};

/** Sous-lot 2.10a (P-12, D-h) : rapport d'un modèle entré dans une v3, même forme que son insertion (M6). */
export type CanonicalTemplateV3Conversion = {
  converted_lines: TemplateV3ConvertedLine[];
  dropped_settings: TemplateV3DroppedSetting[];
};

export type PersistCanonicalEstimateResult = {
  project: EstimateProjectRow;
  version: EstimateVersionRow;
  insertedLineCount: number;
  insertedSectionCount: number;
  rootSectionId: string | null;
  /** Création depuis un modèle en moteur 3 seulement. */
  templateConversion?: CanonicalTemplateV3Conversion;
};

export type InstantiateCanonicalEstimateFromTemplateInput = {
  supabase: Supabase;
  tenantId: string;
  actorUserId: string;
  templateId: string;
  project: ExistingProjectTarget | NewProjectTarget;
  versionTitle?: string | null;
  dateDevis?: string | null;
  validiteJours?: number | null;
  /** Sous-lot 2.10a (D3) : moteur attendu par le client ; absent = 2. */
  expectedCalcEngineVersion?: number | null;
};



type LatestVersionDefaults = Pick<
  EstimateVersionRow,
  | "date_devis"
  | "validite_jours"
  | "margin_multiplier"
  | "margin_mode"
  | "currency"
  | "margin_bp"
  | "discount_bp"
  | "discount_amount_cents"
  | "discount_mode"
  | "discount_steps"
  | "global_coefficient"
  | "tax_rate_bp"
  | "rounding_mode"
  | "rounding_step_cents"
  | "max_section_depth"
  | "contractor_role"
>;

const DEFAULT_VERSION_SETTINGS: LatestVersionDefaults = {
  date_devis: "",
  validite_jours: 30,
  margin_multiplier: 1,
  margin_mode: "fixed",
  currency: "EUR",
  margin_bp: 0,
  discount_bp: 0,
  discount_amount_cents: null,
  discount_mode: "simple",
  discount_steps: [],
  global_coefficient: 1,
  tax_rate_bp: DEFAULT_TAX_RATE_BP,
  rounding_mode: "none",
  rounding_step_cents: 1,
  max_section_depth: DEFAULT_MAX_SECTION_DEPTH,
  contractor_role: "principal",
};

function toJsonObject(value: Json | undefined): Record<string, Json | undefined> {
  if (!value || Array.isArray(value) || typeof value !== "object") return {};
  return value as Record<string, Json | undefined>;
}

function createBaseItem(input: {
  id: string;
  parentId: string | null;
  itemType: "section" | "line";
  position: number;
  title: string;
}): CanonicalEstimateCreationItem {
  return {
    id: input.id,
    parent_id: input.parentId,
    item_type: input.itemType,
    position: input.position,
    title: input.title,
    description: null,
    quantity: null,
    unit_price_ht_cents: null,
    tax_rate_bp: null,
    k_fo: null,
    h_mo: null,
    h_mo_majoration: 1,
    k_mo: null,
    h_mo_atelier: null,
    k_mo_atelier: 1,
    labor_role_atelier_id: null,
    h_mo_chantier: null,
    k_mo_chantier: 1,
    labor_role_chantier_id: null,
    pu_ht_cents: null,
    labor_role_id: null,
    category_id: null,
    supply_type_id: null,
    selected_supplier_price_id: null,
    source_provider: null,
    source_job_id: null,
    source_file_name: null,
    source_page: null,
    source_metadata: {},
    line_total_ht_cents: null,
    line_tax_cents: null,
    line_total_ttc_cents: null,
  };
}

function cloneTemplateItems(items: CanonicalTemplateItem[]): CanonicalEstimateCreationItem[] {
  const sourceById = new Map<string, CanonicalTemplateItem>();
  for (const item of items) {
    if (!item.id || sourceById.has(item.id)) {
      throw new Error("ESTIMATE_TEMPLATE_ITEM_ID_INVALID");
    }
    sourceById.set(item.id, item);
  }
  const idBySourceId = new Map(items.map((item) => [item.id!, randomUUID()]));

  const clonedBySourceId = new Map(
    items.map((item) => {
      const id = idBySourceId.get(item.id!);
      if (!id) throw new Error("ESTIMATE_TEMPLATE_ITEM_ID_INVALID");

      const parentId = item.parent_id
        ? idBySourceId.get(item.parent_id) ?? null
        : null;
      if (item.parent_id && !parentId) {
        throw new Error("ESTIMATE_TEMPLATE_HIERARCHY_INVALID");
      }

      return [
        item.id!,
        {
          ...createBaseItem({
            id,
            parentId,
            itemType: item.item_type,
            position: item.position ?? 0,
            title: item.title,
          }),
          source_metadata: item.kit_metier ? { kit_metier: true } : {},
          description: item.description ?? null,
          quantity: item.quantity ?? null,
          unit_price_ht_cents: item.unit_price_ht_cents ?? null,
          tax_rate_bp: item.tax_rate_bp ?? null,
          k_fo: item.k_fo ?? null,
          h_mo: item.h_mo ?? null,
          h_mo_majoration: item.h_mo_majoration ?? 1,
          k_mo: item.k_mo ?? null,
          h_mo_atelier: item.h_mo_atelier ?? null,
          k_mo_atelier: item.k_mo_atelier ?? 1,
          labor_role_atelier_id: item.labor_role_atelier_id ?? null,
          h_mo_chantier: item.h_mo_chantier ?? null,
          k_mo_chantier: item.k_mo_chantier ?? 1,
          labor_role_chantier_id: item.labor_role_chantier_id ?? null,
          pu_ht_cents: item.pu_ht_cents ?? null,
          labor_role_id: item.labor_role_id ?? null,
          category_id: item.category_id ?? null,
          supply_type_id: item.supply_type_id ?? null,
          line_total_ht_cents: item.line_total_ht_cents ?? null,
          line_tax_cents: item.line_tax_cents ?? null,
          line_total_ttc_cents: item.line_total_ttc_cents ?? null,
        },
      ] as const;
    })
  );

  const ordered: CanonicalEstimateCreationItem[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (sourceId: string) => {
    if (visited.has(sourceId)) return;
    if (visiting.has(sourceId)) {
      throw new Error("ESTIMATE_TEMPLATE_HIERARCHY_INVALID");
    }
    const source = sourceById.get(sourceId);
    const cloned = clonedBySourceId.get(sourceId);
    if (!source || !cloned) {
      throw new Error("ESTIMATE_TEMPLATE_ITEM_ID_INVALID");
    }
    visiting.add(sourceId);
    if (source.parent_id) {
      if (!sourceById.has(source.parent_id)) {
        throw new Error("ESTIMATE_TEMPLATE_HIERARCHY_INVALID");
      }
      visit(source.parent_id);
    }
    visiting.delete(sourceId);
    visited.add(sourceId);
    ordered.push(cloned.item_type === "line" ? toV3TemplateLine(cloned, source) : cloned);
  };

  for (const item of items) visit(item.id!);
  return ordered;
}

/**
 * Sous-lot 2.10a (A1, P-12) : une ligne de modèle entrant dans une v3 à sa création, miroir de son insertion dans
 * une v3 (M6 `insert_estimate_template_into_version` puis `estimate_v3_complete_entry_for_writer`) : mêmes
 * défauts (Q 1, PR 0, K 1), heures par unité du modèle issu d'une v3 ou h / Q, unité du modèle, sinon celle
 * du référentiel lue sur `description` pour une ligne chiffrée. Montants : moteur 3, plus loin. Le déclencheur v3
 * dérive les heures de la ligne et la TVA absente (celle de la version).
 */
function toV3TemplateLine(
  cloned: CanonicalEstimateCreationItem,
  source: CanonicalTemplateItem
): CanonicalEstimateCreationItem {
  const hours = templateLineHoursPerUnitForV3({
    item_type: source.item_type,
    title: source.title,
    quantity: source.quantity ?? null,
    h_mo: source.h_mo ?? null,
    h_mo_atelier: source.h_mo_atelier ?? null,
    h_mo_chantier: source.h_mo_chantier ?? null,
    h_mo_per_unit: source.h_mo_per_unit,
    h_mo_atelier_per_unit: source.h_mo_atelier_per_unit,
    h_mo_chantier_per_unit: source.h_mo_chantier_per_unit,
  });
  if (!hours) {
    throw badRequest(templateHoursWithoutQuantityMessage(source.title), { title: source.title },
      "ESTIMATE_V3_TEMPLATE_HOURS_WITHOUT_QUANTITY");
  }
  const pricingStatus = source.pricing_status ?? "priced";
  const unit = !source.unit_code && pricingStatus === "priced" ? normalizeMeasurementUnit(source.description) : null;
  return {
    ...cloned,
    quantity: source.quantity ?? 1,
    unit_price_ht_cents: source.unit_price_ht_cents ?? 0,
    k_fo: source.k_fo ?? 1,
    line_nature: source.line_nature ?? null,
    fo_price_origin: readFoPriceOrigin(source.fo_price_origin),
    ...(source.k_fo_manual !== null && source.k_fo_manual !== undefined ? { k_fo_manual: source.k_fo_manual } : {}),
    h_mo: source.h_mo ?? 0,
    k_mo: source.k_mo ?? 1,
    unit_code: source.unit_code ?? unit?.unitCode ?? null,
    pricing_status: unit?.pricingStatus ?? pricingStatus,
    ...hours,
  };
}

function createImportItems(source: Extract<CanonicalCreationSource, { kind: "import" }>, createdAt: Date) {
  const rootSectionId = randomUUID();
  const items: CanonicalEstimateCreationItem[] = [
    {
      ...createBaseItem({
        id: rootSectionId,
        parentId: null,
        itemType: "section",
        position: 1,
        title: toNonEmptyString(source.sectionTitle) ?? `Import DPGF ${PARIS_DATE_TIME_FORMAT.format(createdAt)}`,
      }),
      source_provider: "dpgf",
      source_file_name: source.filename,
      source_metadata: {
        import_id: source.importId,
        kind: "import_root",
      },
    },
  ];
  let levelOneSectionId: string | null = null;
  let levelTwoSectionId: string | null = null;
  let insertedLineCount = 0;
  let insertedSectionCount = 1;

  source.items.forEach((sourceItem, index) => {
    const position = index + 1;
    const sourceMetadata = {
      ...toJsonObject(sourceItem.source_metadata),
      import_id: source.importId,
      mapping_id: source.mappingId,
      mapped_row_id: sourceItem.mapped_row_id,
      row_index: sourceItem.row_index,
      ...(sourceItem.item_type === "line" && sourceItem.notes
        ? { notes: sourceItem.notes }
        : {}),
    } satisfies Record<string, Json | undefined>;

    if (sourceItem.item_type === "section") {
      const id = randomUUID();
      let parentId: string;
      if (sourceItem.section_level === 1) {
        parentId = rootSectionId;
        levelOneSectionId = id;
        levelTwoSectionId = null;
      } else {
        if (!levelOneSectionId) {
          throw new Error("ESTIMATE_IMPORT_LEVEL_TWO_WITHOUT_LEVEL_ONE");
        }
        parentId = levelOneSectionId;
        levelTwoSectionId = id;
      }

      items.push({
        ...createBaseItem({
          id,
          parentId,
          itemType: "section",
          position,
          title: toNonEmptyString(sourceItem.title) ?? `Section ${position}`,
        }),
        source_provider: "dpgf",
        source_file_name: source.filename,
        source_page: sourceItem.source_page,
        source_metadata: sourceMetadata,
      });
      insertedSectionCount += 1;
      return;
    }

    const parentId = levelTwoSectionId ?? levelOneSectionId ?? rootSectionId;
    items.push({
      ...createBaseItem({
        id: randomUUID(),
        parentId,
        itemType: "line",
        position,
        title: toNonEmptyString(sourceItem.title) ?? `Ligne ${position}`,
      }),
      description: toNonEmptyString(sourceItem.description),
      quantity: sourceItem.quantity,
      unit_price_ht_cents: sourceItem.unit_price_ht_cents,
      tax_rate_bp: sourceItem.tax_rate_bp,
      k_fo: sourceItem.k_fo,
      h_mo: sourceItem.h_mo,
      h_mo_majoration: sourceItem.h_mo_majoration,
      k_mo: sourceItem.k_mo,
      // Sub-lot 2.3 (E17): imported hours keep the labour role chosen at the preview.
      labor_role_id: sourceItem.labor_role_id ?? null,
      pu_ht_cents: sourceItem.pu_ht_cents,
      source_provider: "dpgf",
      source_file_name: source.filename,
      source_page: sourceItem.source_page,
      source_metadata: sourceMetadata,
      line_total_ht_cents: sourceItem.line_total_ht_cents,
      line_tax_cents: sourceItem.line_tax_cents,
      line_total_ttc_cents: sourceItem.line_total_ttc_cents,
      // Sub-lot 2.8: the v3 columns of a line normalized for engine 3, absent otherwise.
      ...(sourceItem.pricing_status !== undefined
        ? {
            unit_code: sourceItem.unit_code ?? null,
            pricing_status: sourceItem.pricing_status,
            h_mo_per_unit: sourceItem.h_mo_per_unit ?? null,
          }
        : {}),
      // « PU de vente imposé HT » of the file: the line's PU de vente imposé (engine 3), absent otherwise.
      ...(sourceItem.pricing_status !== undefined && sourceItem.imposed_pu_ht_cents !== undefined
        ? { imposed_pu_ht_cents: sourceItem.imposed_pu_ht_cents }
        : {}),
    });
    insertedLineCount += 1;
  });

  return {
    items,
    insertedLineCount,
    insertedSectionCount,
    rootSectionId,
  };
}

async function loadExistingProjectContext(input: {
  supabase: Supabase;
  tenantId: string;
  projectId: string;
}) {
  const { data: project, error: projectError } = await input.supabase
    .from("estimate_projects")
    .select("id, user_id")
    .eq("tenant_id", input.tenantId)
    .eq("id", input.projectId)
    .eq("is_archived", false)
    .maybeSingle();
  if (projectError || !project) {
    throw new Error("ESTIMATE_CANONICAL_PROJECT_NOT_FOUND", {
      cause: projectError ?? undefined,
    });
  }

  const { data: latestVersion, error: versionError } = await input.supabase
    .from("estimate_versions")
    .select(
      "date_devis, validite_jours, margin_multiplier, margin_mode, currency, margin_bp, discount_bp, discount_amount_cents, discount_mode, discount_steps, global_coefficient, tax_rate_bp, rounding_mode, rounding_step_cents, max_section_depth, contractor_role"
    )
    .eq("tenant_id", input.tenantId)
    .eq("project_id", input.projectId)
    .order("version_number", { ascending: false })
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (versionError) {
    throw new Error("ESTIMATE_CANONICAL_DEFAULTS_UNAVAILABLE", {
      cause: versionError,
    });
  }

  return {
    projectUserId: project.user_id,
    latestVersion: (latestVersion ?? null) as LatestVersionDefaults | null,
  };
}

/**
 * Revue de suivi de F4 (PR #33, §10.6) : niveau de la section la plus profonde du contenu créé (0 sans section).
 * Racine d'import 1, ses sections de niveau 1 et 2 aux niveaux 2 et 3 ; un modèle, sa propre hiérarchie.
 */
function requiredSectionDepthOf(items: CanonicalEstimateCreationItem[]) {
  const index = buildHierarchyIndex(items.map((item) => ({
    id: item.id!,
    parent_id: item.parent_id ?? null,
    item_type: item.item_type,
  })));
  return items.reduce((deepest, item) => item.item_type === "section"
    ? Math.max(deepest, resolveSectionLevel(index, item.id!) ?? 0)
    : deepest, 0);
}

/**
 * Profondeur de la version créée : celle fournie par l'appelant, sinon celle héritée (dernière version de l'affaire,
 * 3 pour une affaire neuve) relevée au besoin du contenu, jamais abaissée. Une version qui naîtrait moins profonde que
 * ses sections serait refusée par `validate_estimate_item_hierarchy_depth`, opaque ; une profondeur fournie trop
 * faible est refusée ici, nommée, avant toute écriture.
 */
function resolveCreationSectionDepth(input: {
  supplied: number | null | undefined;
  inherited: number | null | undefined;
  required: number;
}) {
  const depth = input.supplied ??
    Math.max(input.inherited ?? DEFAULT_VERSION_SETTINGS.max_section_depth, input.required);
  if (input.required > depth || input.required > MAX_SECTION_DEPTH) {
    throw badRequest(
      "La profondeur de sections demandée ne contient pas les sections créées.",
      { max_section_depth: depth, required_section_depth: input.required },
      "ESTIMATE_SECTION_DEPTH_TOO_SHALLOW"
    );
  }
  return depth;
}

/** Réglages de la dernière version que la nouvelle version reprend. */
const V3_INHERITED_SETTINGS = [
  "date_devis",
  "validite_jours",
  "currency",
  "tax_rate_bp",
  "max_section_depth",
  "contractor_role",
] as const satisfies ReadonlyArray<keyof LatestVersionDefaults>;

/** Coefficients issus de la saisie ou des réglages de l’entreprise. */
const V3_CREATION_SETTINGS = ["sale_coefficient_fo", "sale_coefficient_mo"] as const;

/**
 * Lot 2, sous-lot 2.5 - charge de version v3 (D5 à D7, §6.2). Une v3 naît en marge fixe à 1,
 * coefficient global 1, remise simple, avec les coefficients de vente fournis ou ceux de la
 * politique. Elle reprend la date, la validité, la devise, la TVA, la profondeur des sections
 * et le rôle de la dernière version.
 */
function resolveV3VersionPayload(input: {
  createdAt: Date;
  overrides?: CanonicalVersionOverrides;
  latestVersion: LatestVersionDefaults | null;
  policy: TenantCalcPolicy;
  requiredSectionDepth: number;
}) {
  const inherited: Partial<LatestVersionDefaults> = {};
  for (const key of V3_INHERITED_SETTINGS) {
    if (input.latestVersion) Object.assign(inherited, { [key]: input.latestVersion[key] });
  }
  const base = {
    ...DEFAULT_VERSION_SETTINGS,
    date_devis: defaultEstimateDate(input.createdAt),
    ...inherited,
    ...(input.overrides ?? {}),
  };
  assertEstimateV3VersionShape(base);
  const saleCoefficientFo = input.overrides?.sale_coefficient_fo ?? input.policy.defaultSaleCoefficientFo;
  const saleCoefficientMo = input.overrides?.sale_coefficient_mo ?? input.policy.defaultSaleCoefficientMo;
  if (saleCoefficientFo === null || saleCoefficientFo === undefined ||
    saleCoefficientMo === null || saleCoefficientMo === undefined) {
    throw internalError("La politique de calcul de l'entreprise n'a pas de coefficients de vente par défaut.");
  }
  return {
    id: randomUUID(),
    title: toNonEmptyString(input.overrides?.title),
    date_devis: base.date_devis,
    validite_jours: base.validite_jours,
    margin_multiplier: base.margin_multiplier,
    margin_mode: base.margin_mode,
    currency: base.currency,
    margin_bp: base.margin_bp,
    discount_bp: base.discount_bp,
    discount_amount_cents: base.discount_amount_cents,
    discount_mode: base.discount_mode,
    discount_steps: base.discount_steps,
    global_coefficient: base.global_coefficient,
    tax_rate_bp: base.tax_rate_bp,
    rounding_mode: base.rounding_mode,
    rounding_step_cents: base.rounding_step_cents,
    max_section_depth: resolveCreationSectionDepth({
      supplied: input.overrides?.max_section_depth,
      inherited: input.latestVersion?.max_section_depth,
      required: input.requiredSectionDepth,
    }),
    contractor_role: base.contractor_role,
    // Moteur attendu par le client, revérifié par la RPC sous la politique verrouillée (D3).
    calc_engine_version: 3,
    sale_coefficient_fo: saleCoefficientFo,
    sale_coefficient_mo: saleCoefficientMo,
    gross_ht_cents: 0,
    discount_applied_cents: 0,
    commercial_rounding_cents: 0,
    total_ht_cents: 0,
    total_tax_cents: 0,
    total_ttc_cents: 0,
  };
}

function toCalculationItem(item: CanonicalEstimateCreationItem): EstimateItemRecord & Pick<CanonicalEstimateCreationItem, "k_fo_manual" | "line_nature" | "fo_price_origin"> {
  return {
    id: item.id!,
    parent_id: item.parent_id ?? null,
    item_type: item.item_type,
    position: item.position ?? 0,
    title: item.title,
    description: item.description ?? null,
    quantity: item.quantity ?? null,
    unit_price_ht_cents: item.unit_price_ht_cents ?? null,
    tax_rate_bp: item.tax_rate_bp ?? null,
    k_fo: item.k_fo ?? null,
    k_fo_manual: item.k_fo_manual,
    line_nature: item.line_nature ?? null,
    fo_price_origin: item.fo_price_origin ?? null,
    h_mo: item.h_mo ?? null,
    h_mo_majoration: item.h_mo_majoration ?? 1,
    k_mo: item.k_mo ?? null,
    h_mo_atelier: item.h_mo_atelier ?? null,
    k_mo_atelier: item.k_mo_atelier ?? 1,
    labor_role_atelier_id: item.labor_role_atelier_id ?? null,
    h_mo_chantier: item.h_mo_chantier ?? null,
    k_mo_chantier: item.k_mo_chantier ?? 1,
    labor_role_chantier_id: item.labor_role_chantier_id ?? null,
    pu_ht_cents: item.pu_ht_cents ?? null,
    labor_role_id: item.labor_role_id ?? null,
    category_id: item.category_id ?? null,
    supply_type_id: item.supply_type_id ?? null,
    line_total_ht_cents: item.line_total_ht_cents ?? null,
    line_tax_cents: item.line_tax_cents ?? null,
    line_total_ttc_cents: item.line_total_ttc_cents ?? null,
  };
}

type CanonicalSourceResult = {
  items: CanonicalEstimateCreationItem[];
  insertedLineCount: number;
  insertedSectionCount: number;
  rootSectionId: string | null;
};

function resolveCanonicalSource(source: CanonicalCreationSource, createdAt: Date): CanonicalSourceResult {
  return source.kind === "blank"
    ? {
        items: [],
        insertedLineCount: 0,
        insertedSectionCount: 0,
        rootSectionId: null,
      }
    : source.kind === "template"
    ? {
        items: cloneTemplateItems(source.items),
        insertedLineCount: source.items.filter(
          (item) => item.item_type === "line"
        ).length,
        insertedSectionCount: source.items.filter(
          (item) => item.item_type === "section"
        ).length,
        rootSectionId: null,
      }
    : createImportItems(source, createdAt);
}

/**
 * Réglages repris lors de la création depuis un modèle. Les coefficients du modèle
 * ou de l’entreprise servent au calcul des montants des lignes.
 */
function resolveCreationVersionOverrides(input: PersistCanonicalEstimateInput, policy: TenantCalcPolicy): {
  overrides: CanonicalVersionOverrides | undefined;
  droppedSettings: TemplateV3DroppedSetting[];
} {
  const template = input.source.kind === "template" ? input.source.settings : undefined;
  if (!template) return { overrides: input.version, droppedSettings: [] };
  const { settings, dropped } = resolveTemplateV3VersionSettings(template);
  return {
    overrides: {
      ...input.version,
      ...settings,
      sale_coefficient_fo: template.sale_coefficient_fo == null ? policy.defaultSaleCoefficientFo : Number(template.sale_coefficient_fo),
      sale_coefficient_mo: template.sale_coefficient_mo == null ? policy.defaultSaleCoefficientMo : Number(template.sale_coefficient_mo),
    },
    droppedSettings: dropped,
  };
}

/**
 * The canonical payload of a creation, computed as persistCanonicalEstimate persists it: the engine of the tenant
 * policy (compared with the one the caller expects), the version settings and totals of that engine, and the items.
 * Lot 2 M2: the send of a takeoff creates its first draft with this same payload, inside its own transaction
 * (public.send_takeoff_job calls persist_estimate_creation_atomic), so that a first draft created by a send is the one
 * « Créer un devis » would create.
 */
export async function prepareCanonicalEstimateCreation(input: PersistCanonicalEstimateInput) {
  const existingContext =
    input.project.kind === "existing"
      ? await loadExistingProjectContext({
          supabase: input.supabase,
          tenantId: input.tenantId,
          projectId: input.project.id,
        })
      : null;
  const projectUserId = existingContext?.projectUserId ?? input.actorUserId;
  const policy = await readTenantCalcPolicy(input.supabase, input.tenantId);
  // Le refus d’un import préparé pour un autre moteur précède la vérification de
  // l’attente client. Un tel import doit être préparé à nouveau avant la création.
  const entersV3 = input.source.kind === "blank" || input.source.kind === "template" ||
    (input.source.kind === "import" && input.source.engine === 3);
  if (!entersV3) throw new EstimateEngineUnavailableError();
  const engine = resolveNewEstimateEngine(input.expectedCalcEngineVersion);
  // Keep the import heading and default date on the same day even at midnight.
  const createdAt = new Date();
  const sourceResult = resolveCanonicalSource(input.source, createdAt);
  const { overrides, droppedSettings } = resolveCreationVersionOverrides(input, policy);
  const versionSettings = resolveV3VersionPayload({
    createdAt,
    overrides,
    latestVersion: existingContext?.latestVersion ?? null,
    policy,
    requiredSectionDepth: requiredSectionDepthOf(sourceResult.items),
  });
  // Sous-lot 2.8 : un import (2.10a : ou un modèle) entre avec ses lignes v3 ; leurs montants sont ceux du
  // moteur 3 aux coefficients fournis (la RPC les revérifie, estimate_v3_assert_draft_for_writer).
  if (sourceResult.items.length > 0 && V3_CREATION_SETTINGS.some((key) => overrides?.[key] == null)) {
    throw internalError("Un import vers le moteur 3 fournit ses coefficients de vente.");
  }
  if (input.source.kind === "template") {
    await assertTemplateLaborRolesOwnedForV3({
      supabase: input.supabase,
      tenantId: input.tenantId,
      projectUserId,
      templateItems: input.source.items,
    });
  }
  // Ligne sans TVA (modèle) : celle de la version, comme le déclencheur v3 et l'insertion M6.
  let v3Items = sourceResult.items.map((item) =>
    item.item_type === "line" && item.tax_rate_bp == null ? { ...item, tax_rate_bp: versionSettings.tax_rate_bp } : item);
  // Template rows come from read_estimate_template_items with a saved price origin and no live
  // catalogue selection. Like insert_estimate_template_into_version, keep that snapshot even if
  // the source estimate has since been deleted.
  if (input.source.kind !== "template") {
    const resolveFoPrice = createFoPriceResolver(input.supabase, input.tenantId);
    await resolveFoPrice.preload(v3Items.filter(item => item.item_type === "line"));
    v3Items = await Promise.all(v3Items.map(item => item.item_type === "line" ? resolveFoPrice(item) : item));
  }
  // TI-534 : provision FO que le déclencheur donne à chaque ligne créée, selon son type FO.
  const { provisions: foProvisions, error: foProvisionError } = await loadSupplyTypeFoProvisions(
    input.supabase, input.tenantId, v3Items.map((item) => item.supply_type_id), projectUserId);
  if (foProvisionError) throw mapSupabaseError(foProvisionError, "Impossible de lire les familles de fourniture.");
  const lineItems = v3Items
    .filter((item) => item.item_type === "line")
    .map((item) => ({
      ...projectUnifiedKfo(toCalculationItem(item), foProvisions),
      unit_code: item.unit_code ?? null,
      pricing_status: item.pricing_status ?? "priced",
      h_mo_per_unit: item.h_mo_per_unit ?? null,
      h_mo_atelier_per_unit: item.h_mo_atelier_per_unit ?? null,
      h_mo_chantier_per_unit: item.h_mo_chantier_per_unit ?? null,
      // An imported line's PU de vente imposé: the engine prices it as the creation stores it.
      imposed_pu_ht_cents: item.imposed_pu_ht_cents ?? null,
    }));
  const calculated = await calculateEstimateV3SnapshotForItems({
    supabase: input.supabase,
    tenantId: input.tenantId,
    projectUserId,
    version: versionSettings,
    lineItems,
  });
  const lineById = new Map(lineItems.length > 0 ? calculated.breakdown.lines.map((line) => [line.id, line]) : []);
  // Coefficients que le client n'a pas fournis : la RPC prend ceux de la politique qu'elle relit FOR SHARE
  // sous le verrou consultatif, jamais ceux lus ici sans verrou (revue 2.5). Une v3 à blanc vaut 0 sous
  // n'importe quels coefficients : les totaux calculés restent exacts.
  const persistedPayload: Record<string, unknown> = { ...versionSettings };
  for (const key of V3_CREATION_SETTINGS) {
    if (overrides?.[key] == null) delete persistedPayload[key];
  }
  const versionPayload = { ...persistedPayload, ...toEstimateV3VersionTotals(calculated.breakdown) };
  const persistedItems = v3Items.map((item) => {
    const line = item.item_type === "line" ? lineById.get(item.id!) : undefined;
    return line
      ? {
          ...item,
          pu_ht_cents: line.pu_ht_cents,
          line_total_ht_cents: line.line_total_ht_cents,
          line_tax_cents: line.line_tax_cents,
          line_total_ttc_cents: line.line_total_ttc_cents,
        }
      : item;
  });
  return { versionPayload, persistedItems, engine, sourceResult, droppedSettings };
}

/**
 * Unique seam for every non-duplication estimate creation path. It owns source
 * normalization, hierarchy remapping, calculation and the protected atomic
 * persistence contract; callers only provide authenticated domain context.
 */
export async function persistCanonicalEstimate(
  input: PersistCanonicalEstimateInput
): Promise<PersistCanonicalEstimateResult> {
  const { versionPayload, persistedItems, sourceResult, droppedSettings } =
    await prepareCanonicalEstimateCreation(input);

  const projectId =
    input.project.kind === "existing" ? input.project.id : input.project.id ?? randomUUID();
  const projectPayload =
    input.project.kind === "new"
      ? {
          ...input.project.tender,
          id: projectId,
          name: input.project.name.trim(),
          reference: toNonEmptyString(input.project.reference),
          client_name: toNonEmptyString(input.project.clientName),
          notes: toNonEmptyString(input.project.notes),
        }
      : null;
  // A new project can also be created from an import. Check the signed-in
  // member before the atomic creation switches to the service client.
  if (input.project.kind === "new") {
    const policy = await readRolePolicy(input.supabase, input.tenantId);
    if (policy.revision) {
      const { data: member, error } = await input.supabase.from("tenant_memberships").select("role")
        .eq("tenant_id", input.tenantId).eq("user_id", input.actorUserId).maybeSingle();
      if (error || !member || !policy.roles[member.role].create) {
        throw forbidden("Votre profil ne permet pas de créer une affaire.");
      }
    }
  }
  const persistenceClient = createServiceRoleClient();
  const creation = {
    p_tenant_id: input.tenantId,
    p_actor_user_id: input.actorUserId,
    p_project_id: input.project.kind === "existing" ? projectId : null,
    p_project_payload: projectPayload,
    p_version_payload: versionPayload as Json,
    p_items: persistedItems,
    p_import_id:
      input.source.kind === "import"
        ? input.source.importId
        : input.source.kind === "blank"
          ? input.source.importId ?? null
          : null,
  };
  const { data, error } = input.importConfirmation && input.source.kind === "import"
    ? await persistenceClient.rpc("persist_dpgf_import_estimate_atomic", {
      ...creation,
      // Nullable as in the creation itself (a new project has no identifier yet); the generated signature says string.
      p_project_id: creation.p_project_id as string,
      p_project_payload: creation.p_project_payload as Json,
      p_items: creation.p_items as unknown as Json,
      p_import_id: input.source.importId,
      p_mapping_id: input.importConfirmation.mappingId,
      p_decisions: input.importConfirmation.decisions as unknown as Json,
      p_exclusions: input.importConfirmation.exclusions as unknown as Json,
      p_mapped_row_ids: [...input.importConfirmation.mappedRowIds],
      p_rows_sha256: input.importConfirmation.rowsDigest,
    })
    : await persistenceClient.rpc("persist_estimate_creation_atomic", creation);
  if (isCalcPolicyContextChangedError(error)) throw calcPolicyContextChanged();
  if (error || !data) {
    throw new Error("ESTIMATE_CANONICAL_PERSIST_FAILED", {
      cause: error ?? undefined,
    });
  }

  const persisted = data as unknown as {
    project?: EstimateProjectRow;
    version?: EstimateVersionRow;
  };
  if (!persisted.project?.id || !persisted.version?.id) {
    throw new Error("ESTIMATE_CANONICAL_RESPONSE_INVALID");
  }

  return {
    project: persisted.project,
    version: persisted.version,
    insertedLineCount: sourceResult.insertedLineCount,
    insertedSectionCount: sourceResult.insertedSectionCount,
    rootSectionId: sourceResult.rootSectionId,
    ...(input.source.kind === "template"
      ? {
          templateConversion: {
            // Même rapport que l'insertion du modèle dans une v3 (M6) : heures MO totales changées par h / Q.
            converted_lines: listTemplateLinesConvertedForV3(input.source.items.map((item) => ({
              item_type: item.item_type,
              title: item.title,
              quantity: item.quantity ?? null,
              h_mo: item.h_mo ?? null,
              h_mo_per_unit: item.h_mo_per_unit,
              h_mo_atelier_per_unit: item.h_mo_atelier_per_unit,
              h_mo_chantier_per_unit: item.h_mo_chantier_per_unit,
            }))),
            dropped_settings: droppedSettings,
          },
        }
      : {}),
  };
}

/** Template adapter at the same seam: loading and translating template defaults
 * stay private to the canonical creation module instead of leaking to callers. */
export async function instantiateCanonicalEstimateFromTemplate(
  input: InstantiateCanonicalEstimateFromTemplateInput
) {
  const { data: templateData, error: templateError } = await input.supabase
    .from("estimate_templates")
    .select("*")
    .eq("tenant_id", input.tenantId)
    .eq("id", input.templateId)
    .maybeSingle();
  if (templateError || !templateData) {
    throw new Error("ESTIMATE_CANONICAL_TEMPLATE_NOT_FOUND", {
      cause: templateError ?? undefined,
    });
  }
  const template = templateData as EstimateTemplateRow;

  // One access check per statement, not one per item.
  // supabase/migrations/20261025094300_template_from_version_checked_once.sql.
  const { data: itemData, error: itemError } = await readAllRows(() => input.supabase
    .rpc("read_estimate_template_items", {
      p_tenant_id: input.tenantId,
      p_template_id: input.templateId,
    }, { count: "exact", get: true })
    .order("position", { ascending: true }));
  if (itemError) {
    throw new Error("ESTIMATE_CANONICAL_TEMPLATE_ITEMS_UNAVAILABLE", {
      cause: itemError,
    });
  }

  return persistCanonicalEstimate({
    supabase: input.supabase,
    tenantId: input.tenantId,
    actorUserId: input.actorUserId,
    project: input.project,
    expectedCalcEngineVersion: input.expectedCalcEngineVersion,
    version: {
      title: toNonEmptyString(input.versionTitle),
      date_devis: input.dateDevis ?? defaultEstimateDate(),
      validite_jours: input.validiteJours ?? template.validite_jours,
    },
    source: {
      kind: "template",
      items: (itemData ?? []) as EstimateTemplateItemRow[],
      // Réglages repris selon le moteur de la politique, relue par la création (2.10a, D-h).
      settings: {
        margin_multiplier: template.margin_multiplier,
        margin_mode: template.margin_mode,
        currency: template.currency,
        margin_bp: template.margin_bp,
        discount_bp: template.discount_bp,
        discount_amount_cents: template.discount_amount_cents,
        discount_mode: template.discount_mode,
        discount_steps: template.discount_steps,
        global_coefficient: template.global_coefficient,
        tax_rate_bp: template.tax_rate_bp,
        rounding_mode: template.rounding_mode,
        rounding_step_cents: template.rounding_step_cents,
        sale_coefficient_fo: template.sale_coefficient_fo ?? null,
        sale_coefficient_mo: template.sale_coefficient_mo ?? null,
      },
    },
  });
}
