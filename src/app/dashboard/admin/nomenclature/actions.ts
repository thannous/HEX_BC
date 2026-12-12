"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { codePattern, codeSuggestions, defaultRules, namingInput, storedNaming, type Entity } from "./model";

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
  if (error?.message === "DOCUMENT_CODE_TOO_LONG") return { error: "Un code dépasse la longueur maximale configurée." };
  if (error?.code === "23505") return { error: "Ce code est déjà attribué à une autre fiche de cette catégorie. Rechargez la page pour actualiser les suggestions." };
  if (error?.code === "40001") return { error: "La nomenclature a changé. Rechargez la page avant de réessayer." };
  if (error || data == null) return { error: "Enregistrement impossible. Vérifiez les fiches et réessayez." };
  revalidatePath("/dashboard/admin/nomenclature");
  return { revision: data };
}


// Same read permission as the nomenclature page. A preview never reserves a code.
export async function previewCreationCode(kind: Entity["kind"], name: string, reference?: string) {
  if (!["supplier", "project", "customer"].includes(kind) || typeof name !== "string" || name.length > 500) return null;
  if (reference !== undefined && (typeof reference !== "string" || reference.length > 500 || kind !== "project")) return null;
  if (!name.trim() && !reference?.trim()) return null;
  const { supabase, tenantId, isTenantAdmin } = await getAuthenticatedContext();
  if (!isTenantAdmin) return null;
  const result = await supabase.rpc("read_document_naming", { p_tenant_id: tenantId });
  const naming = storedNaming.safeParse(result.data);
  if (!naming.success || !naming.data.issuer) return null;
  const rules = naming.data.options?.codeRules ?? { ...defaultRules, automatic: false };
  const { suggestions } = codeSuggestions([{ id: "new", name, kind, reference }], kind, naming.data.codes, rules);
  const code = suggestions.get(kind + ":new");
  return code ? { code, automatic: rules.automatic } : null;
}

const category = z.enum(["supplier", "customer", "project"]);

export async function readNamingSettings(tenantId: string) {
  const context = await getAuthenticatedContext();
  if (!context.isTenantAdmin || tenantId !== context.tenantId) return null;
  const result = await context.supabase.rpc("read_document_naming", { p_tenant_id: tenantId });
  const naming = storedNaming.parse(result.data);
  if (!naming.issuer || !naming.options) return null;
  return { tenantId, revision: naming.revision, issuer: naming.issuer, options: naming.options,
    amendments: naming.amendments, codes: naming.codes };
}

export async function readCategoryCodes(tenantId: string, kind: Entity["kind"]) {
  if (!category.safeParse(kind).success) return null;
  const naming = await readNamingSettings(tenantId);
  if (!naming) return null;
  return {
    revision: naming.revision,
    rules: naming.options?.codeRules ?? { ...defaultRules, automatic: false },
    codes: Object.fromEntries(Object.entries(naming.codes).filter(([key]) => key.startsWith(kind + ":"))),
  };
}

const sheetEdit = z.object({
  tenantId: z.guid(), kind: category, id: z.guid(), revision: z.number().int().positive(),
  code: z.union([z.literal(""), z.string().trim().toUpperCase().max(10).regex(codePattern).refine(code => code !== "FG")]),
}).strict();

export async function saveSheetCode(input: unknown) {
  const parsed = sheetEdit.safeParse(input);
  if (!parsed.success) return { error: "Vérifiez la fiche et le code." };
  const { tenantId, kind, id, revision, code } = parsed.data;
  const context = await getAuthenticatedContext();
  if (!context.isTenantAdmin || context.tenantId !== tenantId) return { error: "Entreprise ou droits modifiés." };
  // The SQL codeOnly branch rejects batches and never writes issuer, options or amendments.
  const { data, error } = await context.supabase.rpc("save_document_naming", {
    p_tenant_id: tenantId, p_revision: revision, p_issuer: "", p_options: { codeOnly: true },
    p_codes: { [kind + ":" + id]: code },
  });
  if (error?.code === "40001") return { error: "La nomenclature a changé. Annulez la saisie pour retrouver le code actuel." };
  if (error?.code === "23505") return { error: "Ce code est déjà attribué dans cette catégorie." };
  if (error || data == null) return { error: "Enregistrement impossible. Vérifiez le code et la fiche." };
  revalidatePath("/dashboard/admin/nomenclature");
  return { revision: data };
}
