import "server-only";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { hasSupplierReply, sellerDocument, workspaceSchema } from "@/lib/estimates/consultation/drafts";
import { canWriteEstimateWorkflows } from "@/lib/estimates/write-role";
import { forbidden, payloadTooLarge } from "@/lib/http/api-error";
import { resolveEmbeddedOne } from "@/lib/supabase/embedded";
import type { Entry } from "./contents";
import { picture } from "./templates";

// A workspace can itself weigh several MiB. Keep only the supplier-facing messages, never
// the whole workspace, private notes, offer prices, attachment references or mail tokens.
export async function draftEntries(ctx: AuthenticatedTenantContext, signal: AbortSignal) {
  if (!canWriteEstimateWorkflows(ctx.tenantRole)) throw forbidden("Consultations indisponibles.");
  const entries: Entry[] = [];
  let omitted = 0;
  let bytes = 0;
  const seen = new Set<string>();
  let total: number | null = null;
  do {
    signal.throwIfAborted();
    let query = ctx.supabase.from("supplier_consultation_workspaces").select(
      "version_id,project_id,workspace,estimate_projects!inner(id,name),estimate_versions!inner(project_id,version_number)",
      { count: "exact" },
    ).eq("tenant_id", ctx.tenantId).eq("user_id", ctx.userId)
      .eq("estimate_projects.tenant_id", ctx.tenantId).eq("estimate_projects.is_archived", false)
      .eq("estimate_versions.tenant_id", ctx.tenantId).eq("estimate_versions.status", "draft")
      .eq("estimate_versions.calc_engine_version", 3);
    if (!ctx.isTenantAdmin) query = query.eq("estimate_projects.user_id", ctx.userId);
    const { data, error, count } = await query.order("version_id").range(seen.size, seen.size + 2);
    if (error || !data || count === null || (total !== null && total !== count) ||
      (!data.length && count > seen.size)) throw new Error("Consultations incomplètes.");
    total = count;
    for (const row of data) {
      const project = resolveEmbeddedOne(row.estimate_projects);
      const version = resolveEmbeddedOne(row.estimate_versions);
      if (!project || !version || project.id !== row.project_id || version.project_id !== project.id ||
        seen.has(row.version_id)) throw new Error("Affaire incohérente.");
      seen.add(row.version_id);
      const work = workspaceSchema.parse(row.workspace);
      for (const [index, batch] of work.batches.entries()) {
        for (const recipient of batch.recipients) {
          if (recipient.requested || hasSupplierReply(recipient)) continue;
          const doc = sellerDocument(batch, recipient, "mail");
          if (!doc) { omitted++; continue; }
          const entry: Entry = {
            chapter: "drafts", title: project.name + " · " + recipient.supplier,
            detail: ["V" + version.version_number, batch.title || "Consultation " + (index + 1), "Brouillon"].join(" · "),
            blocks: [
              ...(doc.address ? [{ label: "Destinataire", text: doc.address }] : []),
              { label: "Objet", text: doc.subject }, { label: "Message", text: doc.parts.join("\n") },
            ],
            logo: doc.logo ? await picture(doc.logo) : undefined,
          };
          bytes += Buffer.byteLength(JSON.stringify(entry));
          if (bytes > 3_000_000 || entries.length >= 1000) throw payloadTooLarge("Trop de brouillons.");
          entries.push(entry);
        }
      }
    }
  } while (seen.size < total);
  if (seen.size !== total) throw new Error("Consultations modifiées.");
  return {
    entries: entries.sort((a, b) => a.title.localeCompare(b.title, "fr")),
    notice: omitted ? "Brouillons à corriger dans les affaires et exclus du document (" + omitted + ")." : undefined,
  };
}
