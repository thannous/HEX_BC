/** Upper bound per brief point, also enforced by private.sync_brief_register. */
export const BRIEF_POINT_MAX_LENGTH = 750;

// Saved briefs hold these reminders as text, and the document list recognises them by it.
export const CONTEXT_REMINDERS = {
  planning: "Vérifier les dates, les zones et les chevauchements de travaux.",
  methodology: "Vérifier les accès, les moyens de levage et les contraintes de pose.",
} as const;
const REVIEW_REMINDER_END = "doivent encore être confirmées ou reclassées avant le cadrage final.";
export const reviewReminder = (count: number) => `${count} pièce(s) ${REVIEW_REMINDER_END}`;

/** A reminder about the inventory, not a finding on the documents it cites. */
export function isInventoryReminder(text: string) {
  return text === CONTEXT_REMINDERS.planning || text === CONTEXT_REMINDERS.methodology || text.endsWith(REVIEW_REMINDER_END);
}
