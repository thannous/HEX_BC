import type { PlanTracesView } from "./api-contracts";
import { QUANTITY_ENTRY_NOTE_MAX } from "../quantity-entry";

/** The exact set of lengths that formed the poste's total. Scope by copy and poste; a different trace
 * with the same length or a recalibration cannot inherit the previous confirmation. */
export function pipeSourceKey(
  view: PlanTracesView | null,
  itemId: string | null | undefined,
) {
  if (!view || !itemId) return null;
  const traces = view.pages
    .flatMap((p) =>
      p.traces
        .filter((t) => t.itemId === itemId && t.kind === "length")
        .map((t) => JSON.stringify([p.page, t.id, t.value])),
    )
    .sort();
  return traces.length
    ? JSON.stringify([
        view.planLogicalId,
        view.planContentSha256,
        itemId,
        traces,
      ])
    : null;
}

export async function pipeSourceRef(key: string) {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)),
  );
  return (
    "Réf. tracés " +
    Array.from(digest.subarray(0, 12), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("")
  );
}

export function pipeSourceNote(
  calculation: string,
  page: number,
  labels: string[],
  reference: string,
) {
  const base = calculation.replace(
    /^Mesuré à la main sur le plan/,
    "Total mesuré sur le plan",
  );
  const source = `${base} Repère imprimé p. ${page} : ${labels.join(" / ")}.`;
  return (
    [...source]
      .slice(0, QUANTITY_ENTRY_NOTE_MAX - reference.length - 1)
      .join("") +
    " " +
    reference
  );
}
