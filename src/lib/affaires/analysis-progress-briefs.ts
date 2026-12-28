import "server-only";

import type { AnalysisProgressLine } from "@/lib/affaires/analysis-progress-contract";
import type { analysisProgressPages, PageRequest } from "@/lib/affaires/analysis-progress-pages";
import { BRIEF_PROGRESS_ID } from "@/lib/affaires/analysis-progress-path";
import { INTAKE_AI_BUDGET_STOP, INTAKE_AI_COST_ABOVE_HOLD, INTAKE_AI_LEGACY_BUDGET_STOP } from "@/lib/affaires/intake-ai-settings";
import type { ServerSupabaseClient } from "@/lib/auth/tenant-context";
import { mapSupabaseError } from "@/lib/http/api-response";

type BriefRow = {
  id: string;
  status: string;
  created_by: string | null;
  updated_at: string;
  completed_at: string | null;
  processing_lease_expires_at?: string | null;
  last_error?: string | null;
  project: {
    id: string; name: string;
    latest?: { id: string }[];
    draft?: { upload_id: string; status: string } | null;
  };
};
export type BriefRows = { briefLive?: BriefRow[]; briefEnd?: BriefRow[] };
type Scope = { tenantId: string; owner: string | null; cutoff: string };
type Request = PageRequest & {
  eq(column: string, value: string | boolean): unknown;
  is(column: string, value: null): unknown;
  in(column: string, values: string[]): unknown;
  gt(column: string, value: string): unknown;
  not(column: string, operator: string, value: null): unknown;
};

const UPLOAD = "affaire_intake_uploads!affaire_intake_uploads_tenant_id_fkey";
const COLUMNS = "id,status,created_by,updated_at,completed_at";
const PIECES = "pieces:affaire_intake_documents!affaire_intake_documents_analysis_launch_id_fkey()";
const PROJECT = "project:estimate_projects!affaire_intake_uploads_project_id_fkey!inner";
const LATEST = "latest:affaire_intake_uploads!affaire_intake_uploads_project_id_fkey(id)";
const DRAFT = "draft:affaire_briefs!affaire_briefs_project_id_fkey(upload_id,status)";

export function briefLaneSelects(lanes: (keyof BriefRows)[]) {
  return lanes.map(lane => lane === "briefLive"
    ? `briefLive:${UPLOAD}(${COLUMNS},processing_lease_expires_at,${PIECES},${PROJECT}(id,name))`
    : `briefEnd:${UPLOAD}(${COLUMNS},last_error,${PIECES},${PROJECT}(id,name,${LATEST},${DRAFT}))`);
}

// A brief-only launch reserves no documents. Rules-only classification also skips
// scans, but reserves pieces and is already represented by the document lane.
export function briefProgressPages(pages: ReturnType<typeof analysisProgressPages>) {
  const live = pages.page<BriefRow>("briefLive", "updated_at");
  const end = pages.page<BriefRow>("briefEnd", "completed_at");
  const lanes = (["briefLive", "briefEnd"] as const).filter(key => key === "briefLive" ? live : end);

  function bound(request: Request, { tenantId, owner, cutoff }: Scope) {
    for (const lane of lanes) {
      request.eq(lane + ".tenant_id", tenantId);
      request.eq(lane + ".project.tenant_id", tenantId);
      if (owner) request.eq(lane + ".project.user_id", owner);
      request.eq(lane + ".project.is_archived", false);
      request.eq(lane + ".launch_read_scans", false);
      request.is(lane + ".pieces", null);
    }
    if (live) {
      request.in("briefLive.status", ["launch_queued", "launch_processing"]);
      live.bound(request, "briefLive");
    }
    if (end) {
      request.gt("briefEnd.completed_at", cutoff);
      // A newer launch supersedes an earlier failure even across history pages.
      const latest = { referencedTable: "briefEnd.project.latest" };
      request.not("briefEnd.project.latest.launch_read_scans", "is", null);
      request.order("created_at", { ...latest, ascending: false });
      request.order("id", { ...latest, ascending: false });
      request.limit(1, latest);
      end.bound(request, "briefEnd");
    }
  }

  async function read(supabase: ServerSupabaseClient, scope: Scope, marked?: BriefRows) {
    if (!lanes.length) return [];
    let rows = marked;
    if (!rows) {
      const request = supabase.from("tenants").select(["id", ...briefLaneSelects(lanes)].join(", ")).eq("id", scope.tenantId);
      bound(request, scope);
      const { data, error } = await request.maybeSingle();
      if (error) throw mapSupabaseError(error, "Impossible de lire le suivi des briefs.");
      rows = (data ?? {}) as BriefRows;
    }
    const active = live?.settle(rows.briefLive ?? []) ?? [];
    const recent = end?.settle(rows.briefEnd ?? []) ?? [];
    return [...active, ...recent.filter(row => row.project.latest?.[0]?.id === row.id)];
  }
  return { lanes, bound, read };
}

// The raw worker error can contain provider diagnostics or document content.
function interruptionReason(error: string | null | undefined) {
  switch (error) {
    case INTAKE_AI_COST_ABOVE_HOLD:
    case INTAKE_AI_LEGACY_BUDGET_STOP:
    case INTAKE_AI_BUDGET_STOP: return "Le budget disponible ne permet pas de poursuivre.";
    case "ai_connection_unavailable":
    case "connection_unavailable": return "La connexion à l’IA est indisponible.";
    case "payer_access_lost": return "L’auteur de la demande n’a plus accès en écriture au dossier.";
    case "Le traitement a épuisé ses reprises.": return "Les tentatives de reprise ont échoué.";
    case "Des pièces restent à valider.": return error;
    default: return "La synthèse a échoué sans motif précis.";
  }
}

export function briefProgressLine(row: BriefRow, now: number, completionKey: (...parts: string[]) => string): AnalysisProgressLine | null {
  const { project, status, completed_at: end } = row;
  const reading = status === "launch_processing" && Date.parse(row.processing_lease_expires_at ?? "") > now;
  const state = reading ? "reading" : end ? "finished" : "waiting";
  const failed = status === "failed";
  if (state === "finished" && (!end || (!failed &&
    (project.draft?.upload_id !== row.id || project.draft.status !== "a_confirmer")))) return null;
  return {
    id: BRIEF_PROGRESS_ID, kind: "dossier", state,
    status: state === "waiting" ? "Brief en attente de traitement" : state === "reading" ? "Synthèse du brief en cours"
      : failed ? "Analyse interrompue" : "Brief prêt à relire",
    detail: failed ? interruptionReason(row.last_error) : null,
    href: `/dashboard/affaires/${project.id}?view=dossier#brief`,
    updatedAt: new Date(end ?? row.updated_at).toISOString(),
    completionKeys: end ? [completionKey("brief", row.id, end)] : [],
  };
}
