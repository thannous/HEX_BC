import { z } from "zod";

import { readTakeoffEnvelope } from "./client-http";

/**
 * Whether « Mesurer une pièce » is offered in the workshop on a page of a reading, as the poste's screen learns it for
 * its shortcut there. The workshop offers the tool on a page whose surface sheet is retained, editable by the member and
 * at a usable scale; only the reading's vector pages say so (GET /api/takeoff/jobs/{jobId}/vector-pages, the read the
 * workshop itself makes on arrival), so the poste reads them once per reading and keeps of each page what the tool asks.
 */
const roomToolPagesSchema = z.object({
  pages: z.array(z.object({
    plan_file_id: z.string().nullable(),
    source_page: z.number(),
    surface_sheet: z.object({ retained: z.boolean(), can_edit: z.boolean(), scale_usable: z.boolean() }).optional(),
  })),
});

export type RoomToolPage = z.infer<typeof roomToolPagesSchema>["pages"][number];

export async function fetchRoomToolPages(jobId: string): Promise<RoomToolPage[]> {
  const read = await readTakeoffEnvelope(`/api/takeoff/jobs/${encodeURIComponent(jobId)}/vector-pages`, { cache: "no-store" },
    roomToolPagesSchema, "La lecture vectorielle de ce métré n’a pas pu être chargée.");
  return read.pages;
}

/** The one vector page of the copy and page shown takes a room: the workshop shows that page alone, or none. */
export function roomToolOffered(pages: readonly RoomToolPage[] | undefined, planFileId: string | null | undefined, page: number): boolean {
  if (!pages || !planFileId) return false;
  const shown = pages.filter((entry) => entry.plan_file_id === planFileId && entry.source_page === page);
  const sheet = shown.length === 1 ? shown[0]!.surface_sheet : undefined;
  return Boolean(sheet?.retained && sheet.can_edit && sheet.scale_usable);
}
