import "server-only";

import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows } from "@/lib/supabase/read-all";
import type { Json } from "@/types/database";
import { objectReadingError, objectReadingFailure, type ObjectReadingAccess } from "./access-server";
import { readStoredObjectBook, saveObjectBook } from "./book-server";
import { objectReadingRefusal, type ObjectBook } from "./contracts";
import { publicationOf, type ObjectPoste } from "./publish";
import { sheetGeometry, type ReadingSheet } from "./sheet-server";
import { READING_COLUMNS, readingFinds, type StoredReading, type StoredTile } from "./status";

/**
 * The finds of a reading, proposed on the postes of the affaire's present book. Free, and as often as one likes: what a
 * poste already has is never proposed again.
 */
type Server = Pick<ObjectReadingAccess, "service" | "scope">;
type Client = ObjectReadingAccess["context"]["supabase"];

const READ_FAILURE = "Impossible de lire cette lecture.";
const PUBLISH_FAILURE = "Impossible de proposer les repères.";
/** The marks or the book moved while the finds were compared: compared again, this many times in all. */
const TRIES = 3;

/** A reading of the affaire and its zones, as `client` may see them. */
export async function readStored(client: Client, { tenantId, projectId }: Pick<Server["scope"], "tenantId" | "projectId">, readingId: string): Promise<{ reading: StoredReading; tiles: StoredTile[] }> {
  const [reading, tiles] = await Promise.all([
    client.from("takeoff_object_readings").select(READING_COLUMNS).eq("tenant_id", tenantId).eq("project_id", projectId).eq("id", readingId).maybeSingle(),
    client.from("takeoff_object_reading_tiles").select("tile, frame, denominator, state, attempts, answer, unread_reason, cost_nano_usd, held_nano_usd")
      .eq("reading_id", readingId).order("tile"),
  ]);
  if (reading.error ?? tiles.error) throw mapSupabaseError((reading.error ?? tiles.error)!, READ_FAILURE);
  if (!reading.data) throw objectReadingError("TAKEOFF_OBJECTS_NOT_FOUND");
  return { reading: reading.data, tiles: tiles.data ?? [] };
}

/** Where the finds of a reading go, once it is known to be the affaire's. */
export async function readObjectPostes({ service }: Pick<Server, "service">, readingId: string) {
  const { data, error } = await service.rpc("read_takeoff_object_postes", { p_reading: readingId });
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  return data as unknown as ObjectPoste[];
}

/** `geometry`: the frame of the page, asked for only when the sheet never had a mark. `again`: « Proposer quand même ». */
export async function publishObjectReading({ service, scope }: Server, readingId: string,
  { geometry, again }: { geometry: (reading: StoredReading) => Promise<ReadingSheet["geometry"]>; again?: readonly string[] }) {
  let frame: Json | undefined;
  for (let tries = 0; tries < TRIES;) {
    // The marks first: a zone that arrives in between is published the next time, never compared with older marks.
    const postes = await readObjectPostes({ service }, readingId);
    const { reading, tiles } = await readStored(service, scope, readingId);
    const answers = publicationOf(readingFinds(reading, tiles, postes, again).compared, again);
    if (answers.length === 0) return;
    const { error } = await service.rpc("publish_takeoff_object_marks", { p_reading: readingId, p_actor: scope.userId, p_answers: answers, p_geometry: frame });
    if (!error) return;
    if (error.message === "TAKEOFF_MARKS_PAGE_GEOMETRY_REQUIRED" && !frame) frame = await geometry(reading) as unknown as Json;
    else if (["TAKEOFF_OBJECTS_MARKS_CHANGED", "TAKEOFF_OBJECTS_BOOK_CHANGED"].includes(objectReadingRefusal(error.message) ?? "")) tries += 1;
    else throw objectReadingFailure(error, PUBLISH_FAILURE);
  }
  throw objectReadingError("TAKEOFF_OBJECTS_MARKS_CHANGED");
}

/** The same for a person who asks, long after the sheet was drawn: its frame is read from the plan if need be. */
export const publishAsked = (access: ObjectReadingAccess, readingId: string, again?: readonly string[]) => publishObjectReading(access, readingId, { again,
  geometry: ({ plan_file_id: planFileId, plan_content_sha256: sha256, page }) => sheetGeometry(access, { planFileId, sha256, page }) });

const links = (book: ObjectBook | null) => new Map((book?.kinds ?? []).filter(({ enabled, itemId }) => enabled && itemId).map(({ key, itemId }) => [key, itemId]));

/**
 * Saves the book. When it links a kind to a poste, or to another one, what the sheets of the affaire already gave for it is
 * proposed there: the last reading that went to the end of each, and those stopped since. The book is saved whatever happens
 * to them: a reading says what it still has to propose.
 */
export async function changeObjectBook(access: ObjectReadingAccess, book: ObjectBook): Promise<ObjectBook> {
  const stored = await readStoredObjectBook(access), before = links(stored), saved = await saveObjectBook(access, book, stored);
  if ([...links(saved)].every(([key, itemId]) => before.get(key) === itemId)) return saved;
  const { context, project } = access;
  try {
    const { data, error } = await readAllRows(() => context.supabase.from("takeoff_object_readings").select("id, plan_content_sha256, page, state", { count: "exact" })
      .eq("tenant_id", context.tenantId).eq("project_id", project.id).neq("state", "reading").order("finished_at"));
    if (error) throw mapSupabaseError(error, READ_FAILURE);
    for (const ended of Map.groupBy(data ?? [], (one) => `${one.plan_content_sha256}:${one.page}`).values()) {
      for (const { id } of ended.slice(Math.max(0, ended.findLastIndex(({ state }) => state === "done")))) {
        await publishAsked(access, id).catch((error: unknown) => unpublished(id, error));
      }
    }
  } catch (error) {
    unpublished(null, error);
  }
  return saved;
}

export function unpublished(readingId: string | null, error: unknown) {
  console.error("takeoff.object_reading.unpublished", { readingId, message: error instanceof Error ? error.message.slice(0, 200) : "unknown" });
}
