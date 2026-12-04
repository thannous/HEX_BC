import "server-only";

import { z } from "zod";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { getFreshAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { conflict, internalError, mapSupabaseError, notFound, unprocessableEntity, type SupabaseErrorLike } from "@/lib/http/api-response";
import { readAllRows } from "@/lib/supabase/read-all";
import { assertTakeoffEnabled } from "./feature-flags";
import { itemTemplateDefinitionSchema } from "./item-template";

type Context = Pick<AuthenticatedTenantContext, "supabase" | "tenantId" | "userId">;

export async function listPersonalItemTemplates({ supabase, tenantId, userId }: Context) {
  const { data, error } = await readAllRows(() => supabase.from("takeoff_personal_item_templates")
    .select("id, revision, title:definition->>title", { count: "exact" })
    .eq("tenant_id", tenantId).eq("owner_id", userId));
  if (error) throw mapSupabaseError(error, "Impossible de charger vos gabarits.");
  return (data ?? []).map(row => ({ id: row.id, revision: row.revision, title: String(row.title) }))
    .sort((a, b) => a.title.localeCompare(b.title, "fr") || a.id.localeCompare(b.id));
}

export async function readPersonalItemTemplate({ supabase, tenantId, userId }: Context, id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  const { data, error } = await supabase.from("takeoff_personal_item_templates").select("id, revision, definition")
    .eq("tenant_id", tenantId).eq("owner_id", userId).eq("id", id).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de lire ce gabarit.");
  if (!data) return null;
  const parsed = itemTemplateDefinitionSchema.safeParse(data.definition);
  if (!parsed.success) throw internalError("La définition du gabarit est illisible.");
  return { id: data.id, revision: data.revision, definition: parsed.data };
}

function writeFailure(error: SupabaseErrorLike): never {
  if (error.message.includes("TAKEOFF_PERSONAL_ITEM_TEMPLATE_CREATION_CONFLICT")) {
    throw conflict("Cette création a déjà été enregistrée avec un autre contenu. Retrouvez vos gabarits dans la liste.");
  }
  if (error.message.includes("TAKEOFF_PERSONAL_ITEM_TEMPLATE_FORBIDDEN")) throw conflict("L’entreprise active a changé. Rechargez la page.");
  if (error.message.includes("TAKEOFF_PERSONAL_ITEM_TEMPLATE_NOT_FOUND")) throw notFound("Gabarit introuvable.");
  if (error.message.includes("TAKEOFF_PERSONAL_ITEM_TEMPLATE_STALE")) {
    throw conflict("Ce gabarit a été modifié. Rechargez-le avant de réessayer.");
  }
  if (error.message.includes("TAKEOFF_ITEM_TEMPLATE_INVALID")) throw unprocessableEntity("Vérifiez les postes du gabarit.");
  throw mapSupabaseError(error, "Impossible d’enregistrer le gabarit personnel.");
}

const editTarget = z.object({ id: z.uuid(), revision: z.number().int().positive() }).strict();

async function personalWriteContext(expectedTenant: string) {
  const context = await getFreshAuthenticatedTenantContext();
  if (context.tenantId !== expectedTenant) throw conflict("L’entreprise active a changé. Rechargez la page.");
  await assertTakeoffEnabled(context.tenantId, { supabase: context.supabase });
  return context;
}

export async function savePersonalItemTemplate(tenantId: string, target: unknown, definition: unknown, creationIntent: unknown) {
  const { supabase } = await personalWriteContext(tenantId);
  const identity = editTarget.nullable().parse(target);
  const parsed = itemTemplateDefinitionSchema.safeParse(definition);
  if (!parsed.success) throw unprocessableEntity(parsed.error.issues[0]?.message ?? "Vérifiez les postes du gabarit.");
  const value = parsed.data;
  if (identity) {
    const { error } = await supabase.rpc("update_takeoff_personal_item_template", {
      p_id: identity.id, p_expected_revision: identity.revision, p_definition: value,
    });
    if (error) writeFailure(error);
  } else {
    const intent = z.uuid().parse(creationIntent);
    const { error } = await supabase.rpc("create_takeoff_personal_item_template", {
      p_tenant_id: tenantId, p_creation_intent: intent, p_definition: value,
    });
    if (error) writeFailure(error);
  }
}

export async function deletePersonalItemTemplate(tenantId: string, target: unknown) {
  const { supabase } = await personalWriteContext(tenantId);
  const { id, revision } = editTarget.parse(target);
  const { error } = await supabase.rpc("delete_takeoff_personal_item_template", { p_id: id, p_expected_revision: revision });
  if (error) writeFailure(error);
}
