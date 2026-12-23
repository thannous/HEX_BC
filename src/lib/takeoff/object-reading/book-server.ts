import "server-only";

import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows } from "@/lib/supabase/read-all";
import { readItemKey } from "@/lib/takeoff/bench/item-keys";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";
import { objectReadingError, objectReadingFailure, type ObjectReadingAccess } from "./access-server";
import { objectBookSchema, type ObjectBook } from "./contracts";
import { inSingular, OBJECT_KINDS } from "./kinds";

const READ_FAILURE = "Impossible de lire le carnet de l’affaire.";

export async function readStoredObjectBook({ context, project }: ObjectReadingAccess): Promise<ObjectBook | null> {
  const { data, error } = await context.supabase.from("takeoff_object_books").select("revision, kinds, masks")
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).maybeSingle();
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  return data && objectBookSchema.parse(data);
}

/** The postes of the current list: those that a removal or an updated DPGF took out are not in it. */
async function listedPostes({ context, project }: ObjectReadingAccess) {
  const { data: list, error } = await context.supabase.from("takeoff_list_revisions").select("id")
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).order("revision", { ascending: false }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  if (!list) return [];
  const entries = await readAllRows(() => context.supabase.from("takeoff_list_revision_entries").select("item_id, label, expected_unit", { count: "exact" })
    .eq("tenant_id", context.tenantId).eq("revision_id", list.id), { primaryKey: "item_id" });
  if (entries.error) throw mapSupabaseError(entries.error, READ_FAILURE);
  return entries.data ?? [];
}

/** The organ that a designation names, in the singular or not. */
const organOf = (label: string) => [label, inSingular(label)].map((designation) => readItemKey({ designation, unit: "u" }, { rooms: [] }))
  .flatMap((reading) => ("key" in reading && reading.key.organ) || []).at(0);

/** The affaire's book, or the usual kinds before its first saving: a kind takes a poste only when a single one names it. */
export async function readObjectBook(access: ObjectReadingAccess): Promise<ObjectBook> {
  const stored = await readStoredObjectBook(access);
  if (stored) return stored;
  const postes = (await listedPostes(access)).filter(({ expected_unit: unit }) => isTakeoffCountUnit(unit)).map(({ item_id: itemId, label }) => ({ itemId, organ: organOf(label) }));
  return { revision: 0, masks: [], kinds: OBJECT_KINDS.map(({ key, label, counts, excludes, enabled, organs }) => {
    const named = postes.filter(({ organ }) => organ && organs.includes(organ));
    return { key, label, counts, excludes, enabled, itemId: named.length === 1 ? named[0].itemId : null, examples: [] };
  }) };
}

/**
 * Saves the book over the revision seen; refused when it changed elsewhere since, or names a poste that is not in the
 * affaire's list. One that the book already had may have left the list since: the rest of the book is saved all the same.
 */
export async function saveObjectBook(access: ObjectReadingAccess, { revision, kinds, masks }: ObjectBook, before: ObjectBook | null): Promise<ObjectBook> {
  const { service, scope } = access, had = new Set(before?.kinds.map(({ itemId }) => itemId));
  const named = kinds.flatMap(({ itemId }) => (itemId && !had.has(itemId) ? [itemId] : []));
  if (named.length > 0) {
    const listed = new Set((await listedPostes(access)).map(({ item_id: itemId }) => itemId));
    if (named.some((itemId) => !listed.has(itemId))) throw objectReadingError("TAKEOFF_OBJECTS_POSTE_UNKNOWN");
  }
  const { data, error } = await service.rpc("save_takeoff_object_book", { p_tenant: scope.tenantId, p_project: scope.projectId, p_actor: scope.userId,
    p_expected_revision: revision, p_kinds: kinds, p_masks: masks });
  if (error) throw objectReadingFailure(error, "Impossible d’enregistrer le carnet.");
  return { revision: data, kinds, masks };
}
