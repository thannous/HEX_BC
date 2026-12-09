import "server-only";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { mapSupabaseError, notFound } from "@/lib/http/api-response";
import { asRecord, toNonEmptyString, UUID_PATTERN } from "@/lib/value-guards";
import { readAnalysisPlanReviews, readTakeoffAnalysisReview } from "./analysis-review-preview-server";
import { takeoffAnalysisMethodSchema, type TakeoffAnalysisSettings, type TakeoffAnalysisTarget } from "./analysis-settings-contract";
import { takeoffObjectiveSchema } from "./preparation";
import { assertTakeoffEnabled } from "./feature-flags";
import { itemTemplateDefinitionFromTemplate, itemTemplateDefinitionSchema } from "./item-template";
import { PLUMBING_TEMPLATE } from "./plumbing-template";
import { readSealedItemListItems } from "./item-list-server";
import { readWaitingRequestPreparation } from "./analysis-preparation-server";

type Client = Awaited<ReturnType<typeof requireAffaireAccess>>["context"]["supabase"];
type Scope = { tenantId: string; projectId: string };
export const ANALYSIS_SETTINGS_FAILURE = "Impossible de lire les réglages de cette analyse.";

async function readSealedList(client: Client, { tenantId, projectId }: Scope, id: string): Promise<TakeoffAnalysisSettings["list"]> {
  const { data: row, error } = await client.from("takeoff_list_revisions").select("revision, item_count, sources")
    .eq("tenant_id", tenantId).eq("project_id", projectId).eq("id", id).maybeSingle();
  if (error) throw mapSupabaseError(error, ANALYSIS_SETTINGS_FAILURE);
  if (!row) return null;

  const stored = asRecord(row.sources);
  const list = { revision: row.revision, itemCount: row.item_count };
  if (stored?.kind === "dpgf") {
    return { ...list, source: { kind: "dpgf", filename: toNonEmptyString(stored.filename) } };
  }
  const title = toNonEmptyString(stored?.title);
  const version = stored?.version;
  if (stored?.kind !== "template" || !title || typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    return { ...list, source: { kind: "unknown" } };
  }

  if (stored.templateScope === "personal" || stored.templateScope === "company") {
    const items = await readSealedItemListItems(client, { tenantId, projectId, revisionId: id, itemCount: row.item_count });
    const families = new Map<string, { title: string; lines: Array<{ label: string; unit: string | null }> }>();
    for (const { origin, sections, label, expectedUnit } of items) {
      const path = sections.map(section => section.title).join(" / ");
      const sourceLabel = origin.kind === "template" ? `version ${origin.version}`
        : { manual: "Ajout manuel", dpgf: "DPGF", dossier: "Plans du dossier" }[origin.kind];
      const key = JSON.stringify([origin.kind, origin.kind === "template" && [origin.templateId, origin.version],
        sections.map(section => section.id)]);
      const family = families.get(key) ?? { title: [path, sourceLabel].filter(Boolean).join(" · "), lines: [] };
      family.lines.push({ label, unit: expectedUnit });
      families.set(key, family);
    }
    return { ...list, source: { kind: "template", scope: stored.templateScope, title, version, families: [...families.values()] } };
  }
  const key = toNonEmptyString(stored.templateKey);
  if (!key) return { ...list, source: { kind: "unknown" } };

  let definition = null;
  const publicationId = toNonEmptyString(stored.publicationId);
  if (publicationId && UUID_PATTERN.test(publicationId)) {
    const { data: publication, error: publicationError } = await client.from("takeoff_item_template_versions").select("definition")
      .eq("id", publicationId).eq("tenant_id", tenantId).eq("template_key", key).eq("version", version).maybeSingle();
    if (publicationError) throw mapSupabaseError(publicationError, ANALYSIS_SETTINGS_FAILURE);
    const parsed = itemTemplateDefinitionSchema.safeParse(publication?.definition);
    if (parsed.success) definition = parsed.data;
  } else if (stored.publicationId === null && key === PLUMBING_TEMPLATE.id && version === PLUMBING_TEMPLATE.version
    && title === PLUMBING_TEMPLATE.title) {
    definition = itemTemplateDefinitionFromTemplate(PLUMBING_TEMPLATE);
  }

  return { ...list, source: { kind: "template", title, version, families: definition?.families.map((family) => ({
    title: family.title, lines: family.lines.map((line) => ({ label: line.label, unit: line.expectedUnit })),
  })) ?? null } };
}

/** The settings sealed with the selected execution, read with the member's own client. */
export async function readTakeoffAnalysisSettings(projectId: string, target: TakeoffAnalysisTarget): Promise<TakeoffAnalysisSettings> {
  const { context: { supabase, tenantId, userId } } = await requireAffaireAccess(projectId, "read");
  await assertTakeoffEnabled(tenantId, { supabase });

  const requests = () => supabase.from("takeoff_launch_requests").select("id, state, reason_code, item_list_revision_id")
    .eq("tenant_id", tenantId).eq("project_id", projectId);
  const jobs = () => supabase.from("takeoff_jobs").select("id, status, level, model, execution_provider, preparation_snapshot, launch_request_id, launch_unit_key")
    .eq("tenant_id", tenantId).eq("project_id", projectId);
  const [requestRead, jobsRead] = await Promise.all([
    target.kind === "request" ? requests().eq("id", target.id).maybeSingle() : null,
    target.kind === "request" ? jobs().eq("launch_request_id", target.id).order("id").limit(1000) : jobs().eq("id", target.id),
  ]);
  const readError = requestRead?.error ?? jobsRead.error;
  if (readError) throw mapSupabaseError(readError, ANALYSIS_SETTINGS_FAILURE);
  const visibleJobs = jobsRead.data ?? [];
  if (target.kind === "request" ? !requestRead?.data : visibleJobs.length === 0) throw notFound("Analyse introuvable.");

  let revisionId = requestRead?.data?.item_list_revision_id;
  if (target.kind === "job" && visibleJobs[0]?.launch_request_id) {
    const { data, error } = await requests().eq("id", visibleJobs[0].launch_request_id).maybeSingle();
    if (error) throw mapSupabaseError(error, ANALYSIS_SETTINGS_FAILURE);
    revisionId = data?.item_list_revision_id;
  }

  const methods = new Map<string, TakeoffAnalysisSettings["methods"][number]>();
  const models = new Set<string>();
  const engines = new Set<string>();
  for (const job of visibleJobs) {
    // A plan opened for measuring by hand has no engine, model or reading method to report.
    if (job.execution_provider === "hand") continue;
    const snapshot = asRecord(job.preparation_snapshot);
    const preparation = asRecord(snapshot?.preparation);
    const source = asRecord(snapshot?.execution_selection)?.source;
    if (source === "personal_api_key") engines.add("Clé API OpenAI");
    else if (source === "chatgpt_plan" || job.execution_provider === "chatgpt_local") engines.add("Forfait ChatGPT");
    const conventions = asRecord(preparation?.conventions);
    const objective = takeoffObjectiveSchema.catch(null).parse(preparation?.objective);
    const method = takeoffAnalysisMethodSchema.parse({
      ...(Array.isArray(objective) ? { objective: null, objectives: objective } : { objective }),
      basis: takeoffAnalysisMethodSchema.shape.basis.catch(null).parse(conventions?.measurement_basis),
      unit: conventions?.unit_mode === "per_item" ? "Par poste" : toNonEmptyString(conventions?.unit),
      level: job.level,
    });
    methods.set(JSON.stringify(method), method);
    if (job.model) models.add(job.model);
  }

  const scope = { tenantId, projectId };
  const readableJobs = visibleJobs.filter((job) => job.status === "completed" || job.status === "applied");
  const jobIds = readableJobs.map(({ id }) => id);
  const planJobs = readableJobs.filter((job) => job.launch_unit_key?.startsWith("plan:"))
    .map(({ id, status }) => ({ id, sent: status === "applied" }));
  // A request launched but not started has no analysis yet: its card says what its preparation will read.
  const waiting = target.kind === "request" && visibleJobs.length === 0 && requestRead?.data ? requestRead.data : null;
  const [list, reviewResult, plansResult, preparation] = await Promise.allSettled([
    revisionId ? readSealedList(supabase, scope, revisionId) : null,
    readTakeoffAnalysisReview(supabase, { ...scope, jobIds }, revisionId ?? null),
    revisionId && planJobs.length ? readAnalysisPlanReviews(supabase, scope, revisionId, planJobs) : [],
    waiting ? readWaitingRequestPreparation(supabase, scope, waiting, userId) : null,
  ]);

  if (list.status === "rejected") throw list.reason;
  return {
    // Unreadable, the preparation is left out: the card says what it said before, like a review it cannot read.
    ...(preparation.status === "fulfilled" && preparation.value ? { preparation: preparation.value } : {}),
    methods: [...methods.values()],
    models: [...models],
    engines: [...engines],
    list: list.value,
    review: reviewResult.status === "fulfilled" ? reviewResult.value : null,
    reviewUnavailable: reviewResult.status === "rejected",
    ...(plansResult.status === "fulfilled" && plansResult.value.length ? { planReviews: plansResult.value } : {}),
  };
}
