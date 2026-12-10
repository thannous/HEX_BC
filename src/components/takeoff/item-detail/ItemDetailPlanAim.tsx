"use client";

import { useEffect, useRef } from "react";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import type { ItemDetailObservation } from "@/lib/takeoff/item-detail";
import { countMarkBringBox } from "@/lib/takeoff/count-marks-view";
import { unionBoxes, vectorGeometryBox, type PlanBox } from "@/lib/takeoff/plan-bring";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";
import { z } from "zod";

import type { ItemDetailPlan } from "./ItemDetailPlanPane";

/**
 * What a click in the detail's lists aims the plan at (an observation, a post's first located observation), brought into
 * view on its page by the shared rule (plan-bring.ts) and outlined for a moment:
 * - a vector observation (its attested geometry, `vectorItemId`, or the analysis line of a vector reading): the box of
 *   that geometry on its page, read from the reading's vector pages;
 * - an observation counted in pieces: the box of the marks of its page whose proposal came from it;
 * - anything else (no geometry, no mark): nothing more than the page, turned by the caller.
 * An aim is read once, when its page is drawn (and its marks read): a later reload brings nothing.
 */

/**
 * `observationId` null: the first observation of the page shown that can be located (a post opened from the list), on
 * the page the detail opens for it. `itemId`: the item whose observations are aimed at; `at`: when it was asked (a move
 * of the member's own since then cancels it).
 */
export type ItemDetailPlanAimRequest = { serial: number; itemId: string; page: number | null; observationId: string | null; at: number;
  /** The document shown when it was asked (planDocument), when the aim is for it: another plan or reading drops it. */
  document?: string | null };

/** The identity of the document shown: its reading and its plan file. A box read for one is never applied to another. */
export const planDocument = (jobId: string | null | undefined, planFileId: string | null | undefined) =>
  jobId && planFileId ? `${jobId.toLowerCase()}:${planFileId.toLowerCase()}` : null;
/**
 * An aim left unanswered (its post without location, its geometry slow to read) expires AIM_LIFE_MS after its page is
 * drawn: a heavy sheet that takes seconds to draw still gets its aim. One whose page is never drawn is dropped after
 * AIM_WAIT_MS, so a page the member comes back to later is not moved under them.
 */
const AIM_LIFE_MS = 5_000;
const AIM_WAIT_MS = 60_000;

// What an aim reads of a job's vector pages (GET /api/takeoff/jobs/{jobId}/vector-pages, read-contracts.ts): where a
// geometry lies, nothing more, read page by page and item by item: one odd item disables none of the others.
const finite = z.number().finite();
const pageSchema = z.object({
  /** The job's vector page (« Couleur du réseau » reads and keeps its correspondences by it). */
  id: z.string().optional(),
  plan_file_id: z.string().nullable(),
  source_page: z.number().int(),
  reading: z.object({
    size_pt: z.tuple([finite, finite]),
    scale: z.object({ status: z.string(), denominator: finite.nullable(), reason: z.string().nullable(),
      calibration: z.object({ denominator: finite }).nullable().optional(), zones: z.array(z.object({ denominator: finite })).optional() }),
  }),
  items: z.array(z.unknown()),
});
// With what « Retenir cette longueur » checks of the line as it now is (VectorLengthRetain): its label, whether it is
// excluded, its quantity, its doubts.
const itemSchema = z.object({ takeoff_item_id: z.string(), dxf_label: z.string().optional(), is_excluded: z.boolean().optional(),
  pipe_trace_excluded: z.literal(true).optional(), current_quantity: z.object({ quantity: finite, unit: z.string() }).optional(),
  confidence_doubts: z.array(z.string()).optional(), geometry: z.object({
    segments_m: z.array(z.tuple([finite, finite, finite, finite])), polygon_m: z.array(finite).nullable(),
    bounds_m: z.tuple([finite, finite, finite, finite]).optional(), scale_zone: z.number().int().optional(),
  }) });
export type VectorPlaces = Array<z.infer<typeof pageSchema> & { located: Array<z.infer<typeof itemSchema>> }>;

function placesOf(body: unknown): VectorPlaces | null {
  const pages = z.object({ pages: z.array(z.unknown()) }).safeParse(body);
  if (!pages.success) return null;
  return pages.data.pages.flatMap((entry) => {
    const page = pageSchema.safeParse(entry);
    if (!page.success) return [];
    return [{ ...page.data, located: page.data.items.flatMap((item) => {
      const read = itemSchema.safeParse(item);
      return read.success ? [read.data] : [];
    }) }];
  });
}

/** Readings kept at once, and for how long: a few jobs, a couple of minutes, never past the member who read them. */
const KEPT_READINGS = 4;
const READING_LIFE_MS = 120_000;
const readings = new Map<string, { at: number; read: Promise<VectorPlaces | null> }>();
/** A job's vector pages as this member reads them (`viewer`: the member and tenant), dropped on failure. */
// `fresh`: read now, whatever is kept (what a review changes since: a line excluded or corrected), and keep that read.
export function vectorReading(viewer: string, jobId: string, options: { fresh?: boolean } = {}) {
  const key = `${viewer}:${jobId}`;
  const kept = readings.get(key);
  if (!options.fresh && kept && performance.now() - kept.at < READING_LIFE_MS) return kept.read;
  const read = fetch(`/api/takeoff/jobs/${encodeURIComponent(jobId)}/vector-pages`, { cache: "no-store" })
    .then(async (response) => response.ok ? placesOf(((await response.json()) as { data?: unknown }).data) : null)
    .catch(() => null);
  readings.delete(key);
  readings.set(key, { at: performance.now(), read });
  while (readings.size > KEPT_READINGS) readings.delete(readings.keys().next().value!);
  void read.then((value) => { if (!value && readings.get(key)?.read === read) readings.delete(key); });
  return read;
}

const VECTOR_METHODS = new Set(["vector_reading"]);
const vectorItemOf = (observation: ItemDetailObservation) =>
  observation.vectorItemId ?? (observation.method && VECTOR_METHODS.has(observation.method) ? observation.takeoffItemId : null);

export function ItemDetailPlanAim({ aim, itemId, plan, observations, jobId, planFileId, viewer, implicitYields = false }: {
  aim: ItemDetailPlanAimRequest | null;
  /**
   * The poste's own opening is « Surbrillance du poste »'s to show (it fits every element of the page): an aim at no
   * observation in particular (a poste opened from the list) brings nothing. One at an observation (« Voir la preuve »)
   * still does.
   */
  implicitYields?: boolean;
  /** The member and tenant reading: what was read for one is never shown to another. */
  viewer: string;
  /** The item whose observations are given (null while it is read). */
  itemId: string | null;
  plan: ItemDetailPlan;
  observations: readonly ItemDetailObservation[];
  jobId: string | null;
  planFileId: string | null;
}) {
  const marks = useCountMarks();
  const handled = useRef<number | null>(null);
  /** When the aim's page was first drawn for it, and in which document: its life counts from there, in that document. */
  const drawn = useRef<{ serial: number; at: number; document: string | null } | null>(null);
  const page = plan.pageFrame?.page ?? null;
  const shownDocument = planDocument(jobId, planFileId);
  // The aim, document and page now: an answer read late (the vector pages) brings nothing once another aim, another plan
  // or reading, or another page is shown.
  const latest = useRef({ aim, page, document: shownDocument });
  useEffect(() => { latest.current = { aim, page, document: shownDocument }; });
  const painted = Boolean(plan.pageFrame?.painted);
  const pageSize = plan.pageFrame?.size ?? null;
  // The plan's hook gives a new object at each render; the effect follows only what it reads (both functions are stable).
  const { bringOn, movedAt } = plan;
  // The view as the member left it at the click: a later move of theirs cancels the aim (read in the effect, not kept).
  const marksPage = marks?.status === "ready" ? marks.page : null;
  const shownMarks = marks?.status === "ready" ? marks.shown : null;

  useEffect(() => {
    if (!aim || handled.current === aim.serial) return;
    // Asked for one document, or first drawn in one: another plan or reading shown since drops it.
    if ((aim.document && aim.document !== shownDocument)
      || (drawn.current?.serial === aim.serial && drawn.current.document !== shownDocument)) {
      handled.current = aim.serial;
      return;
    }
    if (implicitYields && aim.observationId === null && aim.itemId === itemId) {
      handled.current = aim.serial;
      return;
    }
    if (aim.itemId !== itemId || !painted || page === null || (aim.page !== null && aim.page !== page)) return;
    if (drawn.current?.serial !== aim.serial) {
      if (performance.now() - aim.at > AIM_WAIT_MS) return;
      drawn.current = { serial: aim.serial, at: performance.now(), document: shownDocument };
    }
    const drawnAt = drawn.current.at;
    if (performance.now() - drawnAt > AIM_LIFE_MS) return;
    const candidates = observations.filter((observation) => observation.page === page
      && (aim.observationId === null || observation.observationId === aim.observationId));
    // A post opened from the list: its page may not be shown yet.
    if (aim.observationId === null && !candidates.length) return;
    const counted = candidates.some((observation) => isTakeoffCountUnit(observation.unit) && !vectorItemOf(observation));
    // An observation counted in pieces waits for its page's marks.
    if (counted && marks && marksPage !== page && marks.status !== "error" && marks.status !== "refused") return;
    handled.current = aim.serial;
    const markBox = (observation: ItemDetailObservation) => !shownMarks || marksPage !== page ? null
      : unionBoxes(shownMarks.filter((mark) => mark.mark?.proposals.some((proposal) => proposal.observationId === observation.observationId))
        // Where each mark is now, with the box of its symbol (countMarkBringBox), as the marks' list brings it.
        .map((mark) => countMarkBringBox(mark, mark.mark, pageSize!)));
    const serial = aim.serial;
    void (async () => {
      const needsGeometry = jobId && planFileId && candidates.some((observation) => vectorItemOf(observation));
      const reading = needsGeometry ? await vectorReading(viewer, jobId) : null;
      const vectorPage = reading?.find((entry) => entry.plan_file_id === planFileId && entry.source_page === page);
      const geometryBox = (observation: ItemDetailObservation): PlanBox | null => {
        const id = vectorItemOf(observation);
        const item = id ? vectorPage?.located.find((entry) => entry.takeoff_item_id === id) : undefined;
        return item && vectorPage ? vectorGeometryBox(item.geometry, vectorPage.reading) : null;
      };
      for (const observation of candidates) {
        const box = geometryBox(observation) ?? (isTakeoffCountUnit(observation.unit) ? markBox(observation) : null);
        if (box) {
          // Read late (the vector pages): still the aim shown, still fresh, and the view neither moved by the member nor
          // brought elsewhere since (a mark selected, a symbol visited: a newer navigation wins).
          const still = latest.current.aim?.serial === serial && latest.current.page === page
            && latest.current.document === shownDocument && performance.now() - drawnAt <= AIM_LIFE_MS && movedAt() <= aim.at;
          if (still) bringOn(page, box, { outline: true });
          return;
        }
      }
    })();
  }, [aim, bringOn, implicitYields, itemId, jobId, marks, marksPage, movedAt, observations, page, pageSize, painted, planFileId,
    shownDocument, shownMarks, viewer]);
  return null;
}
