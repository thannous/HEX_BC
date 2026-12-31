import type { AffaireNotes } from "@/app/dashboard/affaires/_actions/notes";

type Update = { projectId: string; viewerId: string; notes: AffaireNotes };
const listeners = new Set<(update: Update) => void>();

// The overview can stay mounted under the document drawer. Never cache note bodies.
export function onPricingNoteAppend(listener: (update: Update) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyPricingNoteAppend(update: Update) {
  for (const listener of listeners) listener(update);
}
