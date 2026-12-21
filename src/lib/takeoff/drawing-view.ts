import { z } from "zod";
import { scaleBook, zoneBookSchema, type ZoneBook } from "./sheet-zones.ts";

export const drawingKindSchema = z.enum(["implantation", "synoptique", "coupe", "detail", "mixte", "autre"]);
export type DrawingKind = z.infer<typeof drawingKindSchema>;
// A document can be retained as evidence regardless of its physical drawing type.
export type ReportedView = DrawingKind | "reference";
export type ReadingView = ReportedView | "combined";
export const drawingLabels = {
  combined: "Vues complémentaires",
  reference: "Référence uniquement",
  implantation: "Plan d’implantation", synoptique: "Synoptique", coupe: "Plan de coupe", detail: "Plan de détail",
  mixte: "Plan à vues multiples", autre: "Plan",
} satisfies Record<ReadingView, string>;
export const drawingMethod = {
  combined: "Identifier le plan d’implantation, les coupes, les détails et la 3D, même dans un même cadre. "
    + "Rapprocher les repères, positions et raccordements. Compter chaque ouvrage physique une seule fois sur l’implantation. "
    + "Compléter ses caractéristiques et hauteurs cotées avec les autres vues. Ne jamais mesurer une perspective ni additionner des projections. "
    + "Les cadres servent au repérage dans le périmètre choisi. Ils ne certifient aucune échelle. Signaler les correspondances ou dimensions incertaines.",
  reference: "Lire toute la page pour recouper les repères et signaler les écarts. Ne produire aucune quantité autonome.",
  implantation: "Mesurer les tracés à l’échelle contrôlée et compter les équipements.",
  synoptique: "Vérifier les repères, DN et liaisons. Ne pas mesurer les traits ni ajouter les quantités au plan.",
  coupe: "Relever les niveaux, hauteurs et cotes verticales. Vérifier les remontées avant de les retenir.",
  detail: "Vérifier les cotes locales sans recompter les éléments du plan d’ensemble.",
  mixte: "Identifier les vues par page. Vérifier les quantités des vues non séparées avant de les retenir.",
  autre: "Vérifier le type de vue et l’échelle avant de mesurer.",
} satisfies Record<ReadingView, string>;

// Reviewed zones travel with the source and are tied to the exact PDF.
export const drawingViewSchema = z.strictObject({
  kind: drawingKindSchema,
  scaleSheets: zoneBookSchema.optional(),
  manual: z.literal(true).optional(),
  // Text-only hints on manually filed plans have no measurement effect until reviewed.
  inspectedPages: z.int().positive().optional(),
  suggestions: z.array(z.strictObject({ page: z.int().positive(), kind: drawingKindSchema })).max(12).optional(),
  pages: z.array(z.strictObject({ page: z.int().positive(), kind: drawingKindSchema })).max(12).optional(),
});
export type DrawingView = z.infer<typeof drawingViewSchema>;

export function detectDrawingKind(text: string): DrawingKind | undefined {
  const title = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[_’'–-]/g, " ").replace(/\s+/g, " ");
  const schematic = /\b(?:synoptiques?|schemas? (?:de principe|hydrauliques?|fonctionnels?|de raccordement|de distribution)|schema|schematique)\b/.test(title);
  const section = /\b(?:coupes?|sections? verticales?)\b/.test(title) && !/\bcoupe (?:feu|circuit)\b/.test(title);
  // An index-only filename such as “Détail B.pdf” can be the revision that establishes the measured length.
  const detail = /\b(?:plans? de details?|agrandissements?)\b|^details? (?:techniques?|constructifs?|ech(?:elle)?)\b/.test(title)
    || (!/\.pdf$/.test(title) && /^details?(?:$| (?:[a-z]|\d+)\b)/.test(title));
  const layout = /\b(?:implantations?|vue en plan|plans? (?:de |des |du )?(?:niveau|plomberie|reseaux?|distribution|rez|rdc|r\+?\d|ss\s?\d|sous sol|local technique|aep|cvc|etage))\b/.test(title);
  if (Number(schematic) + Number(section) + Number(detail) + Number(layout) > 1 || /\bvues multiples\b/.test(title)) return "mixte";
  return schematic ? "synoptique" : section ? "coupe" : detail ? "detail" : layout ? "implantation" : undefined;
}

type Plan = {
  document_name: string;
  drawing_view?: DrawingView;
  reviewed_views?: readonly { page: number; kind: DrawingKind }[];
  view_scales?: ZoneBook;
  page_triage?: { accepted: boolean; pages: readonly { page: number; type: string | null; proposal: string }[] } | null;
};

export function drawingPageKind(plan: Plan, page: number): DrawingKind | undefined {
  // An unlocated reading cannot distinguish the main view from another depiction of the same item.
  if (scaleBook(plan)?.sheets.some(s => s.page === page)) return "mixte";
  return drawingPurpose(plan, page);
}

export function drawingPurpose(plan: Plan, page: number): DrawingKind | undefined {
  const reviewed = plan.reviewed_views?.find(entry => entry.page === page);
  if (reviewed) return reviewed.kind;
  const view = plan.drawing_view;
  if (view?.manual && view.kind !== "mixte" && view.kind !== "autre") return view.kind;
  const fallback = view?.kind && view.kind !== "autre" ? view.kind : detectDrawingKind(plan.document_name) ?? view?.kind;
  const triage = plan.page_triage;
  const selected = triage?.accepted && triage.pages.find(row => row.page === page && row.proposal !== "review");
  if (selected) {
    if (selected.type === "schema") return "synoptique";
    if (selected.type === "coupe" || selected.type === "detail") return selected.type;
    // A generic network or architecture label alone cannot turn a schematic into a scaled plan.
    if (selected.type === "reseau" || selected.type === "architecture") {
      const explicit = view?.pages?.find(row => row.page === page)?.kind;
      if (explicit) return explicit;
      if (fallback === "detail" || fallback === "coupe" || fallback === "synoptique") return fallback;
      return "implantation";
    }
  }
  return view?.pages?.find(row => row.page === page)?.kind ?? fallback;
}

export function readingView(plan: Plan & { plan_scope?: string; content_hash?: string | null }, page: number): ReadingView | undefined {
  if (plan.plan_scope === "reference") return "reference";
  const book = plan.view_scales;
  if (book && book.sha256 === plan.content_hash && book.sheets.some(s => s.page === page && s.reading === "combined")) {
    const purpose = drawingPurpose(plan, page);
    return isSupportingView(purpose) && purpose !== "mixte" ? purpose : "combined";
  }
  return drawingPageKind(plan, page);
}

export function isSupportingView(view: ReadingView | undefined) {
  return view === "reference" || view === "detail" || view === "synoptique" || view === "coupe" || view === "mixte";
}
