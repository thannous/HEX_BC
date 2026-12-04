import "server-only";

import {
  itemTemplateAgentList, itemTemplateAgentPage, itemTemplateAgentSummary, parseItemTemplateAgentRef, type ItemTemplateAgentRef,
} from "@/lib/assistant/item-template-contract";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { conflict, internalError, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { readAllRows } from "@/lib/supabase/read-all";

import { assertTakeoffEnabled } from "./feature-flags";
import type { ItemListTemplateChoice } from "./item-list-template-contracts";
import { itemTemplateDefinitionSchema, ITEM_TEMPLATE_KEYS, type ItemTemplateDefinition } from "./item-template";
import { readPublishedItemTemplate } from "./item-template-server";
import { readPersonalItemTemplate } from "./personal-item-template-server";

type Context = Pick<AuthenticatedTenantContext, "supabase" | "tenantId" | "userId">;

/** The refusal of a template the member cannot name: unknown, another member's, or another company's, alike. */
export const ITEM_TEMPLATE_AGENT_NOT_FOUND = "Gabarit introuvable : nommez le gabarit de l’entreprise ou l’un des vôtres, tel que lister_gabarits le rend.";

/**
 * The templates the member's agent may read (TI-741), read with the member's own client: the company's published version
 * (`takeoff_item_template_versions`, readable by its members; the shipped definition before any publication) and the
 * member's own personal templates, filtered by owner and company on top of their policies. Every call checks the takeoff
 * module again.
 */
async function readTemplate(context: Context, ref: ItemTemplateAgentRef): Promise<{ version: number; definition: ItemTemplateDefinition }> {
  if (ref.kind === "company") {
    const { version, definition } = await readPublishedItemTemplate(context.supabase, context.tenantId, ref.key);
    return { version, definition };
  }
  const personal = await readPersonalItemTemplate(context, ref.id);
  if (!personal) throw notFound(ITEM_TEMPLATE_AGENT_NOT_FOUND);
  return { version: personal.revision, definition: personal.definition };
}

function refOf(value: string) {
  const ref = parseItemTemplateAgentRef(value);
  if (!ref) throw notFound(ITEM_TEMPLATE_AGENT_NOT_FOUND);
  return ref;
}

/** The company's template, then the member's own in title order (`itemTemplateAgentList`). */
export async function listItemTemplatesForAgent(context: Context) {
  await assertTakeoffEnabled(context.tenantId, { supabase: context.supabase });
  const [companies, personal] = await Promise.all([
    Promise.all(ITEM_TEMPLATE_KEYS.map(async (key) => {
      const { version, definition } = await readPublishedItemTemplate(context.supabase, context.tenantId, key);
      return itemTemplateAgentSummary({ kind: "company", key }, version, definition);
    })),
    readAllRows(() => context.supabase.from("takeoff_personal_item_templates").select("id, revision, definition", { count: "exact" })
      .eq("tenant_id", context.tenantId).eq("owner_id", context.userId)),
  ]);
  if (personal.error) throw mapSupabaseError(personal.error, "Impossible de charger vos gabarits.");
  const own = (personal.data ?? []).map((row) => {
    const parsed = itemTemplateDefinitionSchema.safeParse(row.definition);
    if (!parsed.success) throw internalError("La définition d’un de vos gabarits est illisible.");
    return itemTemplateAgentSummary({ kind: "personal", id: row.id }, row.revision, parsed.data);
  });
  return itemTemplateAgentList(companies, own);
}

/** One page of a template's items (`itemTemplateAgentPage`). */
export async function readItemTemplateForAgent(context: Context, input: { gabarit: string; offset?: number; version?: number }) {
  await assertTakeoffEnabled(context.tenantId, { supabase: context.supabase });
  const { gabarit, offset = 0, version: expectedVersion } = input;
  if (offset > 0 && expectedVersion === undefined) {
    throw conflict("Indiquez la version de la première page pour continuer la lecture.");
  }
  const ref = refOf(gabarit);
  const { version, definition } = await readTemplate(context, ref);
  if (expectedVersion !== undefined && expectedVersion !== version) {
    throw conflict("Le gabarit a changé de version. Recommencez sa lecture depuis le début.");
  }
  return itemTemplateAgentPage(ref, version, definition, offset);
}

/** The application a reference names, at the version the member may read now: what the affaire's preview is asked for. */
export async function itemTemplateChoiceForAgent(context: Context, value: string): Promise<ItemListTemplateChoice> {
  await assertTakeoffEnabled(context.tenantId, { supabase: context.supabase });
  const ref = refOf(value);
  const { version } = await readTemplate(context, ref);
  return ref.kind === "company"
    ? { kind: "company", template_key: ref.key, template_revision: version }
    : { kind: "personal", template_id: ref.id, template_revision: version };
}

/** Whether the member's own template `id` exists for this member in this company: the editor an agent may prepare items in. */
export async function ownsPersonalItemTemplate(context: Context, id: string) {
  await assertTakeoffEnabled(context.tenantId, { supabase: context.supabase });
  return (await readPersonalItemTemplate(context, id)) !== null;
}
