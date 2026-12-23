import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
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
import { sha256Hex } from "../sha256";
import { extractVectorPage } from "../vectors/extraction";
import { detectPassages } from "./detect-passages";
import { hasDrawnLetters, isRasterExtraction } from "../vectors/page-images";
import type { detectionRequest, detectionResult } from "./detection-model";
import { buildPageModel } from "../vectors/page-model";
import { SegmentIndex } from "../vectors/geometry";
import { cartoucheScale, readPageScale } from "../vectors/scale";
import { pageAnchors, registerPages } from "../rules/registration";
import {
  sheetReading,
  identity,
  pageKey,
  stamp,
  type Page,
  type Calage,
  type Reading,
  type SheetReadings,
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
const inaccessible = () =>
  notFound(
    "La feuille est inaccessible. Vérifiez que le plan est toujours dans le dossier, puis rechargez le repérage.",
  );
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
  if (error.code === "22023" && error.message === "REPERAGE_PAGE")
    return conflict(
      "La feuille a été déliée. Vérifiez les niveaux du bâtiment puis confirmez de nouveau.",
      undefined,
      "REPERAGE_CONFLICT",
    );
  const refusals: Record<string, string> = {
    REPERAGE_ROUTE:
      "Cette verticale ne traverse pas ce niveau. Choisissez un autre niveau ou placez le repère à la main.",
    REPERAGE_POINT: "Le point sort de la feuille. Choisissez un emplacement sur le plan.",
    REPERAGE_POINTS: "Écartez les points A et B et placez C hors de leur droite.",
    REPERAGE_MIRROR: "Les points A, B et C décrivent une vue miroir. Vérifiez leurs correspondances.",
    REPERAGE_DIMENSIONS: "Les dimensions de la feuille ont changé. Rechargez le plan.",
    REPERAGE_REFERENCE: "Choisissez d’abord une référence. Pour en changer, recommencez le calage du bâtiment.",

    REPERAGE_OPERATION: "Ce geste ne convient pas à l’état du calage. Rechargez le plan de repérage.",
    REPERAGE_BATCH: "La sélection contient des gestes incompatibles ou répétés. Reprenez la sélection.",
    REPERAGE_BUILDING: "La verticale et le niveau doivent appartenir au même bâtiment.",
    REPERAGE_SCOPE: "Le niveau ou la verticale ne figure plus dans cette affaire. Rechargez le repérage.",
  };
  if (error.code === "22023")
    return unprocessableEntity(
      refusals[error.message] ?? "La valeur fournie est invalide. Vérifiez le geste puis réessayez.",
    );
  if (error.code === "23514")
    return unprocessableEntity("Le calage dépasse les limites du plan. Vérifiez les dimensions et les points.");
  return mapSupabaseError(error, "Impossible d’enregistrer le repérage.");
}

type LinkedSheet = Page & {
  file_id: string | null;
  calage: Pick<
    Calage,
    "id" | "revision" | "role" | "status" | "page_width_pt" | "page_height_pt" | "a" | "b" | "tx" | "ty" | "evidence"
  > | null;
};
async function currentFile(ctx: AuthenticatedTenantContext, p: string, plan: LinkedSheet, signal: AbortSignal) {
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
async function readSheets(
  ctx: AuthenticatedTenantContext,
  project: string,
  building: string,
  pages: Page[],
  signal: AbortSignal,
) {
  const { data, error } = await ctx.supabase
    .rpc("read_takeoff_reperage_sheets", {
      p_project_id: project,
      p_building: building,
      p_pages: pages.map(identity),
    })
    .abortSignal(signal);
  if (error?.code === "PGRST202")
    throw new ApiError({
      status: 503,
      code: "SCHEMA_REQUIRED",
      message: "Le plan de repérage est temporairement indisponible.",
    });
  if (error) throw mapSupabaseError(error, "Impossible de lire les feuilles liées.");
  if (!data) throw notFound("Affaire introuvable.");
  return data as unknown as { stack_revision: number; can_write: boolean; sheets: LinkedSheet[] };
}
function linked(sheets: LinkedSheet[], page: Page) {
  const sheet = sheets.find((s) => pageKey(s) === pageKey(page));
  if (!sheet) throw changed();
  return sheet;
}
export async function pageUrl(projectId: string, building: string, page: Page) {
  const ctx = await getAuthenticatedContext(),
    signal = AbortSignal.timeout(15000);
  const { sheets } = await readSheets(ctx, projectId, building, [page], signal);
  const file = await currentFile(ctx, projectId, linked(sheets, page), signal);
  const result = await createServiceRoleClient().storage.from(PLAN_FILES_BUCKET).createSignedUrl(file.file_path, 120);
  if (result.error) throw inaccessible();
  return browserStorageUrl(result.data.signedUrl);
}

async function readSheetVectors(
  ctx: AuthenticatedTenantContext,
  p: string,
  plan: LinkedSheet,
  signal: AbortSignal,
  deadline: number,
  includeFilledSymbols = false,
) {
  const file = await currentFile(ctx, p, plan, signal);
  const { data: blob, error } = await createServiceRoleClient()
    .storage.from(PLAN_FILES_BUCKET)
    .download(file.file_path, {}, { signal });
  if (error || !blob) throw inaccessible();
  if (blob.size !== file.file_size_bytes || blob.size > PLAN_FILE_MAX_SIZE_BYTES) throw replaced();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (sha256Hex(bytes) !== plan.content_hash) throw replaced();
  if (!Buffer.from(bytes.subarray(0, 1024)).includes("%PDF-"))
    throw unprocessableEntity("La feuille ne contient pas de PDF lisible.");
  return extractVectorPage(bytes, plan.page, {
    signal,
    includeFilledSymbols,
    timeoutMs: Math.max(1, deadline - 5000 - Date.now()),
  }).catch(() => {
    throw unprocessableEntity(
      includeFilledSymbols
        ? "Les vecteurs sont indisponibles. Repérez les passages à la main."
        : "Les vecteurs sont indisponibles. Pointez deux repères à la main.",
      undefined,
      "VECTOR_UNAVAILABLE",
    );
  });
}

async function readSheet(
  ctx: AuthenticatedTenantContext,
  p: string,
  plan: LinkedSheet,
  signal: AbortSignal,
  deadline: number,
) {
  const extraction = await readSheetVectors(ctx, p, plan, signal, deadline);
  const model = buildPageModel(extraction);
  const scale = readPageScale({
    texts: extraction.texts,
    index: new SegmentIndex(model.segments, Math.max(1, extraction.width)),
    width: extraction.width,
    height: extraction.height,
    calibration: null,
    viewScales: extraction.viewScales,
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
// A receipt covers the exact bytes, page, actor and observed geometry. Only a verified receipt can
// enter the service-only writer. The member writer cannot populate the frame scale.
function scaleSeal(
  ctx: AuthenticatedTenantContext,
  project: string,
  page: Page,
  reading: Omit<Reading, "seal">,
  expires: number,
) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw Error("Clé d’attestation indisponible.");
  return createHmac("sha256", key)
    .update(
      JSON.stringify([
        "reperage-scale-v1",
        ctx.tenantId,
        ctx.userId,
        project,
        expires,
        pageKey(page),
        reading.width,
        reading.height,
        reading.denominator,
        reading.scale_source,
      ]),
    )
    .digest();
}
function readingOf(
  ctx: AuthenticatedTenantContext,
  project: string,
  page: Page,
  sheet: Awaited<ReturnType<typeof readSheet>>,
): Reading {
  const reading = {
    width: sheet.extraction.width,
    height: sheet.extraction.height,
    denominator: sheet.denominator,
    scale_source: sheet.provenance,
  };
  const expires = Date.now() + 2 * 60 * 60 * 1000;
  return {
    ...reading,
    seal: reading.denominator ? expires + "." + scaleSeal(ctx, project, page, reading, expires).toString("hex") : null,
  };
}
export function verifiedScale(ctx: AuthenticatedTenantContext, project: string, page: Page, op: unknown) {
  const parsed = sheetReading.safeParse(op);
  if (!parsed.success || !parsed.data.seal || !parsed.data.denominator || !parsed.data.scale_source) throw changed();
  const reading = parsed.data;
  const [expires, signature] = parsed.data.seal.split(".");
  if (
    Number(expires) <= Date.now() ||
    !timingSafeEqual(Buffer.from(signature, "hex"), scaleSeal(ctx, project, page, reading, Number(expires)))
  )
    throw changed();
  return {
    denominator: reading.denominator,
    scale_source: reading.scale_source,
    width: reading.width,
    height: reading.height,
  };
}
export async function inspectSheet(projectId: string, building: string, page: Page) {
  const ctx = await getAuthenticatedContext(),
    signal = AbortSignal.timeout(60000),
    deadline = Date.now() + 60000;
  await assertPreparationProjectAccess(ctx, projectId, true);
  try {
    const { sheets } = await readSheets(ctx, projectId, building, [page], signal);
    return readingOf(ctx, projectId, page, await readSheet(ctx, projectId, linked(sheets, page), signal, deadline));
  } catch (error) {
    if (signal.aborted)
      throw unprocessableEntity(
        "La lecture a expiré. Pointez deux repères à la main.",
        undefined,
        "VECTOR_UNAVAILABLE",
      );
    throw error;
  }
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
  const timeout = AbortSignal.timeout(60000);
  const signal = AbortSignal.any([requestSignal, timeout, cancel.signal]);
  const readings: SheetReadings = { page: null, reference: null };
  try {
    const ctx = await getAuthenticatedContext();
    await assertPreparationProjectAccess(ctx, p, true);
    const data = await readSheets(ctx, p, body.building, [body.reference, body.page], signal);
    if (!data.can_write) throw forbidden("Ce repérage est en lecture seule.");
    if (pageKey(body.page) === pageKey(body.reference))
      throw unprocessableEntity("Choisissez deux feuilles distinctes.");
    if (data.stack_revision !== body.stack_revision) throw changed();
    const target = linked(data.sheets, body.page),
      reference = linked(data.sheets, body.reference);
    const support = reference.calage,
      current = target.calage;
    if (
      !support ||
      support.status !== "validated" ||
      support.id !== body.support.id ||
      support.revision !== body.support.revision ||
      current?.id !== body.expect?.id ||
      current?.revision !== body.expect?.revision
    )
      throw changed();
    if (current?.role === "reference") throw unprocessableEntity("La feuille de référence garde son calage.");
    const [s, t] = await Promise.all(
      (
        [
          ["reference", reference],
          ["page", target],
        ] as const
      ).map(async ([side, plan]) => {
        try {
          const sheet = await readSheet(ctx, p, plan, signal, deadline);
          readings[side] = readingOf(ctx, p, plan, sheet);
          return sheet;
        } catch (error) {
          if (error instanceof ApiError && error.code === "VECTOR_UNAVAILABLE") return null;
          throw error;
        }
      }),
    );
    signal.throwIfAborted();
    if (!s || !t)
      throw unprocessableEntity(
        "Les vecteurs sont indisponibles. Pointez deux repères à la main.",
        { readings },
        "VECTOR_UNAVAILABLE",
      );
    if (
      Math.abs(s.extraction.width - support.page_width_pt) > 0.001 ||
      Math.abs(s.extraction.height - support.page_height_pt) > 0.001
    )
      throw replaced();
    if (!s.denominator || !t.denominator)
      return {
        status: "manual",
        readings,
        reason:
          s.several || t.several
            ? "Plusieurs échelles figurent sur une feuille. Pointez les repères communs."
            : "Échelle inconnue. Pointez les repères communs.",
      };
    const result = registerPages(pageAnchors(s.extraction, s.denominator), pageAnchors(t.extraction, t.denominator));
    if (result.status === "unregistered") return { status: "unregistered", readings, reason: reasons[result.reason] };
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
    return { status: "presumed", readings };
  } catch (error) {
    requestSignal.throwIfAborted();
    if (timeout.aborted)
      throw new ApiError({
        status: 503,
        code: "TIMEOUT",
        message: "Le délai de lecture des feuilles est dépassé. Pointez deux repères à la main.",
        details: { readings },
      });
    throw error;
  } finally {
    cancel.abort();
  }
}

export async function detectOnSheet(
  project: string,
  body: z.infer<typeof detectionRequest>,
  request: AbortSignal,
): Promise<z.infer<typeof detectionResult>> {
  const deadline = Date.now() + 60000;
  const signal = AbortSignal.any([request, AbortSignal.timeout(60000)]);
  const check = () => {
    if (Date.now() >= deadline || signal.aborted)
      throw new ApiError({ status: 503, code: "TIMEOUT", message: "La lecture de la feuille a dépassé le délai." });
  };
  try {
    const ctx = await getAuthenticatedContext();
    await assertPreparationProjectAccess(ctx, project, true);
    const data = await readSheets(ctx, project, body.building, [body.page], signal);
    if (!data.can_write) throw forbidden("Ce repérage est en lecture seule.");
    const plan = linked(data.sheets, body.page),
      cal = plan.calage;
    if (!cal || cal.status !== "validated") throw changed();
    // The reference and (if different) the page that supported this alignment are the only other calages needed.
    const support = cal.evidence.support;
    const frames = ctx.supabase
      .from("takeoff_page_calages")
      .select("id,revision,role")
      .eq("tenant_id", ctx.tenantId)
      .eq("project_id", project)
      .eq("building", body.building);
    const [context, register] = await Promise.all([
      (support ? frames.or("role.eq.reference,id.eq." + support.id) : frames.eq("role", "reference")).abortSignal(
        signal,
      ),
      ctx.supabase
        .from("takeoff_vertical_registers")
        .select("revision,takeoff_verticals(nature)")
        .eq("tenant_id", ctx.tenantId)
        .eq("project_id", project)
        .abortSignal(signal)
        .maybeSingle(),
    ]);
    if (context.error || register.error)
      throw mapSupabaseError((context.error ?? register.error)!, "Impossible de vérifier le cadre et la rubrique.");
    const ref = context.data?.find((row) => row.role === "reference");
    if (
      !ref ||
      (support &&
        support.id !== ref.id &&
        !context.data?.some((row) => row.id === support.id && row.revision === support.revision))
    )
      throw changed();
    const extraction = await readSheetVectors(ctx, project, plan, signal, deadline, true);
    if (
      Math.abs(extraction.width - cal.page_width_pt) > 0.001 ||
      Math.abs(extraction.height - cal.page_height_pt) > 0.001
    )
      throw replaced();
    const scanned = isRasterExtraction(extraction);
    // The bits of a drawn letter pass for arrows, and no label names the true ones: nothing is proposed, as on a scan.
    const drawnLetters = hasDrawnLetters({ ...extraction.counts, texts: extraction.texts.length });
    const candidates = scanned || drawnLetters
      ? []
      : detectPassages(extraction, cal, register.data?.takeoff_verticals.map((v) => v.nature) ?? [], check);
    check();
    return {
      status: scanned ? "scan" : drawnLetters ? "drawn_letters" : "vector",
      candidates,
      calage: stamp(cal),
      frame: stamp(ref),
      register_revision: register.data?.revision ?? 0,
      stack_revision: data.stack_revision,
    };
  } catch (error) {
    check();
    throw error;
  }
}
