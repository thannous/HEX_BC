import { clientText } from "@/lib/text/client-text";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { interruptedControl, isControlPending, ITEM_CHECK_LABEL } from "@/lib/takeoff/control-hold";
import { currentItemCheck } from "@/lib/takeoff/item-recheck";
import type { TakeoffJobItem } from "@/lib/takeoff/types";

type ControlItem = Pick<TakeoffJobItem, "designation" | "source_file_name" | "source_page" | "metadata" | "is_verified"
  | "is_excluded" | "exclusion_reason" | "quantity" | "unit" | "quantity_entered_by">;

/** Old immutable warnings have no item id. Do not reconcile on a designation alone, or across duplicate candidates. */
export function currentQuantityWarnings(messages: string[], items: ControlItem[]) {
  const candidates = new Map<string, ControlItem | null>();
  for (const item of items) {
    if (!item.source_file_name || !item.source_page) continue;
    const key = item.source_file_name + " · page " + item.source_page + " — " + item.designation.slice(0, 90);
    candidates.set(key, candidates.has(key) ? null : item);
  }
  return messages.flatMap(message => {
    const separator = " · Relevé ";
    const start = message.indexOf(separator);
    if (start < 0) return [message];
    const label = message.slice(0, start);
    const item = candidates.get(label);
    const reason = interruptedControl(item?.metadata);
    const marker = " · Contrôle indépendant non vérifiable · ";
    const end = message.indexOf(marker, start);
    if (end < 0) return [message];
    const detail = message.slice(end + marker.length);
    // The automatic reader caps each warning before the source file is prepended.
    if (!item || !detail || !reason?.startsWith(detail)) return [message.replace(separator, " · Relevé initial ")];
    if (isControlPending(item)) {
      const check = currentItemCheck(item);
      return check ? [message.slice(0, end) + " · " + ITEM_CHECK_LABEL[check.state] +
        (check.state === "matched" ? " · À confirmer dans Suivi des analyses" : "")] : [message];
    }
    if (item.is_verified || item.is_excluded) return [];
    if (!item.quantity_entered_by) return [message];
    const original = message.slice(start + separator.length, end).replace(/(\d)\.(\d)/, "$1,$2");
    const retained = String(item.quantity).replace(".", ",") + " " + item.unit;
    return [label + (original === retained ? "" : " · Relevé initial " + original)
      + " · Quantité retenue " + retained + " · À valider"];
  });
}

export function TakeoffUnmeasuredQuantities({ messages, items }: { messages: string[]; items: ControlItem[] }) {
  const current = currentQuantityWarnings(messages, items);
  if (!current.length) return null;
  return <Alert variant="warning">
    <AlertTitle>Quantités à vérifier</AlertTitle>
    <AlertDescription><ul className="list-disc space-y-1 pl-4">
      {current.map((message) => <li key={message}>{clientText(message)}</li>)}
    </ul></AlertDescription>
  </Alert>;
}

const SHOWN_CODES: readonly unknown[] = ["QUANTITE_A_VERIFIER", "RENDU_CLASSEMENT_PARTIEL", "PAGE_VECTEUR_REFUSEE", "PAGE_VECTEUR_NON_LUE"];

export function takeoffUnmeasuredQuantityMessages(warnings: unknown[] | null | undefined) {
  const messages = new Set<string>();
  for (const warning of warnings ?? []) {
    if (warning && typeof warning === "object" && "code" in warning && SHOWN_CODES.includes(warning.code) &&
        "message" in warning && typeof warning.message === "string") messages.add(warning.message);
  }
  return [...messages];
}
