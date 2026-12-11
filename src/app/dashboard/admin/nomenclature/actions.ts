"use server";

import { revalidatePath } from "next/cache";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { namingInput } from "./model";

export async function saveNaming(input: unknown) {
  const parsed = namingInput.safeParse(input);
  if (!parsed.success) return { error: "Vérifiez le code émetteur et les codes courts." };
  const { supabase, tenantId, isTenantAdmin } = await getAuthenticatedContext();
  if (!isTenantAdmin || tenantId !== parsed.data.tenantId) return { error: "Entreprise ou droits modifiés. Rechargez la page." };
  const { revision, issuer, options, codes, amendments } = parsed.data;
  const { data, error } = await supabase.rpc("save_document_naming", {
    p_tenant_id: tenantId, p_revision: revision, p_issuer: issuer, p_options: options, p_codes: codes, p_amendments: amendments,
  });
  if (error?.message === "DOCUMENT_AMENDMENT_UNAVAILABLE") return { error: "Choisissez une affaire de la série DEV sans PDF publié." };
  if (error?.code === "23505") return { error: "Ce code est déjà attribué à une autre fiche de cette catégorie." };
  if (error?.code === "40001") return { error: "La nomenclature a changé. Rechargez la page avant de réessayer." };
  if (error || data == null) return { error: "Enregistrement impossible. Vérifiez les fiches et réessayez." };
  revalidatePath("/dashboard/admin/nomenclature");
  return { revision: data };
}
