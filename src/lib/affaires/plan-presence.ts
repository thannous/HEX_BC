import type { SupabaseClient } from "@supabase/supabase-js";

import { AFFAIRE_INTAKE_BUCKET } from "@/lib/affaires/intake";
import { internalError, mapSupabaseError } from "@/lib/http/api-response";
import { PLAN_FILES_BUCKET } from "@/lib/storage/buckets";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import type { Database } from "@/types/database";

export type StandalonePlanRow = {
  id: string;
  file_path: string;
  file_size_bytes: number;
  metadata: Record<string, unknown> | null;
  plan_sets: { project_id: string };
};

const STANDALONE_PLAN_SELECT = "id, file_path, file_size_bytes, metadata, plan_sets!inner(project_id)";

/**
 * The plan files of a portfolio in one read per chunk of affaires, for hasStoredStandalonePlan's `rows`.
 * An affaire without plan files is absent from the result.
 */
export async function readStandalonePlanRowsByProject(input: {
  supabase: SupabaseClient<Database>;
  tenantId: string;
  projectIds: readonly string[];
}) {
  const { data, error } = await readAllRowsInChunks(input.projectIds, (projectIds) => input.supabase
    .from("plan_files")
    .select(STANDALONE_PLAN_SELECT as never, { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .in("plan_sets.project_id", projectIds) as never);
  if (error) throw mapSupabaseError(error as never, "Impossible de vérifier les plans des affaires.");

  const rowsByProjectId = new Map<string, StandalonePlanRow[]>();
  for (const row of (data ?? []) as unknown as StandalonePlanRow[]) {
    rowsByProjectId.set(row.plan_sets.project_id, [...(rowsByProjectId.get(row.plan_sets.project_id) ?? []), row]);
  }
  return rowsByProjectId;
}

const STORED_OBJECT_SIZES_RPC = "stored_object_sizes";
// One request per chunk of names: a JSON body, far below PostgREST's limits.
const STORED_OBJECT_SIZES_CHUNK = 200;
// Names that Storage's `object/info/<bucket>/<name>` URL carries unchanged (measured on a local stack, 01/12/2026):
// ASCII letters and digits, space and `_!*()$@=,;:+&'.-`, in non-empty segments that are not `.` or `..`, with no
// trailing space. The URL rewrites any other name (percent sequences, `#`, `?`, non-ASCII, a leading `/`), so
// `info` looks up another key than the stored one: such a name keeps its own `info` call to keep its answer.
const INFO_TRANSPARENT_NAME = /^[A-Za-z0-9 _!*()$@=,;:+&'.-]+(?:\/[A-Za-z0-9 _!*()$@=,;:+&'.-]+)*$/;
const isInfoTransparentName = (name: string) => INFO_TRANSPARENT_NAME.test(name) && !name.endsWith(" ")
  && !name.split("/").some((segment) => segment === "." || segment === "..");

/**
 * The size Storage `info` reports for each name of `bucket` this client may read; a name without an entry is
 * absent for it. One database read per chunk of names through `stored_object_sizes`, which reads the current
 * storage.objects row as this client's role, as `info` does; `info` itself, one call per name, until that function
 * is deployed (PGRST202) and for a name its URL would rewrite.
 */
async function readStoredObjectSizes(supabase: SupabaseClient<Database>, bucket: string, names: readonly string[],
  failureMessage: string) {
  const sizes = new Map<string, number | null>();
  const unique = [...new Set(names)];
  const viaInfo = unique.filter((name) => !isInfoTransparentName(name));
  const batched = unique.filter(isInfoTransparentName);
  for (let start = 0; start < batched.length; start += STORED_OBJECT_SIZES_CHUNK) {
    const chunk = batched.slice(start, start + STORED_OBJECT_SIZES_CHUNK);
    const { data, error } = await supabase.rpc(STORED_OBJECT_SIZES_RPC, { p_bucket: bucket, p_names: chunk });
    if (error?.code === "PGRST202") {
      viaInfo.push(...batched.slice(start));
      break;
    }
    if (error) throw internalError(failureMessage, error);
    for (const row of data ?? []) {
      if (chunk.includes(row.name)) sizes.set(row.name, row.size === null ? null : Number(row.size));
    }
  }
  for (const name of viaInfo) {
    const { data: object, error } = await supabase.storage.from(bucket).info(name);
    if (error) {
      const status = Number(error.statusCode ?? error.status);
      if (status === 400 || status === 404) continue;
      throw internalError(failureMessage, error);
    }
    if (object) sizes.set(name, object.size ?? null);
  }
  return sizes;
}

/** Intake-sourced plans are accounted for by their live intake document instead. */
export async function hasStoredStandalonePlan(input: {
  supabase: SupabaseClient<Database>;
  projectId: string;
  tenantId: string;
  /** This affaire's plan files when a portfolio read already holds them; read here otherwise. */
  rows?: readonly Pick<StandalonePlanRow, "file_path" | "file_size_bytes" | "metadata">[];
}) {
  let rows = input.rows;
  if (!rows) {
    const { data, error } = await readAllRows(() => input.supabase
      .from("plan_files")
      .select(STANDALONE_PLAN_SELECT as never, { count: "exact" })
      .eq("tenant_id", input.tenantId)
      .eq("plan_sets.project_id", input.projectId));
    if (error) throw mapSupabaseError(error, "Impossible de vérifier les plans de l'affaire.");
    rows = (data ?? []) as unknown as StandalonePlanRow[];
  }

  const candidates = rows.filter((row) => row.metadata?.source !== "affaire-intake"
    && row.metadata?.intake_cleanup_pending !== true && row.file_size_bytes > 0);
  if (candidates.length === 0) return false;
  const sizes = await readStoredObjectSizes(input.supabase, PLAN_FILES_BUCKET, candidates.map((row) => row.file_path),
    "Impossible de vérifier le stockage des plans.");
  return candidates.some((row) => sizes.get(row.file_path) === row.file_size_bytes);
}

type IntakePlanDocument = { id?: string; storage_path: string | null; size_bytes: number;
  source_provider?: string | null; drive_file_id?: string | null; plan_copy_generation?: string | null };
type DriveWorkingCopy = { file_path: string; file_size_bytes: number; metadata: Record<string, unknown> | null };

/** A Drive plan has no stored bytes in the dossier: it counts through its complete métré working copy, in this affaire. */
async function hasDrivePlanWorkingCopy(supabase: SupabaseClient<Database>, projectId: string, documents: IntakePlanDocument[]) {
  const linked = documents.filter((document) => document.id && document.drive_file_id && document.plan_copy_generation);
  if (linked.length === 0) return false;
  const { data, error } = await supabase.from("plan_files")
    .select("file_path, file_size_bytes, metadata, plan_sets!inner(project_id)" as never)
    .eq("plan_sets.project_id", projectId)
    .contains("metadata", { source: "affaire-intake" } as never)
    .in("metadata->>intake_document_id" as never, linked.map((document) => document.id!) as never);
  if (error) throw mapSupabaseError(error, "Impossible de vérifier la copie de travail du plan Drive.");
  // The working copy of the document's current generation, as `contains` matched it per document before.
  const copies = ((data ?? []) as unknown as DriveWorkingCopy[]).filter((row) => row.metadata?.intake_cleanup_pending !== true
    && row.file_size_bytes > 0 && linked.some((document) => row.metadata?.source === "affaire-intake"
      && row.metadata?.intake_document_id === document.id && row.metadata?.intake_drive_file_id === document.drive_file_id
      && row.metadata?.intake_generation === document.plan_copy_generation));
  if (copies.length === 0) return false;
  const sizes = await readStoredObjectSizes(supabase, PLAN_FILES_BUCKET, copies.map((row) => row.file_path),
    "Impossible de vérifier le stockage des plans.");
  return copies.some((row) => sizes.get(row.file_path) === row.file_size_bytes);
}

/** Verify the bytes behind a classified intake plan before counting it. */
export async function hasStoredIntakePlan(input: {
  supabase: SupabaseClient<Database>;
  /**
   * Reads Drive working copies across takeoff RLS once affaire access has been checked, so
   * a reader of the dossier without takeoff rights gets the same presence boolean.
   */
  serverClient: () => SupabaseClient<Database>;
  projectId: string;
  documents: IntakePlanDocument[];
}) {
  const isDriveLink = (document: IntakePlanDocument) => document.source_provider === "google_drive" && !document.storage_path;
  const stored = input.documents.filter((document) => !isDriveLink(document) && document.storage_path && document.size_bytes > 0);
  if (stored.length > 0) {
    const sizes = await readStoredObjectSizes(input.supabase, AFFAIRE_INTAKE_BUCKET, stored.map((document) => document.storage_path!),
      "Impossible de vérifier le stockage des plans du dossier.");
    if (stored.some((document) => sizes.get(document.storage_path!) === document.size_bytes)) return true;
  }
  const drive = input.documents.filter(isDriveLink);
  return drive.length > 0 && hasDrivePlanWorkingCopy(input.serverClient(), input.projectId, drive);
}
