"use client";

import { fetchItemListSnapshot, type ItemListSnapshotItem } from "@/components/takeoff/AddManualPosteDialog";
import { errorMessageOr } from "@/components/takeoff/error-message";
import { postItemListCommand } from "@/components/takeoff/TakeoffItemListActions";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { createManualPoste, MANUAL_POSTE_UNANSWERED } from "@/lib/takeoff/manual-poste-client";

/**
 * « Créer » of « Tracer puis choisir »: the poste added as « Ajouter un poste » adds it (AddManualPosteDialog), named and
 * in the unit of the tracé. Where the plan's current analysis takes a poste (`jobId`, read with readManualPosteAllowed),
 * through « Créer et pointer »'s command: the poste and its manual answer on this plan, which « Saisir une quantité » then
 * accepts. Elsewhere to the list only, as the dialog does: its tracés are kept, never retained on this plan.
 *
 * The intention key is the caller's, kept as long as the poste may have been written (`written`): an answer lost, or a
 * creation accepted whose poste could not be read back. Sent again, it is found by that intention only, in the list as it
 * is now (never by its name, which another poste may share), and written only if it is not there: never twice.
 */
export type TracePickCreated = { ok: true; itemId: string; answered: boolean }
  | { ok: false; message: string; decided: boolean; written: "unanswered" | "accepted" | null };

const LIST_UNANSWERED = "Impossible de joindre le serveur pour ajouter le poste. Réessayez : il ne sera pas créé deux fois.";
const NOT_FOUND = "Le poste est ajouté à la liste, mais il n’a pas pu être relu. Réessayez : il ne sera pas créé deux fois.";

/** The poste a list command added under this intention, and only it. */
export function createdByIntent(items: readonly ItemListSnapshotItem[], intent: string) {
  const key = intent.toLowerCase();
  return items.find((item) => item.origin?.kind === "manual" && item.origin.intentId?.toLowerCase() === key)?.id ?? null;
}

export async function createTracePickPoste(projectId: string, input: { intentKey: string; label: string; unit: string;
  jobId: string | null; written: "unanswered" | "accepted" | null }): Promise<TracePickCreated> {
  if (input.jobId) {
    try {
      const created = await createManualPoste(projectId, { intent_key: input.intentKey, job_id: input.jobId, label: input.label,
        unit: input.unit, measurement_basis: null, qualifiers: {}, section_of_item_id: null });
      return { ok: true, itemId: created.item_id, answered: true };
    } catch (caught) {
      const decided = isTakeoffApiError(caught) && caught.status >= 400 && caught.status < 500;
      return { ok: false, decided, written: decided ? null : "unanswered",
        message: errorMessageOr(caught, MANUAL_POSTE_UNANSWERED) };
    }
  }
  let revision: number;
  try {
    const snapshot = await fetchItemListSnapshot(projectId);
    // Written before (or perhaps): found by its intention, it is not added again.
    const found = input.written && snapshot.current ? createdByIntent(snapshot.current.items, input.intentKey) : null;
    if (found) return { ok: true, itemId: found, answered: false };
    if (input.written === "accepted") return { ok: false, decided: false, written: "accepted", message: NOT_FOUND };
    if (!snapshot.canWrite) {
      return { ok: false, decided: true, written: null, message: "Lecture seule : seul un opérateur du métré peut ajouter un poste." };
    }
    if (!snapshot.current) {
      return { ok: false, decided: true, written: null,
        message: "Cette affaire n’a pas encore de liste des postes : enregistrez-la d’abord dans « Postes à mesurer »." };
    }
    revision = snapshot.current.revision;
  } catch (caught) {
    return { ok: false, decided: false, written: input.written, message: caught instanceof Error ? caught.message : LIST_UNANSWERED };
  }
  const failure = await postItemListCommand(`/api/affaires/${projectId}/takeoff/item-list/items`, {
    expected_revision: revision, intent_key: input.intentKey, label: input.label, expected_unit: input.unit,
    measurement_basis: null, qualifiers: {}, section_of_item_id: null,
  }, LIST_UNANSWERED);
  if (failure) {
    const decided = failure.kind === "refused" && failure.status < 500;
    return { ok: false, decided, written: decided ? null : "unanswered", message: failure.message };
  }
  try {
    const latest = await fetchItemListSnapshot(projectId);
    const itemId = latest.current ? createdByIntent(latest.current.items, input.intentKey) : null;
    return itemId ? { ok: true, itemId, answered: false } : { ok: false, decided: false, written: "accepted", message: NOT_FOUND };
  } catch {
    return { ok: false, decided: false, written: "accepted", message: NOT_FOUND };
  }
}
