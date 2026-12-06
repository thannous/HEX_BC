"use server";

import { createHash } from "node:crypto";
import { z } from "zod";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";
import { executeEstimateBatch, getEstimateBatchReceipt } from "@/lib/estimates/batch";
import { canonicalizeEstimateBatchOperations } from "@/lib/estimates/batch-request";
import { requireEstimateEngineVersion, usesPerUnitLabor } from "@/lib/estimates/engine/capabilities";
import { batchOperationSchema, type BatchOperationInput } from "@/lib/estimates/schemas";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";
import { badRequest, conflict, notFound, mapSupabaseError } from "@/lib/http/api-response";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import {
  getAuthenticatedTakeoffContext,
  getTakeoffJobDetailByIdOrThrow,
} from "@/lib/takeoff/job-read-server";
import { activeTraceContribution, priceableTraces, type SentPricePart } from "@/lib/takeoff/geometry-price";
import { getTakeoffVectorReading } from "@/lib/takeoff/vectors/read-server";
import { usablePageFrame } from "@/lib/takeoff/measurement-shapes";

const target = z.strictObject({
  jobId: z.uuid().toLowerCase(),
  pageId: z.uuid().toLowerCase(),
  itemId: z.uuid().toLowerCase(),
  part: z.int().nonnegative(),
});
const command = target.extend({
  versionId: z.uuid().toLowerCase(),
  priceCents: z.int().min(0).max(1000000000),
  draftLockSessionId: z.uuid().toLowerCase(),
  label: z.string().trim().min(1).max(120),
  lineId: z.uuid().toLowerCase().nullable(),
  mode: z.enum(["option", "deduction"]),
  versionToken: z.string().max(80),
  preview: z.boolean(),
  signature: z.string().max(64).nullable(),
});
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
function stableId(input: unknown) {
  const h = digest(input);
  return (
    h.slice(0, 8) +
    "-" +
    h.slice(8, 12) +
    "-5" +
    h.slice(13, 16) +
    "-a" +
    h.slice(17, 20) +
    "-" +
    h.slice(20, 32)
  );
}
async function priceContext(jobId: string) {
  const { supabase, tenantId, tenantRole, userId } = await getAuthenticatedTakeoffContext();
  assertCanWriteEstimateWorkflows(tenantRole);
  const job = await getTakeoffJobDetailByIdOrThrow({
    supabase,
    tenantId,
    jobId,
  });
  return { supabase, tenantId, userId, job };
}
async function sentPriceParts(
  { supabase, tenantId, job }: Awaited<ReturnType<typeof priceContext>>,
  versions: string[],
  contributionId: string,
) {
  const parts = await readAllRowsInChunks(versions, (chunk) =>
    supabase
      .from("takeoff_item_send_parts")
      .select(
        "id,quantity,state,kind,takeoff_item_ids,target:takeoff_item_send_targets!takeoff_item_send_parts_target_fkey!inner(estimate_item_id)",
        { count: "exact" },
      )
      .match({
        tenant_id: tenantId,
        project_id: job.project_id,
        job_id: job.id,
      })
      .in("version_id", chunk)
      .not("target.estimate_item_id", "is", null),
  );
  if (parts.error) throw mapSupabaseError(parts.error, "Lecture des lignes de base impossible.");
  const byLine = new Map<string, SentPricePart | null>();
  const ambiguous = new Set<string>();
  for (const part of parts.data ?? []) {
    const lineId = part.target.estimate_item_id;
    if (!lineId || ambiguous.has(lineId)) continue;
    if (!byLine.has(lineId)) byLine.set(lineId, null);
    if (part.state !== "live" || part.kind !== "measured" || !part.takeoff_item_ids.includes(contributionId))
      continue;
    if (byLine.get(lineId)) {
      ambiguous.add(lineId);
      byLine.set(lineId, null);
    } else byLine.set(lineId, part);
  }
  return byLine;
}
function surfaceBindings(tenantId: string, jobId: string, pageId: string) {
  return createServiceRoleClient().rpc(
    "takeoff_geometry_price_bindings",
    {
      p_tenant: tenantId,
      p_job: jobId,
      p_page: pageId,
    },
    { count: "exact" },
  );
}
export async function geometryPriceSurfaceLabels(input: { jobId: string; pageId: string }) {
  return runSafeTakeoffAction(async () => {
    const { jobId, pageId } = target.pick({ jobId: true, pageId: true }).parse(input);
    const { tenantId } = await priceContext(jobId);
    const bindings = await readAllRows(() => surfaceBindings(tenantId, jobId, pageId), {
      primaryKey: "geometry_id",
    });
    if (bindings.error) throw mapSupabaseError(bindings.error, "Lecture des postes du métré impossible.");
    return Object.fromEntries((bindings.data ?? []).map((b) => [b.geometry_id, b.label]));
  });
}
async function source(input: z.infer<typeof target>, stampRequired = false) {
  const { supabase, tenantId, userId, job } = await priceContext(input.jobId);
  let stamp: string | null = null;
  if (stampRequired) {
    const read = await createServiceRoleClient().rpc("takeoff_geometry_price_stamp", {
      p_tenant: tenantId,
      p_job: job.id,
      p_page: input.pageId,
      p_item: input.itemId,
    });
    if (read.error) throw mapSupabaseError(read.error, "Lecture de l’état du tracé impossible.");
    if (!read.data) throw conflict("Le tracé n’est plus retenu.");
    stamp = read.data;
  }
  const page = (await getTakeoffVectorReading(job.id)).pages.find((p) => p.id === input.pageId);
  const item = page?.items.find((i) => i.takeoff_item_id === input.itemId);
  const binding = item?.surface_deductions
    ? await surfaceBindings(tenantId, job.id, input.pageId).eq("geometry_id", input.itemId).maybeSingle()
    : null;
  if (binding?.error) throw mapSupabaseError(binding.error, "Lecture des postes du métré impossible.");
  const traces = item ? priceableTraces(item, binding?.data?.label) : [];
  const part = traces[input.part];
  if (
    !page ||
    !usablePageFrame(page) ||
    !item ||
    !part ||
    !(part.quantity > 0) ||
    page.surface_sheet?.retained === false ||
    page.pipe_trace_sheet?.retained === false
  ) {
    throw conflict("Ce tracé doit être retenu avec une échelle utilisable sur l’indice courant.");
  }
  return {
    supabase,
    tenantId,
    userId,
    job,
    page,
    part,
    stamp,
    shapeRevision: digest(traces.map((t) => t.geometry)),
    geometryId: item.takeoff_item_id,
    contributionId: binding?.data?.contribution_id ?? item.takeoff_item_id,
  };
}
export async function geometryPriceTargets(input: z.infer<typeof target>) {
  return runSafeTakeoffAction(async () => {
    const parsed = target.parse(input),
      current = await source(parsed);
    const { supabase, tenantId, job, contributionId } = current;
    const versions = await readAllRows(() =>
      supabase
        .from("estimate_versions")
        .select("id,version_number,variant_label,updated_at,total_ht_cents,currency", { count: "exact" })
        .eq("tenant_id", tenantId)
        .eq("project_id", job.project_id)
        .eq("status", "draft"),
    );
    if (versions.error) throw mapSupabaseError(versions.error, "Lecture des devis impossible.");
    const links = await readAllRows(() =>
      supabase
        .from("takeoff_version_links")
        .select("id,target_version_id", { count: "exact" })
        .eq("tenant_id", tenantId)
        .eq("takeoff_job_id", job.id),
    );
    if (links.error) throw mapSupabaseError(links.error, "Lecture des variantes liées impossible.");
    const held = new Set([job.estimate_version_id, ...(links.data ?? []).map((l) => l.target_version_id)]);
    const eligible = (versions.data ?? []).filter((v) => held.has(v.id));
    const bases = eligible.filter((v) => !v.variant_label).map((v) => v.id);
    const [sent, lines] = await Promise.all([
      sentPriceParts(current, bases, contributionId),
      readAllRowsInChunks(bases, (chunk) =>
        supabase
          .from("estimate_items")
          .select("id,version_id,title,quantity,source_metadata,source_job_id,unit_code,description", {
            count: "exact",
          })
          .eq("tenant_id", tenantId)
          .in("version_id", chunk)
          .eq("item_type", "line")
          .gt("quantity", 0),
      ),
    ]);
    if (lines.error) throw mapSupabaseError(lines.error, "Lecture des lignes de base impossible.");
    return {
      versions: eligible.sort((a, b) => a.version_number - b.version_number),
      lines: (lines.data ?? [])
        .filter((l) => activeTraceContribution(l, contributionId, job.id, sent.get(l.id)))
        .map(({ id, version_id, title, quantity }) => ({
          id,
          version_id,
          title,
          quantity,
        })),
    };
  });
}
export async function applyGeometryPrice(input: z.infer<typeof command>) {
  return runSafeTakeoffAction(async () => {
    const args = command.parse(input),
      current = await source(args, true);
    const { supabase, tenantId, userId, job, page, part, stamp, shapeRevision, geometryId, contributionId } =
      current;
    const version = await supabase
      .from("estimate_versions")
      .select("id,updated_at,status,variant_label,total_ht_cents,calc_engine_version")
      .eq("tenant_id", tenantId)
      .eq("project_id", job.project_id)
      .eq("id", args.versionId)
      .maybeSingle();
    if (version.error) throw mapSupabaseError(version.error, "Lecture du devis impossible.");
    if (!version.data || version.data.status !== "draft") throw notFound("Brouillon de devis introuvable.");
    if (job.estimate_version_id !== version.data.id) {
      const linked = await supabase
        .from("takeoff_version_links")
        .select("id")
        .eq("tenant_id", tenantId)
        .eq("takeoff_job_id", job.id)
        .eq("target_version_id", version.data.id)
        .maybeSingle();
      if (linked.error) throw mapSupabaseError(linked.error, "Lecture du lien au devis impossible.");
      if (!linked.data) throw notFound("Aucun lien entre ce métré et le devis.");
    }
    const option = args.mode === "option";
    if (option !== !!version.data.variant_label)
      throw badRequest("Choisissez la variante pour l’option ou le devis de base pour la déduction.");
    const traceId = stableId(["trace-prix", version.data.id, job.id, page.id, geometryId, part.index]);
    const quantity = Math.round(part.quantity * 1000) / 1000;
    if (!(quantity > 0)) throw badRequest("Quantité trop petite pour une ligne de devis.");
    const sent =
      !option && args.lineId
        ? (await sentPriceParts(current, [version.data.id], contributionId)).get(args.lineId)
        : undefined;
    const proof = {
      job: job.id,
      page: page.id,
      geometry: geometryId,
      contribution: contributionId,
      sent_part: sent?.id ?? null,
      line_id: args.lineId,
      part: part.index,
      quantity,
      unit: part.unit,
      shape: part.geometry,
      sha256: page.source_sha256 ?? null,
      mode: args.mode,
      source_stamp: stamp,
      shape_revision: shapeRevision,
    };
    const content = digest([proof, args.label, args.lineId, args.priceCents, args.versionId]);
    const existing = await supabase
      .from("estimate_items")
      .select("source_metadata")
      .eq("tenant_id", tenantId)
      .eq("version_id", args.versionId)
      .eq("id", traceId)
      .maybeSingle();
    if (existing.error) throw mapSupabaseError(existing.error, "Lecture de l’affectation impossible.");
    if (existing.data) {
      const meta = existing.data.source_metadata as {
        geometry_price_signature?: string;
      } | null;
      if (meta?.geometry_price_signature !== content)
        throw conflict("Ce tracé dispose déjà d’une affectation dans cette version.");
      return {
        done: true,
        after: version.data.total_ht_cents ?? 0,
        signature: content,
      };
    }
    if (await getEstimateBatchReceipt(version.data.id, traceId))
      throw conflict(
        "Cette affectation figure déjà dans l’historique du devis. Vérifiez la ligne de prix avant toute nouvelle modification.",
      );
    if (version.data.updated_at !== args.versionToken)
      throw conflict("Le devis a changé. Rechargez les destinations et recalculez la variante.");
    if (!args.preview && args.signature !== content)
      throw conflict("La géométrie ou le montant a changé. Recalculez la proposition.");
    const ops: BatchOperationInput[] = [];
    let parent: string | null = null;
    let group: string[] = [],
      remaining = Infinity;
    if (option && args.lineId) throw badRequest("Une option ne désigne pas de ligne de base.");
    if (!option) {
      if (!args.lineId) throw badRequest("Choisissez la ligne de base contenant déjà ce tracé.");
      const line = await supabase
        .from("estimate_items")
        .select("id,parent_id,quantity,source_job_id,source_metadata,unit_code,description")
        .eq("tenant_id", tenantId)
        .eq("version_id", args.versionId)
        .eq("id", args.lineId)
        .eq("item_type", "line")
        .maybeSingle();
      if (line.error) throw mapSupabaseError(line.error, "Lecture de la ligne impossible.");
      const contribution = line.data && activeTraceContribution(line.data, contributionId, job.id, sent);
      if (
        !line.data ||
        !contribution ||
        normalizeMeasurementUnit(line.data.unit_code ?? line.data.description ?? "").unitCode !==
          normalizeMeasurementUnit(part.unit).unitCode ||
        line.data.quantity === null ||
        line.data.quantity < quantity
      )
        throw conflict("Le tracé ne peut pas être déduit de cette ligne.");
      group = [...contribution.ids];
      remaining = contribution.gross;
      if (quantity > contribution.quantity + 0.000001)
        throw conflict("La contribution disponible ne couvre plus cette déduction.");
      parent = line.data.parent_id;
      ops.push({
        op: "update",
        id: line.data.id,
        data: {
          quantity: Math.round((line.data.quantity - quantity) * 1000) / 1000,
        },
      });
    }
    const balance = await createServiceRoleClient().rpc("takeoff_geometry_price_balance", {
      p_tenant: tenantId,
      p_version: version.data.id,
      p_job: job.id,
      p_page: page.id,
      p_item: geometryId,
      p_part: part.index,
      p_base: args.lineId ?? "00000000-0000-0000-0000-000000000000",
      p_sources: group,
      p_shape: shapeRevision,
    });
    if (balance.error) throw mapSupabaseError(balance.error, "Lecture des affectations impossible.");
    const ledger = z
      .object({
        allocated: z.boolean(),
        deducted: z.number().nonnegative(),
        changed: z.boolean(),
      })
      .parse(balance.data);
    if (ledger.changed)
      throw conflict(
        "La géométrie de ce poste a changé depuis sa première affectation. Revoyez ses lignes de devis.",
      );
    if (ledger.allocated) throw conflict("Cette version reprend déjà l’affectation de ce tracé.");
    if (quantity > remaining - ledger.deducted + 0.000001)
      throw conflict("La contribution disponible ne couvre plus cette déduction.");
    const createdIds: {
      index: number;
      id: string;
      source_metadata?: Record<string, unknown>;
    }[] = [];
    if (!parent) {
      parent = stableId(["section-traces", version.data.id]);
      const section = await supabase
        .from("estimate_items")
        .select("id,item_type")
        .eq("tenant_id", tenantId)
        .eq("version_id", version.data.id)
        .eq("id", parent)
        .maybeSingle();
      if (section.error) throw mapSupabaseError(section.error, "Lecture de la section de métré impossible.");
      if (section.data && section.data.item_type !== "section")
        throw conflict("La destination des tracés a été modifiée.");
      if (!section.data) {
        createdIds.push({ index: ops.length, id: parent });
        ops.push({
          op: "create",
          data: {
            item_type: "section",
            parent_id: null,
            title: option ? "Options de métré" : "Déductions de métré",
          },
        });
      }
    }
    ops.push({
      op: "create",
      data: {
        item_type: "line",
        parent_id: parent,
        title: (option ? "Option · " : "Déduction · ") + args.label,
        description: part.unit,
        ...(usesPerUnitLabor(requireEstimateEngineVersion(version.data))
          ? {
              unit_code: normalizeMeasurementUnit(part.unit).unitCode,
              pricing_status: option ? ("priced" as const) : ("for_memory" as const),
            }
          : {}),
        quantity: option ? quantity : 0,
        unit_price_ht_cents: option ? args.priceCents : 0,
        source_provider: "takeoff",
        source_job_id: job.id,
        source_file_name: page.source_file_name,
        source_page: page.source_page,
      },
    });
    let permit: string | null = null;
    if (!args.preview) {
      const authorization = await createServiceRoleClient().rpc("authorize_takeoff_geometry_price", {
        p_version: version.data.id,
        p_actor: userId,
        p_key: traceId,
        p_token: args.versionToken,
        p_proof: proof,
        p_operations: canonicalizeEstimateBatchOperations(z.array(batchOperationSchema).parse(ops)),
      });
      if (authorization.error || !authorization.data)
        throw conflict("La confirmation de cette affectation a expiré. Recalculez la proposition.");
      permit = authorization.data;
    }
    const result = await executeEstimateBatch(args.versionId, ops, {
      draftLockSessionId: args.draftLockSessionId,
      concurrencyToken: args.versionToken,
      operationKey: traceId,
      dryRun: args.preview,
      createdIds: [
        ...createdIds,
        {
          index: ops.length - 1,
          id: traceId,
          source_metadata: {
            geometry_price: proof,
            geometry_price_signature: content,
            geometry_price_permit: permit,
          },
        },
      ],
    });
    if ("preview" in result)
      return {
        done: false,
        after: result.preview.total_ht_cents.after,
        signature: content,
      };
    if (!result.committed)
      throw conflict("Affectation refusée. Rechargez le devis et vérifiez le verrou d’édition.");
    return {
      done: true,
      after: result.totals.total_ht_cents,
      signature: content,
    };
  });
}
