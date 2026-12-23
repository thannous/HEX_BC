import "server-only";

import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows } from "@/lib/supabase/read-all";
import { readItemKey } from "@/lib/takeoff/bench/item-keys";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";
import { objectReadingFailure, type ObjectReadingAccess } from "./access-server";
import { objectBookSchema, type ObjectBook } from "./contracts";
import { OBJECT_KINDS } from "./kinds";

const READ_FAILURE = "Impossible de lire le carnet de l’affaire.";

export async function readStoredObjectBook({ context, project }: ObjectReadingAccess): Promise<ObjectBook | null> {
  const { data, error } = await context.supabase.from("takeoff_object_books").select("revision, kinds, masks")
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).maybeSingle();
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  return data && objectBookSchema.parse(data);
}

/** The counted postes of the current list, by the organ their designation names. */
async function countedPostes({ context, project }: ObjectReadingAccess) {
  const { data: list, error } = await context.supabase.from("takeoff_list_revisions").select("id")
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).order("revision", { ascending: false }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  if (!list) return [];
  const entries = await readAllRows(() => context.supabase.from("takeoff_list_revision_entries").select("item_id, label, expected_unit", { count: "exact" })
    .eq("tenant_id", context.tenantId).eq("revision_id", list.id), { primaryKey: "item_id" });
  if (entries.error) throw mapSupabaseError(entries.error, READ_FAILURE);
  return (entries.data ?? []).flatMap(({ item_id: itemId, label, expected_unit: unit }) => {
    if (!isTakeoffCountUnit(unit)) return [];
    const reading = readItemKey({ designation: label, unit: "u" }, { rooms: [] });
    return "key" in reading && reading.key.organ ? [{ itemId, organ: reading.key.organ }] : [];
  });
}

/** The affaire's book, or the usual kinds before its first saving: a kind takes a poste only when a single one names it. */
export async function readObjectBook(access: ObjectReadingAccess): Promise<ObjectBook> {
  const stored = await readStoredObjectBook(access);
  if (stored) return stored;
  const postes = await countedPostes(access);
  return { revision: 0, masks: [], kinds: OBJECT_KINDS.map(({ key, label, counts, excludes, enabled, organs }) => {
    const named = postes.filter(({ organ }) => organs.includes(organ));
    return { key, label, counts, excludes, enabled, itemId: named.length === 1 ? named[0].itemId : null, examples: [] };
  }) };
}

/** Saves the book over the revision seen; refused when it changed elsewhere since. */
export async function saveObjectBook({ service, scope }: ObjectReadingAccess, { revision, kinds, masks }: ObjectBook): Promise<ObjectBook> {
  const { data, error } = await service.rpc("save_takeoff_object_book", { p_tenant: scope.tenantId, p_project: scope.projectId, p_actor: scope.userId,
    p_expected_revision: revision, p_kinds: kinds, p_masks: masks });
  if (error) throw objectReadingFailure(error, "Impossible d’enregistrer le carnet.");
  return { revision: data, kinds, masks };
}
