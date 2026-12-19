import "server-only";

import { createHash } from "node:crypto";

import { getAuthenticatedTenantContext, type AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { workbookReferenceKey } from "@/lib/catalogue/costing-workbook";
import { matchWorkbookLaborRole, readWorkbookKits, type WorkbookKit, type WorkbookKitReading } from "@/lib/catalogue/costing-workbook-kits";
import type { CostingWorkbookKitsInput, CostingWorkbookKitsReport } from "@/lib/catalogue/costing-workbook-kits-contract";
import { WORKBOOK_NAMED_PRODUCTS, workbookCodesOfProduct } from "@/lib/catalogue/costing-workbook-server";
import { computeAssemblyMetrics } from "@/lib/estimates/assemblies-server";
import { hasArticleReferencePrice } from "@/lib/estimates/assembly-article-link";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";
import { conflict, mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows } from "@/lib/supabase/read-all";
import { isRecord } from "@/lib/value-guards";

/**
 * The kits of the costing workbook against the active company's ouvrage library and catalogue (preview), then created
 * as ouvrages (confirmation): one estimate_assemblies row per kit, followed by a single insert of all its lines.
 * Every read and write is scoped to the active company; the labour roles are the
 * user's own, as in the ouvrage editor.
 *
 * A line whose component is exactly one active article of the company is linked to it (product_id): the database
 * prices it at the article's current reference price, which it follows, and the preview counts the lines whose
 * workbook PR FO differs from it and the articles without one. The workbook's PR FO stays in source_metadata
 * (workbook_unit_cost_cents) with the article's reference and the workbook code. A component the catalogue does not
 * hold is kept as a free line at the workbook's PR FO, and listed. An ouvrage whose lines are refused is removed and
 * listed; a header an interrupted run left empty is resumed by the next one. The insert keeps all existing lines and sub-ouvrages intact if another write reaches the kit first.
 */

const CATALOGUE_CHANGED = "La bibliothèque d’ouvrages ou le catalogue a changé depuis l’aperçu. Actualisez l’aperçu avant de confirmer.";
// Few at a time: the shared database is small, and an import must not starve the screens of the office.
const CONCURRENCY = 4;

type Report = CostingWorkbookKitsReport;
type Product = {
  id: string;
  reference: string | null;
  designation: string;
  unit_price_cents: number;
  reference_price_validation_id: string | null;
};
type Plan = Awaited<ReturnType<typeof planKits>>;
const ASSEMBLY_CONTENT_COLUMNS = "id, name, reference_code, source_metadata, items:estimate_assembly_items!estimate_assembly_items_assembly_id_fkey(id), members:estimate_assembly_members!estimate_assembly_members_parent_assembly_id_fkey(id)";

function readLibraryKitHeaders({ supabase, tenantId }: AuthenticatedTenantContext) {
  return supabase.from("estimate_assemblies").select(ASSEMBLY_CONTENT_COLUMNS, { count: "exact" })
    .eq("tenant_id", tenantId).limit(1, { referencedTable: "items" }).limit(1, { referencedTable: "members" });
}

function isIncompleteImport(assembly: { source_metadata: unknown; items: readonly unknown[]; members: readonly unknown[] }) {
  return isRecord(assembly.source_metadata) && assembly.source_metadata.kind === "costing_workbook_kit" &&
    assembly.items.length === 0 && assembly.members.length === 0;
}

/** The ouvrage holds no line and no sub-ouvrage, as read now; a failed read counts as not empty, and keeps it. */
async function stillEmpty({ supabase, tenantId }: AuthenticatedTenantContext, assemblyId: string) {
  const [items, members] = await Promise.all([
    supabase.from("estimate_assembly_items").select("id").eq("tenant_id", tenantId).eq("assembly_id", assemblyId).limit(1),
    supabase.from("estimate_assembly_members").select("id").eq("tenant_id", tenantId).eq("parent_assembly_id", assemblyId).limit(1),
  ]);
  return !items.error && !members.error && (items.data ?? []).length === 0 && (members.data ?? []).length === 0;
}

const kitCodeKey = (code: string | null) => code?.trim().toLocaleLowerCase("fr-FR") ?? "";

const nameWithCode = (name: string, code: string) => `${name.slice(0, Math.max(160 - code.length - 3, 1)).trimEnd()} · ${code}`.slice(0, 160);

async function planKits(context: AuthenticatedTenantContext, reading: WorkbookKitReading, input: CostingWorkbookKitsInput) {
  const { supabase, tenantId, userId } = context;
  const [assemblies, products, supplyTypes, laborRoles] = await Promise.all([
    readAllRows(() => readLibraryKitHeaders(context)),
    readAllRows(() => supabase.from("products")
      .select("id, reference, workbook_source_reference, designation, is_active, unit_price_cents, reference_price_validation_id", { count: "exact" })
      .eq("tenant_id", tenantId).or(WORKBOOK_NAMED_PRODUCTS), { concurrency: 4 }),
    readAllRows(() => supabase.from("supply_types").select("id, code, name", { count: "exact" }).eq("tenant_id", tenantId)),
    readAllRows(() => supabase.from("labor_roles").select("id, name, hourly_rate_cents, position", { count: "exact" })
      .eq("tenant_id", tenantId).eq("user_id", userId).eq("is_active", true)),
  ]);
  if (assemblies.error) throw mapSupabaseError(assemblies.error, "Impossible de lire la bibliothèque d’ouvrages.");
  if (products.error) throw mapSupabaseError(products.error, "Impossible de lire les articles du catalogue.");
  if (supplyTypes.error) throw mapSupabaseError(supplyTypes.error, "Impossible de lire les familles.");
  if (laborRoles.error) throw mapSupabaseError(laborRoles.error, "Impossible de lire les rôles de main-d’œuvre.");

  const assembliesByCode = Map.groupBy(assemblies.data ?? [], (assembly) => kitCodeKey(assembly.reference_code));
  const takenNames = new Set((assemblies.data ?? []).map((assembly) => assembly.name));
  const productsByCode = new Map<string, Product[]>();
  for (const product of (products.data ?? []).filter((entry) => entry.is_active)) {
    for (const code of workbookCodesOfProduct(product, "costing")) productsByCode.set(code, [...(productsByCode.get(code) ?? []), product]);
  }
  const supplyTypeByCode = new Map<string, string>();
  const supplyTypeCodes = new Map<string, number>();
  for (const type of supplyTypes.data ?? []) {
    const key = type.code.trim().toLocaleLowerCase("fr-FR");
    supplyTypeCodes.set(key, (supplyTypeCodes.get(key) ?? 0) + 1);
    supplyTypeByCode.set(key, type.id);
  }
  const roles = [...(laborRoles.data ?? [])].sort((left, right) => left.position - right.position);
  const roleById = new Map(roles.map((role) => [role.id, role]));
  const laborRatesById = new Map(roles.map((role) => [role.id, role.hourly_rate_cents]));
  const chosen = new Map((input.labor_roles ?? []).map(({ labor_type, labor_role_id }) => [labor_type.trim().toLocaleLowerCase("fr-FR"), labor_role_id]));

  const notImported: Report["not_imported"] = reading.issues.map(({ sheet, row, kit_code, reason, value }) => ({ sheet, row, kit_code, reason, value }));
  const toCreate: Array<{ kit: WorkbookKit; name: string; renamed: boolean; resumeId: string | null }> = [];
  let alreadyInLibrary = 0;
  for (const kit of reading.kits) {
    const existing = assembliesByCode.get(kitCodeKey(kit.code));
    if (existing) {
      const [assembly] = existing;
      if (existing.length === 1 && isIncompleteImport(assembly)) {
        toCreate.push({ kit, name: assembly.name, renamed: assembly.name !== kit.name, resumeId: assembly.id });
      } else {
        alreadyInLibrary += 1;
      }
      continue;
    }
    let name = kit.name;
    let renamed = false;
    if (takenNames.has(name)) {
      name = nameWithCode(kit.name, kit.code);
      renamed = true;
    }
    if (takenNames.has(name)) {
      notImported.push({ sheet: "Kits", row: kit.row, kit_code: kit.code, reason: "name_taken", value: kit.name });
      continue;
    }
    takenNames.add(name);
    toCreate.push({ kit, name, renamed, resumeId: null });
  }

  const laborTypes = new Map<string, Report["labor_types"][number]>();
  const unresolved = new Map<string, Report["unresolved_components"][number]>();
  const unmatchedSupply = new Map<string, number>();
  const hoursInexact: Report["hours_inexact"] = [];
  let roundedPrices = 0;
  let withoutPrice = 0;
  let linkedLines = 0;
  let linkedPriceDiffers = 0;
  let linkedWithoutReferencePriceLines = 0;
  const linkedWithoutReferencePrice = new Set<string>();
  const planned = toCreate.map(({ kit, name, renamed, resumeId }) => {
    let unresolvedLines = 0;
    const items = kit.lines.map((line, index) => {
      const candidates = line.component_code ? productsByCode.get(workbookReferenceKey(line.component_code, "costing")) ?? [] : [];
      const product = candidates.length === 1 ? candidates[0] : null;
      if (!product) {
        unresolvedLines += 1;
        const code = line.component_code ?? "(sans code)";
        const entry = unresolved.get(code) ?? { code, lines: 0, ambiguous: candidates.length > 1 };
        entry.lines += 1;
        unresolved.set(code, entry);
      }
      let laborRoleId: string | null = null;
      if (line.labor_type) {
        const key = line.labor_type.toLocaleLowerCase("fr-FR");
        let entry = laborTypes.get(key);
        if (!entry) {
          const choice = chosen.get(key);
          const auto = matchWorkbookLaborRole(line.labor_type, roles);
          entry = choice !== undefined && (choice === null || roleById.has(choice))
            ? { code: line.labor_type, lines: 0, labor_role_id: choice, matched_by: choice ? "choice" : "none" }
            : { code: line.labor_type, lines: 0, labor_role_id: auto?.id ?? null, matched_by: auto ? "name" : "none" };
          laborTypes.set(key, entry);
        }
        entry.lines += 1;
        laborRoleId = entry.labor_role_id;
      }
      let supplyTypeId: string | null = null;
      if (line.supply_type_code) {
        const key = line.supply_type_code.toLocaleLowerCase("fr-FR");
        if (supplyTypeCodes.get(key) === 1) supplyTypeId = supplyTypeByCode.get(key) ?? null;
        else unmatchedSupply.set(line.supply_type_code, (unmatchedSupply.get(line.supply_type_code) ?? 0) + 1);
      }
      if (line.hours_inexact) {
        hoursInexact.push({ kit_code: kit.code, row: line.row, title: line.title, quantity: line.quantity, hours_per_unit: line.hours_per_unit, h_mo: line.h_mo });
      }
      if (line.rounded_from !== null) roundedPrices += 1;
      if (product) {
        linkedLines += 1;
        if (!hasArticleReferencePrice(product)) {
          linkedWithoutReferencePriceLines += 1;
          linkedWithoutReferencePrice.add(product.id);
        } else if (product.unit_price_cents !== line.unit_cost_cents) {
          linkedPriceDiffers += 1;
        }
      } else if (line.unit_cost_cents === 0) {
        withoutPrice += 1;
      }
      return {
        title: line.title,
        unit: line.unit,
        k_fo: line.k_fo,
        k_mo: line.k_mo,
        labor_role_id: laborRoleId,
        supply_type_id: supplyTypeId,
        default_quantity: line.quantity,
        h_mo: line.h_mo,
        position: index + 1,
        cost_type: "material" as const,
        // What the database stores for a linked line (its article's reference price): the preview's ds_cents and
        // its token match the ouvrage the confirmation writes.
        unit_cost_ht_cents: product ? product.unit_price_cents : line.unit_cost_cents,
        product_id: product?.id ?? null,
        loss_coeff_bp: 0,
        yield_value: null,
        yield_unit: null,
        source_metadata: {
          kind: "costing_workbook_kit_line",
          component_code: line.component_code,
          product_id: product?.id ?? null,
          product_reference: product?.reference ?? null,
          workbook_row: line.row,
          supply_type_code: line.supply_type_code,
          labor_type: line.labor_type,
          hours_per_unit: line.hours_per_unit,
          ...(line.k_fo_manual ? { k_fo_manual: true } : {}),
          workbook_unit_cost_cents: line.unit_cost_cents,
          ...(line.rounded_from !== null ? { workbook_unit_cost: line.rounded_from } : {}),
          ...(line.comment ? { comment: line.comment } : {}),
        },
      };
    });
    const metrics = computeAssemblyMetrics(items, laborRatesById);
    return {
      kit, name, renamed, unresolvedLines, items, resumeId,
      assembly: {
        name,
        description: kit.description,
        reference_code: kit.code,
        unit: kit.unit,
        ds_cents: metrics.directCostCents,
        avg_time_hours: metrics.laborHours,
        source_metadata: {
          kind: "costing_workbook_kit",
          kit_code: kit.code,
          workbook_row: kit.row,
          source_name: input.source_name?.trim() || null,
          workbook_status: kit.status,
          workbook_state: kit.state,
        },
      },
    };
  });

  notImported.sort((left, right) => (left.sheet === "Kits" ? 0 : 1) - (right.sheet === "Kits" ? 0 : 1) || left.row - right.row);
  return {
    planned, notImported, alreadyInLibrary, hoursInexact, roundedPrices, withoutPrice,
    linkedLines, linkedPriceDiffers,
    linkedWithoutReferencePrice: { articles: linkedWithoutReferencePrice.size, lines: linkedWithoutReferencePriceLines },
    unresolved: [...unresolved.values()].sort((left, right) => right.lines - left.lines),
    laborTypes: [...laborTypes.values()].sort((left, right) => right.lines - left.lines),
    supplyUnmatched: [...unmatchedSupply].map(([code, lines]) => ({ code, lines })).sort((left, right) => right.lines - left.lines),
    roles: roles.map(({ id, name }) => ({ id, name })),
  };
}

async function createKits(context: AuthenticatedTenantContext, plan: Plan) {
  const { supabase, tenantId, userId } = context;
  const failed: Report["not_imported"] = [];
  let created = 0;
  let next = 0;
  async function worker() {
    while (next < plan.planned.length) {
      const { kit, assembly, items, resumeId } = plan.planned[next];
      next += 1;
      let assemblyId: string;
      if (resumeId) {
        const { data, error } = await readLibraryKitHeaders(context).eq("id", resumeId).maybeSingle();
        if (error || !data || kitCodeKey(data.reference_code) !== kitCodeKey(kit.code) || !isIncompleteImport(data)) {
          failed.push({ sheet: "Kits", row: kit.row, kit_code: kit.code, reason: "write_failed", value: error?.message ?? CATALOGUE_CHANGED });
          continue;
        }
        assemblyId = resumeId;
      } else {
        // A draft, like an ouvrage created in the library: it is validated before it can enter an estimate.
        const { data, error } = await supabase.from("estimate_assemblies").insert({
          tenant_id: tenantId, created_by: userId, pricing_source: "manual", indicative_target_price_cents: 0,
          review_state: "draft",
          ...assembly,
        }).select("id").single();
        if (error || !data) {
          failed.push({ sheet: "Kits", row: kit.row, kit_code: kit.code, reason: error?.code === "23505" ? "name_taken" : "write_failed", value: error?.message ?? null });
          continue;
        }
        assemblyId = data.id;
      }
      const { error: contentsError } = await supabase.from("estimate_assembly_items")
        .insert(items.map((item) => ({ ...item, tenant_id: tenantId, assembly_id: assemblyId })));
      if (contentsError) {
        // The lines' insert is one statement: none was written. An ouvrage created by this run is removed, never left
        // empty in the library; a header an earlier run left empty stays, to be resumed. Read again first: another
        // import running at the same time may have resumed this header and written its lines, and keeps them.
        if (!resumeId && await stillEmpty(context, assemblyId)) {
          await supabase.from("estimate_assemblies").delete().eq("tenant_id", tenantId).eq("id", assemblyId);
        }
        failed.push({ sheet: "Kits", row: kit.row, kit_code: kit.code, reason: "write_failed", value: contentsError.message });
        continue;
      }
      created += 1;
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, plan.planned.length) }, worker));
  return { created, failed };
}

export async function importCostingWorkbookKits(input: CostingWorkbookKitsInput): Promise<Report> {
  const context = await getAuthenticatedTenantContext();
  assertCanWriteEstimateWorkflows(context.tenantRole);

  const reading = readWorkbookKits({ kits: input.kits, kitLines: input.kit_lines });
  const plan = await planKits(context, reading, input);
  const previewToken = createHash("sha256")
    .update(JSON.stringify([context.tenantId, context.userId, plan.planned.map(({ assembly, items, resumeId }) => [assembly, items, resumeId])])).digest("hex");

  let created = 0;
  const notImported = [...plan.notImported];
  if (input.confirm) {
    if (input.preview_token !== previewToken) throw conflict(CATALOGUE_CHANGED);
    const outcome = await createKits(context, plan);
    created = outcome.created;
    notImported.push(...outcome.failed);
  }
  const failedCodes = new Set(notImported.filter(({ reason }) => reason === "write_failed" || reason === "name_taken").map(({ kit_code }) => kit_code));

  return {
    confirmed: input.confirm,
    preview_token: input.confirm ? null : previewToken,
    to_create: plan.planned.length,
    created,
    already_in_library: plan.alreadyInLibrary,
    lines: plan.planned.reduce((sum, { items }) => sum + items.length, 0),
    missing_headers: reading.missing_headers,
    proposed: plan.planned.filter(({ kit }) => !input.confirm || !failedCodes.has(kit.code)).map(({ kit, name, renamed, items, unresolvedLines }) => ({
      row: kit.row, code: kit.code, name, renamed, lines: items.length, unresolved_lines: unresolvedLines,
    })),
    not_imported: notImported,
    unresolved_components: plan.unresolved,
    labor_types: plan.laborTypes,
    labor_roles: plan.roles,
    supply_types_unmatched: plan.supplyUnmatched,
    hours_inexact: plan.hoursInexact,
    rounded_prices: plan.roundedPrices,
    lines_without_price: plan.withoutPrice,
    linked_lines: plan.linkedLines,
    linked_price_differs: plan.linkedPriceDiffers,
    linked_without_reference_price: plan.linkedWithoutReferencePrice,
  };
}
