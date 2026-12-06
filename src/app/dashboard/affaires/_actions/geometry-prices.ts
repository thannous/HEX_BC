"use server";

import { createHash } from "node:crypto";
import { z } from "zod";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";
import { executeEstimateBatch } from "@/lib/estimates/batch";
import type { BatchOperationInput } from "@/lib/estimates/schemas";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";
import { badRequest, conflict, notFound, mapSupabaseError } from "@/lib/http/api-response";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import {
  getAuthenticatedTakeoffContext,
  getTakeoffJobDetailByIdOrThrow,
} from "@/lib/takeoff/job-read-server";
import { lineContainsGeometry, priceableTraces } from "@/lib/takeoff/geometry-price";
import { getTakeoffVectorReading } from "@/lib/takeoff/vectors/read-server";
import { usablePageFrame } from "@/lib/takeoff/measurement-shapes";

const target = z.strictObject({
  jobId: z.uuid(),
  pageId: z.uuid(),
  itemId: z.uuid(),
  part: z.int().nonnegative(),
});
const command = target.extend({
  versionId: z.uuid(),
  priceCents: z.int().min(0).max(1000000000),
  draftLockSessionId: z.uuid(),
  label: z.string().trim().min(1).max(120),
  lineId: z.uuid().nullable(),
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
async function source(input: z.infer<typeof target>) {
  const { supabase, tenantId, tenantRole } = await getAuthenticatedTakeoffContext();
  assertCanWriteEstimateWorkflows(tenantRole);
  const job = await getTakeoffJobDetailByIdOrThrow({ supabase, tenantId, jobId: input.jobId });
  const page = (await getTakeoffVectorReading(job.id)).pages.find((p) => p.id === input.pageId);
  const item = page?.items.find((i) => i.takeoff_item_id === input.itemId),
    part = item && priceableTraces(item)[input.part];
  if (
    !page ||
    !usablePageFrame(page) ||
    !part ||
    !(part.quantity > 0) ||
    page.surface_sheet?.retained === false ||
    page.pipe_trace_sheet?.retained === false
  ) {
    throw conflict("Ce tracé doit être retenu avec une échelle utilisable sur l’indice courant.");
  }
  return { supabase, tenantId, job, page, part };
}
export async function geometryPriceTargets(input: z.infer<typeof target>) {
  return runSafeTakeoffAction(async () => {
    const parsed = target.parse(input),
      { supabase, tenantId, job } = await source(parsed);
    const versions = await supabase
      .from("estimate_versions")
      .select("id,version_number,variant_label,updated_at,total_ht_cents")
      .eq("tenant_id", tenantId)
      .eq("project_id", job.project_id)
      .eq("status", "draft")
      .order("version_number");
    if (versions.error) throw mapSupabaseError(versions.error, "Lecture des devis impossible.");
    if (!versions.data.length) return { versions: [], lines: [] };
    const lines = await supabase
      .from("estimate_items")
      .select("id,version_id,title,quantity,source_metadata")
      .eq("tenant_id", tenantId)
      .eq("source_job_id", job.id)
      .in(
        "version_id",
        versions.data.map((v) => v.id),
      )
      .eq("item_type", "line");
    if (lines.error) throw mapSupabaseError(lines.error, "Lecture des lignes de base impossible.");
    return {
      versions: versions.data,
      lines: lines.data
        .filter((l) => lineContainsGeometry(l.source_metadata, parsed.itemId, job.id))
        .map(({ source_metadata: _, ...l }) => l),
    };
  });
}
export async function applyGeometryPrice(input: z.infer<typeof command>) {
  return runSafeTakeoffAction(async () => {
    const args = command.parse(input),
      { supabase, tenantId, job, page, part } = await source(args);
    const version = await supabase
      .from("estimate_versions")
      .select("id,updated_at,status,variant_label,total_ht_cents,calc_engine_version")
      .eq("tenant_id", tenantId)
      .eq("project_id", job.project_id)
      .eq("id", args.versionId)
      .maybeSingle();
    if (version.error) throw mapSupabaseError(version.error, "Lecture du devis impossible.");
    if (!version.data || version.data.status !== "draft") throw notFound("Brouillon de devis introuvable.");
    const option = args.mode === "option";
    if (option !== !!version.data.variant_label)
      throw badRequest("Choisissez la variante pour l’option ou le devis de base pour la déduction.");
    const traceId = stableId(["trace-prix", args.versionId, job.id, page.id, args.itemId, part.index]);
    const quantity = Math.round(part.quantity * 1000) / 1000;
    if (!(quantity > 0)) throw badRequest("Quantité trop petite pour une ligne de devis.");
    const proof = {
      job: job.id,
      page: page.id,
      geometry: args.itemId,
      part: part.index,
      quantity,
      unit: part.unit,
      shape: part.geometry,
      sha256: page.source_sha256 ?? null,
      mode: args.mode,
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
      const meta = existing.data.source_metadata as { geometry_price_signature?: string } | null;
      if (meta?.geometry_price_signature !== content)
        throw conflict("Ce tracé dispose déjà d’une affectation dans cette version.");
      return { done: true, after: version.data.total_ht_cents ?? 0, signature: content };
    }
    if (version.data.updated_at !== args.versionToken)
      throw conflict("Le devis a changé. Rechargez les destinations et recalculez la variante.");
    if (!args.preview && args.signature !== content)
      throw conflict("La géométrie ou le montant a changé. Recalculez la proposition.");
    const ops: BatchOperationInput[] = [];
    let parent: string | null = null;
    if (!option) {
      if (!args.lineId) throw badRequest("Choisissez la ligne de base contenant déjà ce tracé.");
      const line = await supabase
        .from("estimate_items")
        .select("id,parent_id,quantity,source_metadata,unit_code,description")
        .eq("tenant_id", tenantId)
        .eq("source_job_id", job.id)
        .eq("version_id", args.versionId)
        .eq("id", args.lineId)
        .eq("item_type", "line")
        .maybeSingle();
      if (line.error) throw mapSupabaseError(line.error, "Lecture de la ligne impossible.");
      if (
        !line.data ||
        !lineContainsGeometry(line.data.source_metadata, args.itemId, job.id) ||
        normalizeMeasurementUnit(line.data.unit_code ?? line.data.description ?? "").unitCode !==
          normalizeMeasurementUnit(part.unit).unitCode ||
        line.data.quantity === null ||
        line.data.quantity < quantity
      )
        throw conflict("Le tracé ne peut pas être déduit de cette ligne.");
      parent = line.data.parent_id;
      ops.push({
        op: "update",
        id: line.data.id,
        data: { quantity: Math.round((line.data.quantity - quantity) * 1000) / 1000 },
      });
    }
    ops.push({
      op: "create",
      data: {
        item_type: "line",
        parent_id: parent,
        title: (option ? "Option · " : "Déduction · ") + args.label,
        description: part.unit,
        ...(version.data.calc_engine_version === 3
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
    const result = await executeEstimateBatch(args.versionId, ops, {
      draftLockSessionId: args.draftLockSessionId,
      concurrencyToken: args.versionToken,
      operationKey: stableId([traceId, content, args.versionToken]),
      dryRun: args.preview,
      createdIds: [
        {
          index: ops.length - 1,
          id: traceId,
          source_metadata: { geometry_price: proof, geometry_price_signature: content },
        },
      ],
    });
    if ("preview" in result)
      return { done: false, after: result.preview.total_ht_cents.after, signature: content };
    if (!result.committed)
      throw conflict("Affectation refusée. Rechargez le devis et vérifiez le verrou d’édition.");
    return { done: true, after: result.totals.total_ht_cents, signature: content };
  });
}
