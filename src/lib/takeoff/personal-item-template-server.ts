import "server-only";

import { z } from "zod";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { getFreshAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { conflict, internalError, mapSupabaseError, notFound, unprocessableEntity, type SupabaseErrorLike } from "@/lib/http/api-response";
import { readAllRows } from "@/lib/supabase/read-all";
import { assertTakeoffEnabled } from "./feature-flags";
import { findsTemplateSaveSchema } from "./finds-template";
import { itemTemplateDefinitionSchema, PERSONAL_ITEM_TEMPLATE_DELETE_MAX, type ItemTemplateDefinition, type ItemTemplateLine } from "./item-template";

type Context = Pick<AuthenticatedTenantContext, "supabase" | "tenantId" | "userId">;
const STALE_TEMPLATE = "TAKEOFF_PERSONAL_ITEM_TEMPLATE_STALE";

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
  if (error.message.includes(STALE_TEMPLATE)) {
    throw conflict("Ce gabarit a été modifié. Rechargez-le avant de réessayer.");
  }
  if (error.message.includes("TAKEOFF_ITEM_TEMPLATE_INVALID")) throw unprocessableEntity("Vérifiez les postes du gabarit.");
  throw mapSupabaseError(error, "Impossible d’enregistrer le gabarit personnel.");
}

const editTarget = z.object({ id: z.uuid(), revision: z.number().int().positive() }).strict();

async function personalWriteContext(expectedTenant: string, expectedViewer?: string) {
  const context = await getFreshAuthenticatedTenantContext();
  if (context.tenantId !== expectedTenant) throw conflict("L’entreprise active a changé. Rechargez la page.");
  if (expectedViewer !== undefined && expectedViewer !== `${context.tenantId}:${context.userId}`) {
    throw conflict("La session active a changé. Actualisez la page.");
  }
  await assertTakeoffEnabled(context.tenantId, { supabase: context.supabase });
  return context;
}

function parseDefinition(definition: unknown): ItemTemplateDefinition {
  const parsed = itemTemplateDefinitionSchema.safeParse(definition);
  if (!parsed.success) throw unprocessableEntity(parsed.error.issues[0]?.message ?? "Vérifiez les postes du gabarit.");
  return parsed.data;
}

async function updatePersonalItemTemplate({ supabase }: Context, target: z.infer<typeof editTarget>, definition: ItemTemplateDefinition) {
  return supabase.rpc("update_takeoff_personal_item_template", {
    p_id: target.id, p_expected_revision: target.revision, p_definition: definition,
  });
}

async function createPersonalItemTemplate({ supabase, tenantId }: Context, definition: ItemTemplateDefinition, creationIntent: unknown) {
  const { error } = await supabase.rpc("create_takeoff_personal_item_template", {
    p_tenant_id: tenantId, p_creation_intent: z.uuid().parse(creationIntent), p_definition: definition,
  });
  if (error) writeFailure(error);
}

export async function savePersonalItemTemplate(tenantId: string, target: unknown, definition: unknown, creationIntent: unknown) {
  const context = await personalWriteContext(tenantId);
  const identity = editTarget.nullable().parse(target);
  const parsed = parseDefinition(definition);
  if (!identity) return createPersonalItemTemplate(context, parsed, creationIntent);
  const { error } = await updatePersonalItemTemplate(context, identity, parsed);
  if (error) writeFailure(error);
}

async function findsTemplateContext(viewerKey: unknown) {
  const key = z.string().max(256).parse(viewerKey);
  return personalWriteContext(key.split(":")[0], key);
}

export async function listPersonalItemTemplatesForFinds(viewerKey: unknown) {
  return listPersonalItemTemplates(await findsTemplateContext(viewerKey));
}

const FIND_FAMILY = "Articles du Labo";

function recordedAppend(definition: ItemTemplateDefinition, prefix: string, lines: readonly ItemTemplateLine[]) {
  const byId = new Map(definition.families.flatMap(({ lines: existing }) => (
    existing.filter(({ id }) => id.startsWith(prefix)).map((line) => [line.id, line] as const)
  )));
  if (byId.size === 0) return "absent";
  return byId.size === lines.length && lines.every((line) => JSON.stringify(byId.get(line.id)) === JSON.stringify(line))
    ? "recorded" : "mismatch";
}

/** Only the explicitly edited, reusable article fields cross into a personal template. */
export async function saveFindsPersonalItemTemplate(viewerKey: unknown, request: unknown) {
  const context = await findsTemplateContext(viewerKey);
  const { intent, destination, articles } = findsTemplateSaveSchema.parse(request);
  // IDs are derived from the gesture, so repeating the same append can recognise its own prior write.
  const linePrefix = `article-${intent}-`;
  const lines: ItemTemplateLine[] = articles.map(({ label, unit, qualifiers }, index) => ({
    id: `${linePrefix}${index + 1}`, label, expectedUnit: unit, measurementBasis: null, qualifiers, synonyms: [],
  }));
  const family = { id: `articles-${intent}`, title: FIND_FAMILY, lines };
  if (destination.kind === "new") {
    await createPersonalItemTemplate(context, parseDefinition({ contract: 1, title: destination.title, families: [family] }), intent);
    return { title: destination.title, articleCount: lines.length };
  }

  const current = await readPersonalItemTemplate(context, destination.id);
  if (!current) throw notFound("Gabarit introuvable.");
  const { definition } = current;
  const append = recordedAppend(definition, linePrefix, lines);
  if (append === "recorded") return { title: definition.title, articleCount: lines.length };
  if (current.revision !== destination.revision || append === "mismatch") {
    throw conflict("Ce gabarit a été modifié. Rechargez la liste de vos gabarits avant de réessayer.");
  }
  const familyIndex = definition.families.findIndex((entry) => entry.title === FIND_FAMILY);
  const families = familyIndex < 0 ? [...definition.families, family] : definition.families.map((entry, index) => (
    index === familyIndex ? { ...entry, lines: [...entry.lines, ...lines] } : entry
  ));
  const { error } = await updatePersonalItemTemplate(context, destination, parseDefinition({ ...definition, families }));
  if (error?.message.includes(STALE_TEMPLATE)) {
    const updated = await readPersonalItemTemplate(context, destination.id);
    if (updated && recordedAppend(updated.definition, linePrefix, lines) === "recorded") {
      return { title: updated.definition.title, articleCount: lines.length };
    }
  }
  if (error) writeFailure(error);
  return { title: definition.title, articleCount: lines.length };
}

export async function deletePersonalItemTemplate(tenantId: string, target: unknown) {
  const { supabase } = await personalWriteContext(tenantId);
  const { id, revision } = editTarget.parse(target);
  const { error } = await supabase.rpc("delete_takeoff_personal_item_template", { p_id: id, p_expected_revision: revision });
  if (error) writeFailure(error);
}

const bulkTargets = z.array(editTarget).min(1).max(PERSONAL_ITEM_TEMPLATE_DELETE_MAX);

/**
 * Deletes the member's selected templates one by one through the same RPC as a single deletion. A template already gone
 * counts as deleted; one changed since the list was read is kept and reported. Any other failure stops the run: what was
 * already deleted stays deleted, and the caller reloads the list to show it.
 */
export async function deletePersonalItemTemplates(tenantId: string, targets: unknown) {
  const parsed = bulkTargets.parse(targets);
  if (new Set(parsed.map(({ id }) => id)).size !== parsed.length) {
    throw unprocessableEntity("Un gabarit figure plusieurs fois dans la sélection. Rechargez la page.");
  }
  const { supabase } = await personalWriteContext(tenantId);
  const deleted: string[] = [];
  const stale: string[] = [];
  for (const { id, revision } of parsed) {
    const { error } = await supabase.rpc("delete_takeoff_personal_item_template", { p_id: id, p_expected_revision: revision });
    if (!error || error.message.includes("TAKEOFF_PERSONAL_ITEM_TEMPLATE_NOT_FOUND")) deleted.push(id);
    else if (error.message.includes(STALE_TEMPLATE)) stale.push(id);
    else writeFailure(error);
  }
  return { deleted, stale };
}
