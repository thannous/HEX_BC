import { clientText } from "@/lib/text/client-text";
// What the send dialogs say of their destination, read from the label the server gives it (send-plan.ts): « V2 ·
// brouillon », « V2 B — Lot plomberie · brouillon ». The outcome shows the version and its status apart; a button names
// the version by its number and variant only, so that it stays short.

/**
 * The accessible name of the dialogs that send a whole takeoff (TakeoffSendDialog, TakeoffApplyWizard): their object,
 * which the short visible title « Envoyer au devis » leaves out.
 */
export const TAKEOFF_SEND_NAME = "Envoyer le métré au devis";

const DRAFT_SUFFIX = " · brouillon";

type SendVersion = {
  /** The version as the estimate names it, title included: « V2 B — Lot plomberie ». */
  name: string;
  /** Its number and variant only: « V2 B ». */
  short: string;
  /** « Brouillon », or null when the label does not say. */
  status: string | null;
};

export function sendVersionOf(label: string | null | undefined): SendVersion | null {
  const text = label?.trim();
  if (!text) return null;
  const draft = text.endsWith(DRAFT_SUFFIX);
  const name = draft ? text.slice(0, -DRAFT_SUFFIX.length) : text;
  return { name: clientText(name), short: name.split(" — ")[0] ?? name, status: draft ? "Brouillon" : null };
}
