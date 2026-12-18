"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { offerTextFor } from "@/lib/estimates/document-copy";
import { loadOfferCompany } from "@/lib/estimates/offer-company-server";
import { fields, readTermsSettings } from "./settings";

const inputSchema = z.object({
  tenantId: z.guid(),
  revision: z.string().max(100).nullable(),
  body: z.string().trim().min(1).max(12000),
  action: z.enum(["preview", "activate"]),
  confirmed: z.boolean(),
}).strict();

const conflict = "Les CGV ont changé. Copiez vos modifications et rechargez la page avant de les reprendre.";
const forbidden = "Votre entreprise ou vos droits ont changé. Rechargez la page.";

/** Validate and render again before writing, even if the client skips the preview. */
export async function prepareCompanyTerms(input: unknown) {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { error: "Renseignez les conditions de vente (12 000 caractères maximum)." };
  const { tenantId, revision, action, confirmed } = parsed.data;
  const context = await getAuthenticatedContext();
  const { supabase, userId, isTenantAdmin } = context;
  const activate = action === "activate";
  if (context.tenantId !== tenantId || (activate && !isTenantAdmin)) return { error: forbidden };
  if (activate && !confirmed) return { error: "Confirmez la validation du texte par votre entreprise." };

  const settings = await readTermsSettings(context);
  if (!settings) return { error: "Impossible de lire les CGV de votre entreprise." };
  const { current, templateA } = settings;
  if (revision !== (current?.updated_at ?? null)) return { error: conflict };
  const body = parsed.data.body.replace(/\r\n?/g, "\n");
  if (!isTenantAdmin && (!current?.is_active || current.body.trim().replace(/\r\n?/g, "\n") !== body)) {
    return { error: forbidden };
  }
  // Reject unsupported characters instead of silently dropping them in Helvetica.
  if (/[^\n\u0020-\u007E\u00A0-\u00FFŒœŸ€•…‘’“”–—\u202F]/u.test(offerTextFor(templateA)(body))) {
    return { error: "Le texte contient un caractère que le PDF ne peut pas afficher. Vérifiez les symboles et les tabulations." };
  }
  const changed = !current?.is_active || current.body.trim().replace(/\r\n?/g, "\n") !== body;
  if (activate && !changed) return { error: "Cette version est déjà active." };
  const version = (current?.version ?? 0) + (changed ? 1 : 0);
  const title = current?.title ?? "Conditions générales de vente";
  const reviewedAt = !changed && current ? current.legal_reviewed_at : new Date().toISOString();
  const label = "Version des conditions : " + version + " du " +
    new Date(reviewedAt).toLocaleDateString("fr-FR", { timeZone: "UTC" });
  const { renderTermsPreview, EstimateSheetOverflow } =
    await import("@/components/estimate-document/CommercialEstimateDocument");
  try {
    const company = await loadOfferCompany(context);
    const bytes = await renderTermsPreview({ title, body, templateA, company, label });
    if (!activate) return { pdf: bytes.toString("base64") };
  } catch (error) {
    return { error: error instanceof EstimateSheetOverflow
      ? "Les CGV dépassent une page A4. Raccourcissez le texte avant de l'activer."
      : "Impossible de préparer la page A4. Vérifiez le texte et les coordonnées de l'entreprise." };
  }

  const values = {
    tenant_id: tenantId, title, body, version, is_active: true,
    policy: templateA ? ("required" as const) : (current?.policy ?? "optional"),
    legal_reviewed_at: reviewedAt, legal_reviewed_by: userId,
  };
  // One slot per company. The unique key arbitrates two first inserts, and
  // compare-and-swap protects subsequent edits. No service role or upsert.
  const table = supabase.from("estimate_terms_templates");
  const mutation = current
    ? table.update(values).eq("tenant_id", tenantId).eq("id", current.id)
        .eq("version", current.version).eq("updated_at", current.updated_at)
    : table.insert(values);
  const { data, error } = await mutation.select(fields).maybeSingle();
  if (error?.code === "23505" || (!error && !data)) return { error: conflict };
  if (error || !data) return { error: "Impossible d'activer les CGV. Vérifiez vos droits et réessayez." };
  revalidatePath("/dashboard/profile/cgv");
  return { saved: data };
}
