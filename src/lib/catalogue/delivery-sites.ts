import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { forbidden, mapSupabaseError, notFound } from "@/lib/http/api-response";

/** A foreign key refused the deletion: 23503, or 23001 for ON DELETE RESTRICT from PostgreSQL 18 on. */
const STILL_REFERENCED = new Set(["23503", "23001"]);

/** Row policies let only an admin write a site, and answer another role with zero rows: refuse in plain words first. */
async function getSiteWriterClient() {
  const { supabase, tenantId, tenantRole } = await getAuthenticatedTenantContext();
  if (tenantRole !== "admin") {
    throw forbidden("Seul un administrateur peut supprimer, archiver ou restaurer un chantier.");
  }
  return { supabase, tenantId };
}

type SiteWriter = Awaited<ReturnType<typeof getSiteWriterClient>>;

async function setSiteActive({ supabase, tenantId }: SiteWriter, siteId: string, isActive: boolean) {
  const { data, error } = await supabase
    .from("delivery_sites")
    .update({ is_active: isActive })
    .eq("tenant_id", tenantId)
    .eq("id", siteId)
    .select("id");

  if (error) {
    throw mapSupabaseError(error, isActive ? "Impossible de restaurer le chantier." : "Impossible d'archiver le chantier.");
  }
  // A write that reached no row raises nothing: do not report success.
  if (!data?.length) throw notFound("Chantier introuvable.");
}

/**
 * Deletes a site no order names; archives it otherwise. The orders, drafts included, are never touched. The foreign
 * key decides, in the deletion itself: it also sees the orders the member cannot read and one created meanwhile,
 * which a count beforehand would miss.
 */
export async function deleteDeliverySite(siteId: string) {
  const writer = await getSiteWriterClient();
  const { data, error } = await writer.supabase
    .from("delivery_sites")
    .delete()
    .eq("tenant_id", writer.tenantId)
    .eq("id", siteId)
    .select("id");

  if (error && STILL_REFERENCED.has(error.code)) {
    await setSiteActive(writer, siteId, false);
    return { id: siteId, mode: "archived" as const };
  }
  if (error) throw mapSupabaseError(error, "Impossible de supprimer le chantier.");
  if (!data?.length) throw notFound("Chantier introuvable.");

  return { id: siteId, mode: "deleted" as const };
}

/** Only archives, whatever the orders: the member agreed to something they can undo. */
export async function archiveDeliverySite(siteId: string) {
  await setSiteActive(await getSiteWriterClient(), siteId, false);
  return { id: siteId, mode: "archived" as const };
}

export async function restoreDeliverySite(siteId: string) {
  await setSiteActive(await getSiteWriterClient(), siteId, true);
  return { id: siteId, mode: "restored" as const };
}
