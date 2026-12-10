import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { getAuthenticatedContext, type AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import {
  ApiError,
  conflict,
  forbidden,
  mapSupabaseError,
  notFound,
  unprocessableEntity,
} from "@/lib/http/api-response";
import { isAffaireIntakeStorageKey } from "@/lib/affaires/intake";
import { PLAN_FILES_BUCKET } from "@/lib/storage/buckets";
import { browserStorageUrl } from "@/lib/supabase/browser-storage-url";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { buildPlanFileStoragePath, sanitizePlanPdfFilename } from "../plan-file-display-name";
import { PLAN_FILE_MAX_SIZE_BYTES } from "../plans";
import { handScaleDenominator } from "../plan-traces/scale";
import { assertPreparationProjectAccess } from "../preparation-repository";
import { extractVectorPage, VectorExtractionError } from "../vectors/extraction";
import { buildPageModel } from "../vectors/page-model";
import { SegmentIndex } from "../vectors/geometry";
import { cartoucheScale, readPageScale } from "../vectors/scale";
import { pageAnchors, registerPages } from "../rules/registration";
import {
  calageOf,
  identity,
  pageKey,
  stamp,
  type Page,
  type Plan,
  type Reperage,
  type proposalRequest,
  type proposalResult,
} from "./model";

export const changed = () =>
  conflict(
    "Le repérage a changé entre-temps. Vérifiez le plan puis confirmez de nouveau.",
    undefined,
    "REPERAGE_CONFLICT",
  );
const inaccessible = () => notFound("La copie courante de cette feuille est inaccessible.");
const replaced = () =>
  conflict(
    "Le fichier du plan a été remplacé. Vérifiez l’indice dans la pile des niveaux.",
    undefined,
    "SOURCE_REPLACED",
  );
export async function readReperage(
  projectId: string,
  context?: AuthenticatedTenantContext,
  signal?: AbortSignal,
): Promise<Reperage | null> {
  const { supabase } = context ?? (await getAuthenticatedContext());
  const query = supabase.rpc("read_takeoff_reperage", { p_project_id: projectId });
  const { data, error } = await (signal ? query.abortSignal(signal) : query);
  if (error?.code === "PGRST202") return null;
  if (error) throw mapSupabaseError(error, "Impossible de lire le plan de repérage.");
  if (!data) throw notFound("Affaire introuvable.");
  return data as unknown as Reperage;
}
export function writeError(error: { code: string; message: string }) {
  if (error.code === "40001") return changed();
  if (error.code === "42501") return forbidden("Vous ne pouvez plus modifier cette affaire.");
  if (error.code === "22023" || error.code === "23514")
    return unprocessableEntity("Le geste ne correspond plus aux niveaux ou aux points du plan.");
  return mapSupabaseError(error, "Impossible d’enregistrer le repérage.");
}

async function currentFile(ctx: AuthenticatedTenantContext, p: string, plan: Plan, signal: AbortSignal) {
  if (!plan.file_id) throw inaccessible();
  const { data: file, error } = await ctx.supabase
    .from("plan_files")
    .select("id,plan_set_id,file_name,file_path,file_size_bytes,page_count,plan_sets!inner(project_id,tenant_id)")
    .eq("tenant_id", ctx.tenantId)
    .eq("id", plan.file_id)
    .eq("plan_sets.project_id", p)
    .eq("plan_sets.tenant_id", ctx.tenantId)
    .abortSignal(signal)
    .maybeSingle();
  if (error || !file) throw inaccessible();
  const { data: resolved, error: resolveError } = await ctx.supabase
    .rpc("read_takeoff_plan_location_source", { p_project_id: p, p_plan_file_id: file.id })
    .abortSignal(signal);
  if (
    resolveError ||
    !resolved?.some((r) => r.current_copy && r.source_kind === plan.source_kind && r.source_id === plan.source_id)
  )
    throw replaced();
  if (
    file.file_path !==
    buildPlanFileStoragePath({
      tenantId: ctx.tenantId,
      setId: file.plan_set_id,
      fileId: file.id,
      fileName: sanitizePlanPdfFilename(file.file_name),
    })
  )
    throw inaccessible();
  if (plan.source_kind === "intake_document") {
    const { data: doc, error: docError } = await ctx.supabase
      .from("affaire_intake_documents")
      .select("id,upload_id,storage_path,source_provider")
      .eq("id", plan.source_id)
      .eq("tenant_id", ctx.tenantId)
      .eq("project_id", p)
      .is("deleted_at", null)
      .abortSignal(signal)
      .maybeSingle();
    if (
      docError ||
      !doc ||
      (doc.storage_path
        ? !isAffaireIntakeStorageKey(doc.storage_path, {
            tenantId: ctx.tenantId,
            projectId: p,
            documentId: doc.id,
            uploadId: doc.upload_id,
          })
        : doc.source_provider !== "google_drive")
    )
      throw inaccessible();
  }
  if (file.page_count && plan.page > file.page_count) throw replaced();
  if (file.file_size_bytes <= 0 || file.file_size_bytes > PLAN_FILE_MAX_SIZE_BYTES)
    throw unprocessableEntity("Le PDF dépasse la taille admise.");
  return file;
}
function findPlan(data: Reperage, building: string, page: Page) {
  const plan = data.levels
    .filter((l) => l.building === building)
    .flatMap((l) => l.plans)
    .find((p) => pageKey(p) === pageKey(page));
  if (!plan) throw inaccessible();
  return plan;
}

export async function pageUrl(projectId: string, building: string, page: Page) {
  const ctx = await getAuthenticatedContext();
  const data = await readReperage(projectId, ctx);
  if (!data) throw inaccessible();
  const file = await currentFile(ctx, projectId, findPlan(data, building, page), AbortSignal.timeout(15000));
  const result = await createServiceRoleClient().storage.from(PLAN_FILES_BUCKET).createSignedUrl(file.file_path, 120);
  if (result.error) throw inaccessible();
  return browserStorageUrl(result.data.signedUrl);
}

async function readSheet(
  ctx: AuthenticatedTenantContext,
  p: string,
  plan: Plan,
  signal: AbortSignal,
  deadline: number,
) {
  const file = await currentFile(ctx, p, plan, signal);
  const { data: blob, error } = await createServiceRoleClient()
    .storage.from(PLAN_FILES_BUCKET)
    .download(file.file_path, {}, { signal });
  if (error || !blob) throw inaccessible();
  if (blob.size !== file.file_size_bytes || blob.size > PLAN_FILE_MAX_SIZE_BYTES) throw replaced();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== plan.content_hash) throw replaced();
  if (!Buffer.from(bytes.subarray(0, 1024)).includes("%PDF-"))
    throw unprocessableEntity("La feuille ne contient pas de PDF lisible.");
  const extraction = await extractVectorPage(bytes, plan.page, {
    signal,
    timeoutMs: Math.max(1, deadline - Date.now()),
  }).catch((error: unknown) => {
    signal.throwIfAborted();
    if (error instanceof VectorExtractionError && (error.reason === "too_large" || error.reason === "timeout"))
      throw unprocessableEntity(
        "Les vecteurs dépassent le budget de lecture. Pointez les repères sur le PDF.",
        undefined,
        "VECTOR_UNAVAILABLE",
      );
    throw unprocessableEntity("Impossible de lire cette page du PDF.");
  });
  const model = buildPageModel(extraction);
  const scale = readPageScale({
    texts: extraction.texts,
    index: new SegmentIndex(model.segments, Math.max(1, extraction.width)),
    width: extraction.width,
    height: extraction.height,
    calibration: null,
  });
  const several =
    scale.status === "zoned" ||
    scale.reason === "ambiguous_scale" ||
    scale.calibration?.multiple_scales ||
    cartoucheScale(extraction.texts).multipleScales;
  let denominator: number | null = null,
    provenance: string | null = null;
  if (!several && scale.reason !== "dimension_mismatch") {
    if (scale.denominator && ["verified", "format", "calibrated"].includes(scale.status)) {
      denominator = scale.denominator;
      provenance = scale.status;
    } else {
      const { data: posed, error: posedError } = await ctx.supabase
        .from("takeoff_plan_trace_scales")
        .select(
          "from_x,from_y,to_x,to_y,length,unit,takeoff_count_pages!inner(plan_logical_id,plan_content_sha256,page,tenant_id,project_id)",
        )
        .eq("tenant_id", ctx.tenantId)
        .eq("project_id", p)
        .eq("takeoff_count_pages.tenant_id", ctx.tenantId)
        .eq("takeoff_count_pages.project_id", p)
        .eq("takeoff_count_pages.plan_content_sha256", plan.content_hash)
        .eq("takeoff_count_pages.page", plan.page)
        .eq("takeoff_count_pages.plan_logical_id", plan.source_id)
        .abortSignal(signal)
        .maybeSingle();
      if (posedError) throw mapSupabaseError(posedError, "Impossible de vérifier l’échelle de la feuille.");
      if (posed && (posed.unit === "m" || posed.unit === "cm" || posed.unit === "mm")) {
        const measured = handScaleDenominator(
          {
            from: { x: posed.from_x, y: posed.from_y },
            to: { x: posed.to_x, y: posed.to_y },
            length: posed.length,
            unit: posed.unit,
          },
          extraction,
        );
        if ("denominator" in measured) {
          denominator = measured.denominator;
          provenance = "hand";
        }
      }
    }
  }
  return { extraction, denominator, provenance, several };
}
export async function inspectSheet(projectId: string, building: string, page: Page) {
  const ctx = await getAuthenticatedContext();
  await assertPreparationProjectAccess(ctx, projectId, true);
  const data = await readReperage(projectId, ctx);
  if (!data) throw inaccessible();
  const sheet = await readSheet(
    ctx,
    projectId,
    findPlan(data, building, page),
    AbortSignal.timeout(60000),
    Date.now() + 60000,
  );
  return {
    denominator: sheet.denominator,
    scale_source: sheet.provenance,
    width: sheet.extraction.width,
    height: sheet.extraction.height,
  };
}

const reasons = {
  no_anchor: "La feuille ne fournit pas de textes ou de traits du bâti exploitables.",
  no_candidate: "Pas assez de textes communs.",
  no_building_text: "Les textes communs ne se trouvent pas dans le bâti concordant.",
  too_few_lines: "Trop peu de traits du bâti concordent.",
  ambiguous: "Plusieurs translations correspondent au dessin.",
  residual: "L’écart entre les traits concordants est trop important.",
};
export async function proposeCalage(
  p: string,
  body: z.infer<typeof proposalRequest>,
  requestSignal: AbortSignal,
): Promise<z.infer<typeof proposalResult>> {
  const deadline = Date.now() + 60000,
    cancel = new AbortController();
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(60000), cancel.signal]);
  try {
    const ctx = await getAuthenticatedContext();
    await assertPreparationProjectAccess(ctx, p, true);
    const data = await readReperage(p, ctx, signal);
    if (!data)
      throw new ApiError({
        status: 503,
        code: "SCHEMA_REQUIRED",
        message: "Le plan de repérage est temporairement indisponible.",
      });
    if (!data.can_write) throw forbidden("Ce repérage est en lecture seule.");
    if (pageKey(body.page) === pageKey(body.reference))
      throw unprocessableEntity("Choisissez deux feuilles distinctes.");
    const target = findPlan(data, body.building, body.page),
      reference = findPlan(data, body.building, body.reference);
    const level = data.levels.find((l) => l.building === body.building)!;
    const support = calageOf(data, level, reference),
      current = calageOf(data, level, target);
    if (
      data.stack_revision !== body.stack_revision ||
      !support ||
      support.status !== "validated" ||
      support.id !== body.support.id ||
      support.revision !== body.support.revision ||
      current?.id !== body.expect?.id ||
      current?.revision !== body.expect?.revision
    )
      throw changed();
    if (current?.role === "reference") throw unprocessableEntity("La feuille de référence garde son calage.");
    const [s, t] = await Promise.all([reference, target].map((plan) => readSheet(ctx, p, plan, signal, deadline)));
    if (
      Math.abs(s.extraction.width - support.page_width_pt) > 0.001 ||
      Math.abs(s.extraction.height - support.page_height_pt) > 0.001
    )
      throw replaced();
    if (!s.denominator || !t.denominator)
      return {
        status: "manual",
        reason:
          s.several || t.several
            ? "Plusieurs échelles figurent sur une feuille. Pointez les repères communs."
            : "Échelle inconnue. Pointez les repères communs.",
      };
    const result = registerPages(pageAnchors(s.extraction, s.denominator), pageAnchors(t.extraction, t.denominator));
    if (result.status === "unregistered") return { status: "unregistered", reason: reasons[result.reason] };
    signal.throwIfAborted();
    const { error } = await createServiceRoleClient()
      .rpc("record_takeoff_presumed_calage", {
        p_tenant_id: ctx.tenantId,
        p_actor_id: ctx.userId,
        p_project_id: p,
        p_building: body.building,
        p_stack_revision: data.stack_revision,
        p_op: {
          op: "registration",
          page: identity(target),
          expect: body.expect,
          support: stamp(support),
          width: t.extraction.width,
          height: t.extraction.height,
          evidence: {
            ...result,
            page_denominator: t.denominator,
            support_denominator: s.denominator,
            scale_source: t.provenance,
          },
        },
      })
      .abortSignal(signal);
    if (error) throw writeError(error);
    return { status: "presumed" };
  } catch (error) {
    if (signal.aborted)
      throw new ApiError({
        status: 503,
        code: "TIMEOUT",
        message: "Le délai de lecture des deux feuilles est dépassé.",
      });
    throw error;
  } finally {
    cancel.abort();
  }
}
