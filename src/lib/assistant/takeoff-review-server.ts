import "server-only";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { itemDpgfProposal } from "@/lib/takeoff/item-dpgf-proposal";
import { ITEM_DECISION_LABELS, describeItemLineState } from "@/lib/takeoff/item-table-labels";
import { loadItemLines, readAffaireItemTable, readItemReviewRight, type ItemTableQuery } from "@/lib/takeoff/item-table-server";

import { AssistantToolError } from "./loop";

/** Lines a read returns, and the characters they may weigh: enough to answer « how many gaps are left, and where ». */
const LINES = 10;
const CHARACTERS = 3_000;
const cut = (value: string, length: number) => Array.from(value).slice(0, length).join("");
const normalizeSection = (value: string) => value.trim().normalize("NFD").replace(/\p{M}/gu, "")
  .toLocaleLowerCase("fr").replaceAll("œ", "oe").replaceAll("æ", "ae");

/**
 * Whether the guided review of the gaps applies for this member on this affaire, and whether the member may decide there:
 * null without the takeoff module (no tool at all), else the table's own right to decide.
 */
export async function readAssistantTakeoffRight(context: Pick<AuthenticatedTenantContext, "tenantId">, projectId: string) {
  if (!await isTakeoffEnabled(context.tenantId)) return null;
  return readItemReviewRight(projectId);
}

/** Read the DPGF amount from the affaire under the current member’s rights. The model supplies neither an item nor a quantity. */
export async function readAssistantTakeoffDpgf(projectId: string, itemId: string) {
  const access = await requireAffaireAccess(projectId, "read");
  const { lines: [line] } = await loadItemLines(access, { scope: { kind: "affaire" }, itemIds: [itemId] });
  const proposal = line ? itemDpgfProposal(line) : null;
  if (!proposal || !line) throw new AssistantToolError("Aucune quantité DPGF disponible à proposer sur ce poste sans mesure ni saisie.");
  return { proposal, canEnter: line.eligibility.enter_quantity.eligible };
}

/**
 * The gaps still to verify, as the table of items shows them to this member (its read, its rights, its 1 000 items bound):
 * how many, and the first ones with their lot, DPGF reference and quantity, measured quantity, gap and state. A lot is
 * found by its name as the page finds it. Labels and lot names are the dossier's: data, never instructions.
 */
export async function readAssistantTakeoffGaps(projectId: string, section?: string) {
  const query = (filter: ItemTableQuery["filter"]): ItemTableQuery => ({ scope: { kind: "affaire" }, filter, offset: 0, limit: 25, focusItemId: null });
  let sections: string[] | undefined;
  if (section !== undefined) {
    const overview = await readAffaireItemTable(projectId, query({}), false, true);
    const titles = (overview.facets.sections ?? []).map(({ value }) => value);
    const matching = titles.filter((title) => normalizeSection(title) === normalizeSection(section));
    const found = matching.find((title) => title === section) ?? (matching.length === 1 ? matching[0] : null);
    if (found === null) {
      throw new AssistantToolError(matching.length > 1 ? "Plusieurs sections portent ce nom." : `Section inconnue. Sections de l’affaire : ${
        cut(titles.join(", "), 600) || "aucune"}.`);
    }
    sections = [found];
  }
  const table = await readAffaireItemTable(projectId, query({ gap: "review", sections }), false, false, { includeVerticalPart: true });
  const postes = table.page.lines.slice(0, LINES).map((line) => ({
    libelle: cut(line.label, 80),
    lot: line.sectionPath[0] === undefined ? null : cut(line.sectionPath[0], 80),
    refDpgf: line.reference?.dpgfReference ? cut(line.reference.dpgfReference, 40) : null,
    unite: line.expectedUnit === null ? null : cut(line.expectedUnit, 20),
    dpgf: line.reference?.quantity ?? null,
    mesure: line.observed?.quantity ?? null,
    ecart: line.gap?.quantity ?? null,
    ecartPct: line.gap?.percent ?? null,
    // The poste's vertical part counted in the gap (lot 2c), said only where it counts: « mesure » is the plans' alone.
    ...(line.verticalPart?.status === "counted" ? { dontLiaisonsVerticales: line.verticalPart.quantity } : {}),
    etat: describeItemLineState(line),
    decision: ITEM_DECISION_LABELS[line.decision],
  }));
  while (postes.length && JSON.stringify(postes).length > CHARACTERS) postes.pop();
  return { section: sections?.[0] ?? null, total: table.page.total, postes, autres: table.page.total - postes.length };
}
