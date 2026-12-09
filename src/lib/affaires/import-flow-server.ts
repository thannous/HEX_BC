import type { SupabaseClient } from "@supabase/supabase-js";

import { affaireOwnerFilter, type AffaireAccessMode } from "@/lib/affaires/access-server";
import { readActiveTenantMembership, type TenantRole } from "@/lib/auth/tenant-context";
import type { Database, Json } from "@/types/database";

import type {
  ImportLaborRoleCandidate,
  ValidImportFlowItem,
  ValidImportFlowLine,
} from "@/lib/affaires/import-flow";
import { DEFAULT_TAX_RATE_BP } from "@/lib/estimates/constants";
import type { EstimateV3PricingStatus } from "@/lib/estimates/engine-v3";

export type Supabase = SupabaseClient<Database>;
export type TenantMembershipRow = Pick<
  Database["public"]["Tables"]["tenant_memberships"]["Row"],
  "tenant_id" | "role"
>;
export type ImportRow = Pick<
  Database["public"]["Tables"]["dpgf_imports"]["Row"],
  "id" | "tenant_id" | "user_id" | "project_id" | "filename" | "row_count"
>;
export type VersionComputationContext = {
  version_id: string | null;
  margin_multiplier: number;
  tax_rate_bp: number;
};

export const DEFAULT_MARGIN_MULTIPLIER = 1;
export { DEFAULT_TAX_RATE_BP };

export type RpcImportLinesPayload = {
  item_type: "line";
  mapped_row_id: string;
  row_index: number;
  title: string;
  description: string | null;
  notes: string | null;
  source_page: number | null;
  source_metadata: Json;
  quantity: number;
  unit_price_ht_cents: number;
  tax_rate_bp: number;
  k_fo: number;
  h_mo: number;
  h_mo_majoration: number;
  k_mo: number;
  labor_role_id?: string | null;
  pu_ht_cents: number;
  line_total_ht_cents: number;
  line_tax_cents: number;
  line_total_ttc_cents: number;
  // Engine 3 only (2.8, D9, D4): absent from a v1 payload, which stays unchanged.
  unit_code?: string | null;
  pricing_status?: EstimateV3PricingStatus;
  h_mo_per_unit?: number | null;
  // Engine 3, « PU de vente imposé HT » mapped: the line's PU de vente imposé (integer cents > 0), absent otherwise.
  imposed_pu_ht_cents?: number;
};

export type RpcImportSectionPayload = {
  item_type: "section";
  mapped_row_id: string;
  row_index: number;
  title: string;
  section_level: 1 | 2;
  source_page: number | null;
  source_metadata: Json;
};

type RpcImportProvenance = {
  importId: string;
  mappingId: string | null;
};

function toRpcSourceMetadata(
  sourceMetadata: Record<string, unknown>,
  provenance?: RpcImportProvenance
): Json {
  if (!provenance) return sourceMetadata as Json;

  return {
    ...sourceMetadata,
    import_id: provenance.importId,
    mapping_id: provenance.mappingId,
  } as Json;
}

export type RpcImportItemPayload = RpcImportLinesPayload | RpcImportSectionPayload;
export async function getCurrentMembershipOrThrow(
  supabase: Supabase,
  userId: string
): Promise<TenantMembershipRow> {
  const { membership, error } = await readActiveTenantMembership(supabase, userId);

  if (error) {
    throw new Error("Impossible de charger le tenant courant.");
  }

  if (!membership) {
    throw new Error("Aucun tenant actif pour cet utilisateur.");
  }

  return {
    tenant_id: membership.tenant_id,
    role: membership.role,
  };
}

export async function getImportOrThrow(input: {
  supabase: Supabase;
  importId: string;
  tenantId: string;
  userId: string;
  isTenantAdmin: boolean;
}): Promise<ImportRow> {
  let query = input.supabase
    .from("dpgf_imports")
    .select("id, tenant_id, user_id, project_id, filename, row_count")
    .eq("id", input.importId)
    .eq("tenant_id", input.tenantId);

  if (!input.isTenantAdmin) {
    query = query.eq("user_id", input.userId);
  }

  const { data, error } = await query.maybeSingle();
  if (error) {
    throw new Error("Impossible de charger l'import.");
  }
  if (!data) {
    throw new Error("Import introuvable ou non autorise.");
  }

  return data as ImportRow;
}

/** The affaire rule in `mode`, as a filter on the affaires of the tenant; refused like a missing affaire. */
export async function assertProjectAccessOrThrow(input: {
  supabase: Supabase;
  projectId: string;
  tenantId: string;
  userId: string;
  tenantRole: TenantRole;
  mode: AffaireAccessMode;
}): Promise<void> {
  let query = input.supabase
    .from("estimate_projects")
    .select("id")
    .eq("id", input.projectId)
    .eq("tenant_id", input.tenantId)
    .eq("is_archived", false);

  const owner = affaireOwnerFilter(input, input.mode);
  if (owner) {
    query = query.eq("user_id", owner);
  }

  const { data, error } = await query.maybeSingle();
  if (error) {
    throw new Error("Impossible de vérifier le projet cible.");
  }
  if (!data) {
    throw new Error("Projet cible introuvable ou non autorise.");
  }
}

export async function ensureImportProjectLink(input: {
  supabase: Supabase;
  importId: string;
  projectId: string;
  tenantId: string;
  userId: string;
  isTenantAdmin: boolean;
}): Promise<void> {
  let query = input.supabase
    .from("dpgf_imports")
    .update({ project_id: input.projectId })
    .eq("id", input.importId)
    .eq("tenant_id", input.tenantId);

  if (!input.isTenantAdmin) {
    query = query.eq("user_id", input.userId);
  }

  const { data, error } = await query.select("id").maybeSingle();
  if (error) {
    throw new Error("Impossible de lier l'import au projet.");
  }
  if (!data) {
    throw new Error("Import introuvable ou non autorise.");
  }
}

export async function fetchVersionComputationContext(
  supabase: Supabase,
  projectId: string,
  tenantId: string
): Promise<VersionComputationContext> {
  const { data, error } = await supabase
    .from("estimate_versions")
    .select("id, margin_multiplier, tax_rate_bp")
    .eq("tenant_id", tenantId)
    .eq("project_id", projectId)
    .order("version_number", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error("Impossible de charger les paramètres de version.");
  }

  return {
    version_id: data?.id ?? null,
    margin_multiplier: data?.margin_multiplier ?? DEFAULT_MARGIN_MULTIPLIER,
    tax_rate_bp: data?.tax_rate_bp ?? DEFAULT_TAX_RATE_BP,
  };
}

/**
 * Active labour roles of the project owner: the creation RPC only accepts the owner's roles
 * (ESTIMATE_LABOR_ROLE_OWNER_MISMATCH), and imported hours are priced at the chosen role's rate.
 */
export async function fetchProjectOwnerLaborRoles(input: {
  supabase: Supabase;
  projectId: string;
  tenantId: string;
}): Promise<ImportLaborRoleCandidate[]> {
  const { data: project, error: projectError } = await input.supabase
    .from("estimate_projects")
    .select("user_id")
    .eq("id", input.projectId)
    .eq("tenant_id", input.tenantId)
    .maybeSingle();

  if (projectError) {
    throw new Error("Impossible de charger le projet cible.");
  }
  if (!project?.user_id) {
    return [];
  }

  const { data, error } = await input.supabase
    .from("labor_roles")
    .select("id, name, hourly_rate_cents")
    .eq("tenant_id", input.tenantId)
    .eq("user_id", project.user_id)
    .eq("is_active", true)
    .order("position", { ascending: true });

  if (error) {
    throw new Error("Impossible de charger les rôles de main-d'œuvre.");
  }

  return (data ?? []).map((role) => ({
    id: role.id,
    name: role.name,
    hourlyRateCents: role.hourly_rate_cents ?? 0,
  }));
}

export async function fetchMappedRowsForImport(input: {
  supabase: Supabase;
  importId: string;
  tenantId: string;
}) {
  const pageSize = 500;
  const rows: Array<{ id: string; raw_row_id: string | null; status: string; payload: Json }> = [];
  const ids = new Set<string>();
  let expectedCount: number | null = null;

  for (let offset = 0; ; offset += pageSize) {
    const { data, error, count } = await input.supabase
      .from("dpgf_rows_mapped")
      .select("id, raw_row_id, status, payload", { count: "exact" })
      .eq("tenant_id", input.tenantId)
      .eq("import_id", input.importId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (error) {
      throw new Error("Impossible de charger les lignes mappées.");
    }
    if (count === null || !Number.isSafeInteger(count) || count < 0 ||
      (expectedCount !== null && count !== expectedCount)) {
      throw new Error("Les lignes mappées ont changé. Rechargez l'import avant de continuer.");
    }
    expectedCount = count;
    const batch = data ?? [];
    for (const row of batch) {
      if (ids.has(row.id)) {
        throw new Error("Les lignes mappées ont changé. Rechargez l'import avant de continuer.");
      }
      ids.add(row.id);
      rows.push({ id: row.id, raw_row_id: row.raw_row_id, status: row.status, payload: row.payload });
    }
    if (batch.length < pageSize) {
      if (rows.length !== expectedCount) {
        throw new Error("La lecture des lignes mappées est incomplète. Rechargez l'import avant de continuer.");
      }
      return rows;
    }
  }
}

/** What the member reads when the rows of the import are no longer those of the mapping they reviewed. */
export const IMPORT_MAPPING_CHANGED_MESSAGE =
  "Le mappage a changé dans un autre onglet : rechargez-le et vérifiez-le avant de confirmer.";

/** What the member reads when a mapping-only confirmation's decisions were not recorded. */
export const IMPORT_DECISIONS_NOT_RECORDED_MESSAGE =
  "Le mappage est enregistré, mais pas les choix de structure de l’import : confirmez de nouveau pour les enregistrer.";

/**
 * What the member reads when the database's engine 3 check refuses the created amounts of an import carrying imposed
 * sale prices: the creation of the draft is cancelled (one transaction), typically before the creation learns them.
 */
export const IMPORT_IMPOSED_PU_NOT_RECORDED_MESSAGE =
  "Création annulée : les montants calculés n'ont pas pu être enregistrés tels quels. Vérifiez d'abord que la " +
  "migration de l'import à PU imposés est appliquée ; si elle l'est, l'écart vient d'une autre ligne (TVA ou total).";

export function toRpcImportLines(lines: ValidImportFlowLine[]): RpcImportLinesPayload[] {
  return lines.map((line) => ({
    item_type: "line",
    mapped_row_id: line.mappedRowId,
    row_index: line.rowIndex,
    title: line.title,
    description: line.description,
    notes: line.notes,
    source_page: line.sourcePage,
    source_metadata: line.sourceMetadata as Json,
    quantity: line.quantity,
    unit_price_ht_cents: line.unitPriceHtCents,
    tax_rate_bp: line.taxRateBp,
    k_fo: line.kFo,
    h_mo: line.hMo,
    h_mo_majoration: line.hMoMajoration,
    k_mo: line.kMo,
    labor_role_id: line.laborRoleId ?? null,
    pu_ht_cents: line.puHtCents,
    line_total_ht_cents: line.lineTotalHtCents,
    line_tax_cents: line.lineTaxCents,
    line_total_ttc_cents: line.lineTotalTtcCents,
    ...(line.pricingStatus !== undefined
      ? { unit_code: line.unitCode ?? null, pricing_status: line.pricingStatus, h_mo_per_unit: line.hoursPerUnit ?? null }
      : {}),
    ...(line.pricingStatus !== undefined && line.imposedPuHtCents !== undefined
      ? { imposed_pu_ht_cents: line.imposedPuHtCents }
      : {}),
  }));
}

export function toRpcImportItems(
  items: ValidImportFlowItem[],
  provenance?: RpcImportProvenance
): RpcImportItemPayload[] {
  return items.map((item) => {
    if (item.itemType === "line") {
      const payload = toRpcImportLines([item])[0]!;
      return {
        ...payload,
        source_metadata: toRpcSourceMetadata(item.sourceMetadata, provenance),
      };
    }

    return {
      item_type: "section",
      mapped_row_id: item.mappedRowId,
      row_index: item.rowIndex,
      title: item.title,
      section_level: item.level,
      source_page: item.sourcePage,
      source_metadata: toRpcSourceMetadata(item.sourceMetadata, provenance),
    };
  });
}
