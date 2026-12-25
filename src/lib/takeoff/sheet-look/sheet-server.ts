import "server-only";

import { mapSupabaseError } from "@/lib/http/api-response";
import { PLAN_FILES_BUCKET } from "@/lib/storage/buckets";
import { takeoffPreparationSchema } from "@/lib/takeoff/preparation";
import { readPreparationPlan, readPreparationRecord, readPreparationSources } from "@/lib/takeoff/preparation-repository";
import { sha256Hex } from "@/lib/takeoff/sha256";
import { scaleBook } from "@/lib/takeoff/sheet-zones";
import { extractVectorPage, VECTOR_EXTRACTION_LIMITS, VectorExtractionError } from "@/lib/takeoff/vectors/extraction";
import { pageLeftOut } from "@/lib/takeoff/vectors/page-eligibility";
import { prepareVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { readPlanAnswers } from "@/lib/takeoff/vectors/user-correspondence-plan-server";
import { preparationCalibration } from "@/lib/takeoff/vectors/worker-server";
import { sheetLookError, type SheetLookAccess } from "./access-server";
import { planCard, type CardPlan } from "./card-request-server";
import type { SheetCardHold } from "./contracts";

type SheetAt = { planFileId: string; page: number };
/** `isLeftOut`: whether the takeoff would leave out the sheet, whole or in part, by the preparation as it is saved when asked. */
type WholeSheet = { pdf: Uint8Array; sha256: string; isLeftOut: () => Promise<boolean> };
export type CardSheet = WholeSheet & { card: CardPlan };
type OpenedPlan = { pdf: Uint8Array; sha256: string; fileName: string };
/** The plans of one gesture: each is downloaded once, whatever its sheets. */
export type OpenedPlans = Map<string, Promise<OpenedPlan | null>>;

/** A plan of the affaire's dossier, with the member's own rights. Null: heavier than what the takeoff reads. */
async function openPlan({ context, project }: SheetLookAccess, planFileId: string) {
  const plan = await readPreparationPlan(context, project.id, planFileId);
  if (!plan?.file_path) throw sheetLookError("TAKEOFF_LOOKS_PLAN_UNKNOWN");
  if (plan.size > VECTOR_EXTRACTION_LIMITS.maxInputBytes) return null;
  const { data, error } = await context.supabase.storage.from(PLAN_FILES_BUCKET).download(plan.file_path);
  if (error || !data) throw mapSupabaseError({ code: "SOURCE_DOWNLOAD", message: error?.message ?? "Fichier introuvable." }, "Impossible de lire le plan.");
  const pdf = new Uint8Array(await data.arrayBuffer());
  return { pdf, sha256: sha256Hex(pdf), fileName: plan.document_name };
}

/**
 * The affaire's preparation as it is saved, with this plan as its launch would confirm it: retained, on these very bytes.
 * `leftOut`: the takeoff would not read this sheet, or not whole.
 */
async function preparationOf({ context, project }: Pick<SheetLookAccess, "context" | "project">, { planFileId, page }: SheetAt, { sha256, fileName }: OpenedPlan) {
  const record = await readPreparationRecord(context, project.id);
  const saved = record ? takeoffPreparationSchema.safeParse(record.draft) : null;
  // Whether a contour was drawn on this page is unknown: it does not leave.
  if (saved?.success === false) throw new Error("The preparation of the affaire cannot be read.");
  const preparation = saved?.data;
  // Not in the preparation yet: as the dossier describes it.
  const source = preparation?.sources.find((one) => one.document_id === planFileId)
    ?? (await readPreparationSources(context, project.id)).find((one) => one.document_id === planFileId);
  const plan = source && { ...source, active: true, confirmed: true, content_hash: sha256 };
  const book = plan && scaleBook(plan), sheet = book?.sheets.find((one) => one.page === page);
  // The pictures would show what a contour leaves out: whatever the method, and on any copy of the same file. Put aside with a plan
  // excluded or kept as a reference, a contour still says it, unless the member chose to read this plan whole. « zone » without one
  // in force: put aside, or not drawn yet.
  const kept = plan?.plan_scope === "whole" ? [] : preparation?.sources.flatMap((one) => (one.plan_scope === "whole" ? [] : one.saved_plan_areas ?? [])) ?? [];
  const contours = [...preparation?.scope.plan_areas ?? [], ...kept];
  const leftOut = pageLeftOut({ preparation, plan, documentId: planFileId, fileName, page, sheet, matchesPdf: book?.sha256 === sha256 }) !== null || plan?.plan_scope === "zone"
    || contours.some((area) => area.page === page && (area.document_id === planFileId || area.source_sha256 === sha256));
  return { preparation, plan, sheet, leftOut };
}

/** A sheet that may be shown whole, with its plan as the preparation has it today, or « left_out ». Nothing is sent, nothing is written. */
export async function openWholeSheet(access: SheetLookAccess, at: SheetAt, plans: OpenedPlans = new Map()): Promise<WholeSheet & Pick<Awaited<ReturnType<typeof preparationOf>>, "preparation" | "plan" | "sheet"> | "left_out"> {
  const { planFileId } = at, opening = plans.get(planFileId) ?? openPlan(access, planFileId);
  plans.set(planFileId, opening);
  const opened = await opening;
  if (!opened) return "left_out";
  const { leftOut, ...prepared } = await preparationOf(access, at, opened);
  if (leftOut) return "left_out";
  // Asked once the request is answered: with the server's rights, the member's session may be over by then.
  const later = { project: access.project, context: { ...access.context, supabase: access.service } };
  return { pdf: opened.pdf, sha256: opened.sha256, ...prepared, isLeftOut: async () => (await preparationOf(later, at, opened)).leftOut };
}

/** A sheet read as its takeoff would read it, and what its card would ask, or why it has none. The plan is read on this machine. */
export async function openSheetForCard(access: SheetLookAccess, at: SheetAt, plans?: OpenedPlans): Promise<CardSheet | Exclude<SheetCardHold, "masked" | "over_company_maximum">> {
  const { planFileId, page } = at, opened = await openWholeSheet(access, at, plans);
  if (opened === "left_out") return opened;
  const { pdf, sha256, isLeftOut, preparation, plan, sheet } = opened;
  const extraction = await extractVectorPage(pdf, page).catch((error: unknown) => {
    // The takeoff reads the page with the same limits: it will not have it either.
    if (error instanceof VectorExtractionError) return null;
    throw error;
  });
  if (!extraction) return "left_out";
  // As the worker reads them: a member only sees those of a page whose analysis is still there.
  const said = (await readPlanAnswers(access.service, access.scope.tenantId, [planFileId])).get(planFileId)?.get(page);
  const prepared = prepareVectorPage(extraction, { sheet, calibration: preparation && plan
    ? preparationCalibration({ preparation: { ...preparation, sources: [plan] } }, planFileId, page) : null,
    ...(said?.size && { correspondences: said, correspondenceSource: "user" }) });
  const card = planCard(prepared, new Set(said?.keys()));
  return typeof card === "string" ? card : { pdf, sha256, card, isLeftOut };
}
