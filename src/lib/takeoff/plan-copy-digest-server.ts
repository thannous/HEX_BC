import "server-only";
import { createHash } from "node:crypto";

import type { Database } from "@/types/database";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { PLAN_FILES_BUCKET } from "@/lib/storage/buckets";
import { buildPlanFileStoragePath, sanitizePlanPdfFilename } from "@/lib/takeoff/plan-file-display-name";
import { PLAN_FILE_MAX_SIZE_BYTES } from "@/lib/takeoff/plans";

type VisibleFile = Pick<Database["public"]["Tables"]["plan_files"]["Row"], "id" | "plan_set_id" | "file_path" | "file_name" | "file_size_bytes">;
type ReaderContext = Pick<AuthenticatedTenantContext, "supabase" | "tenantId">;

function downloadCopy(context: ReaderContext, file: VisibleFile) {
  if (file.file_size_bytes <= 0 || file.file_size_bytes > PLAN_FILE_MAX_SIZE_BYTES ||
      file.file_path !== buildPlanFileStoragePath({ tenantId: context.tenantId, setId: file.plan_set_id,
        fileId: file.id, fileName: sanitizePlanPdfFilename(file.file_name) })) return null;
  return context.supabase.storage.from(PLAN_FILES_BUCKET).download(file.file_path);
}

/** The stored bytes of a plan copy the member may read, at its own path and recorded size; null otherwise. */
export async function readPlanCopyBytes(context: ReaderContext, file: VisibleFile) {
  const request = downloadCopy(context, file);
  if (!request) return null;
  const { data, error } = await request;
  if (error || !data || data.size !== file.file_size_bytes) return null;
  return new Uint8Array(await data.arrayBuffer());
}

/** Always attest the bytes currently visible to this member, even if a copy
 * with the same ID, path and length was checked earlier. Keep only one chunk. */
export async function readPlanCopyDigest(context: AuthenticatedTenantContext, file: VisibleFile) {
  const request = downloadCopy(context, file);
  if (!request) return null;
  const { data, error } = await request.asStream();
  if (error || !data) return null;
  const reader = (data as ReadableStream<Uint8Array>).getReader();
  const hash = createHash("sha256");
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return size === file.file_size_bytes ? hash.digest("hex") : null;
      size += value.byteLength;
      if (size > file.file_size_bytes) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      hash.update(value);
    }
  } finally {
    reader.releaseLock();
  }
}
