import type { TakeoffCountMark } from "./count-marks";
import type { CountMarksView } from "./count-marks-contracts";
import type { CountMarkDraft } from "./count-marks-view";

// A reference in the existing duplicate removal, not a new identity for a mark.
// It is only a way to find the other drawing. The saved attributions and the
// server's page summary decide what is retained, never the presence of a note.
const TAG = "\n[Multivue 1] ";
const LIMIT = 500;

function referenceAt(view: CountMarksView, kept: TakeoffCountMark, other: TakeoffCountMark, revision: number) {
  const page = view.geometry;
  if (!page || kept.state !== "retained" || kept.markId === other.markId) return null;
  const position = (mark: TakeoffCountMark) => [mark.markId, mark.positionRevision, mark.x, mark.y];
  const note = `Autre vue du repère à ${Math.round(kept.x * 100)} % × ${Math.round(kept.y * 100)} % de la page ${view.page}.` + TAG
    + JSON.stringify([position(kept), position(other), kept.decidedAt, view.answerId, view.page,
      page.plan_file_id, page.plan_generation, revision]);
  return note.length <= LIMIT ? note : null;
}

export function viewReference(view: CountMarksView, kept: TakeoffCountMark, other: TakeoffCountMark) {
  return referenceAt(view, kept, other, view.revision);
}

function readReference(note: string | null) {
  if (!note || !note.startsWith("Autre vue du repère à ")) return null;
  const [title, data] = note.split(TAG);
  if (!data) return null;
  try {
    const ids: unknown = JSON.parse(data);
    if (!Array.isArray(ids) || ids.length !== 8) return null;
    const [kept, other, , answer, page, , , revision] = ids;
    if (!Array.isArray(kept) || !Array.isArray(other) || typeof kept[0] !== "string" || typeof other[0] !== "string"
      || typeof answer !== "string" || !Number.isSafeInteger(page) || !Number.isSafeInteger(revision) || revision < 0) return null;
    return { title, id: kept[0] as string, other: other[0] as string, answer, page: page as number, revision: revision as number };
  } catch {
    return null;
  }
}

export const viewNoteLabel = (note: string | null) => readReference(note)?.title ?? note;

// The native command locks this answer at draft.revision. A rebase must not
// silently move the decision to a different revision. Check the entire session,
// including other sheets, before sending any gesture.
export function restoresView(mark?: TakeoffCountMark | null) {
  return mark?.state === "removed" && mark.reasonCode === "duplicate" && !!readReference(mark.reasonText);
}

export function invalidViewDecision(draft: CountMarkDraft) {
  return draft.entries.find(entry => {
    const g = entry.gesture;
    if (g.op === "restore" && restoresView(entry.mark)) return entry.proofRevision !== draft.revision;
    if (g.op !== "remove" || g.reason !== "duplicate" || !g.note) return false;
    const ref = readReference(g.note);
    if (!ref) return false;
    return ref.revision !== draft.revision || ref.answer !== draft.answerId || ref.page !== entry.page || ref.other !== g.mark_id
      || draft.entries.some(change => change !== entry && (change.markId === ref.id || change.markId === ref.other));
  });
}

export function recordedViews(view: CountMarksView, current: TakeoffCountMark[], removed: TakeoffCountMark[]) {
  const byId = new Map(current.map(mark => [mark.markId, mark]));
  const links = new Map<string, TakeoffCountMark[]>();
  const stale = new Set<string>();
  for (const proof of removed) {
    if (proof.state !== "removed" || proof.reasonCode !== "duplicate") continue;
    const ref = readReference(proof.reasonText);
    if (!ref) continue;
    const kept = byId.get(ref.id);
    if (!kept || !proof.priorState || !proof.decidedAt || !proof.decidedBy || ref.revision >= view.revision
      || referenceAt(view, kept, proof, ref.revision) !== proof.reasonText) {
      stale.add(ref.id);
      continue;
    }
    const group = links.get(ref.id) ?? [];
    group.push(proof);
    links.set(ref.id, group);
  }
  return { links, stale };
}
