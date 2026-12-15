import { z } from "zod";
import type { TakeoffCountMarkSummary } from "@/lib/takeoff/count-marks";
import type { SymbolSearchResponse } from "@/lib/takeoff/count-marks-symbol-contracts";
import { countSymbolProposeTool } from "@/lib/assistant/count-symbol-contract";

const count = z.int().nonnegative();
const identity = { poste: z.uuid(), reponse: z.uuid(), page: z.int().positive() };
const example = countSymbolProposeTool.input.shape.exemple;
const figures = { retenus: count, retires: count, aVerifier: count };
export const countOutputs = {
  lire_feuille_comptage: z.strictObject({ ...identity, plan: z.string().nullable(), exemple: example.nullable() }),
  proposer_reperes_metre: z.strictObject({ ...identity, exemple: example, etat: z.literal("exemple_a_verifier"), message: z.string() }),
  lire_bilan_comptage: z.strictObject({
    ...identity, ...figures, plan: z.string().nullable(), indice: z.string().nullable(),
    historique: z.boolean(), plansOmis: count, plansNonLus: count, pagesOmises: count, pagesNonLues: count,
    premiereLacune: z.strictObject({ plan: z.string(), indice: z.string().nullable(), page: count.nullable() }).nullable(),
    revision: count, pagesVerifiees: count, totalPages: count, quantitePlan: count.nullable(),
    quantiteRecherche: count.nullable(), recherchePartielle: z.boolean(), prochainePage: count.nullable(),
    pages: z.array(z.strictObject({
      ...figures, page: z.int().positive(), verifiee: z.boolean(), detections: count.nullable(), lecture: z.string().nullable(),
    })),
    suivant: count.nullable(),
  }),
};

export type CountReview = {
  summary: TakeoffCountMarkSummary;
  search: SymbolSearchResponse | null;
  historical: boolean;
};
const figuresOf = (s: Pick<TakeoffCountMarkSummary, "retained" | "removed" | "proposed" | "toAttribute" | "pending">) => ({
  retenus: s.retained, retires: s.removed, aVerifier: s.proposed + s.toAttribute + s.pending,
});
const verified = (s: { state: string }) => s.state === "verified" || s.state === "no_mark_retained";
export function countReview({ summary, search, historical }: CountReview, answerId: string, start: number) {
  if (start > summary.pages.length) return { erreur: "Position de feuille inconnue." };
  const report = search?.report;
  const plan = report?.plans.find(p => p.answerId === answerId);
  const unread = report?.unreadPlans ?? [];
  const missed = report?.plans.flatMap(p => p.pages.filter(sheet => !["vector", "raster", "limited"].includes(sheet.status))
    .map(sheet => ({ plan: p.planName, indice: p.revision, page: sheet.page }))) ?? [];
  const first = missed[0] ?? (unread[0] ? {
    plan: unread[0].planName, indice: unread[0].revision, page: unread[0].pages?.[0] ?? null,
  } : null);
  const partial = !report || !plan || historical || !!report.omittedPlans || !!report.unreadPlans?.length ||
    report.plans.some(p => p.omitted || p.pages.some(row => !["vector", "raster"].includes(row.status) || row.unpresented));
  const pages = summary.pages.slice(start, start + 4).map(row => {
    const status = plan?.pages.find(sheet => sheet.page === row.page);
    return { page: row.page, ...figuresOf(row), verifiee: verified(row),
      detections: status && ["vector", "raster", "limited"].includes(status.status) ? status.matches : null,
      lecture: status?.status ?? null };
  });
  return {
    ...figuresOf(summary), revision: summary.revision, indice: plan?.revision?.slice(0, 32) ?? null, historique: historical,
    plansOmis: report?.omittedPlans ?? 0, plansNonLus: unread.length,
    pagesOmises: [...(report?.plans ?? []), ...unread].reduce((n, p) => n + (p.omitted ?? 0), 0),
    pagesNonLues: missed.length + unread.reduce((n, p) => n + (p.pages?.length ?? 0), 0),
    premiereLacune: first ? { plan: first.plan.slice(0, 80), indice: first.indice?.slice(0, 32) ?? null, page: first.page } : null,
    pagesVerifiees: summary.verifiedPages, totalPages: summary.scopePages,
    quantitePlan: historical || !verified(summary) ? null : summary.quantity,
    quantiteRecherche: partial ? null : search?.verifiedTotal ?? null,
    recherchePartielle: partial, prochainePage: summary.pages.find(p => !verified(p))?.page ?? null,
    pages, suivant: start + pages.length < summary.pages.length ? start + pages.length : null,
  };
}
