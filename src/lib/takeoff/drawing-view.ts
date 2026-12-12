import { z } from "zod";

export const drawingKindSchema = z.enum(["implantation", "synoptique", "coupe", "mixte", "autre"]);
export type DrawingKind = z.infer<typeof drawingKindSchema>;
export const drawingLabels = {
  implantation: "Plan d’implantation", synoptique: "Synoptique", coupe: "Coupe",
  mixte: "Vues multiples", autre: "Vue à préciser",
} satisfies Record<DrawingKind, string>;
export const drawingMethod = {
  implantation: "Mesurer les tracés à l’échelle contrôlée et compter les équipements.",
  synoptique: "Vérifier les repères, DN et liaisons. Ne pas mesurer les traits ni ajouter les quantités au plan.",
  coupe: "Relever les niveaux, hauteurs et cotes verticales. Vérifier les remontées avant de les retenir.",
  mixte: "Identifier les vues par page. Vérifier les quantités des vues non séparées avant de les retenir.",
  autre: "Vérifier le type de vue et l’échelle avant de mesurer.",
} satisfies Record<DrawingKind, string>;

// Only the method, never extracted labels or figures, travels with a sealed preparation.
export const drawingViewSchema = z.strictObject({
  kind: drawingKindSchema,
  manual: z.literal(true).optional(),
  pages: z.array(z.strictObject({ page: z.int().positive(), kind: drawingKindSchema })).max(12).optional(),
});
export type DrawingView = z.infer<typeof drawingViewSchema>;

export function detectDrawingKind(text: string): DrawingKind | undefined {
  const title = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[_’'–-]/g, " ").replace(/\s+/g, " ");
  const schematic = /\b(?:synoptiques?|schemas? (?:de principe|hydrauliques?|fonctionnels?|de raccordement|de distribution)|schema|schematique)\b/.test(title);
  const section = /\b(?:coupes?|sections? verticales?)\b/.test(title) && !/\bcoupe (?:feu|circuit)\b/.test(title);
  const layout = /\b(?:implantations?|vue en plan|plans? (?:de |des |du )?(?:niveau|plomberie|reseaux?|distribution|rez|rdc|r\+?\d|ss\s?\d|sous sol|local technique|aep|cvc|etage))\b/.test(title);
  if (Number(schematic) + Number(section) + Number(layout) > 1 || /\bvues multiples\b/.test(title)) return "mixte";
  return schematic ? "synoptique" : section ? "coupe" : layout ? "implantation" : undefined;
}

type Plan = {
  document_name: string;
  drawing_view?: DrawingView;
  page_triage?: { accepted: boolean; pages: readonly { page: number; type: string | null; proposal: string }[] } | null;
};

export function drawingPageKind(plan: Plan, page: number): DrawingKind | undefined {
  const view = plan.drawing_view;
  if (view?.manual && view.kind !== "mixte") return view.kind;
  const triage = plan.page_triage;
  const selected = triage?.accepted && triage.pages.find(row => row.page === page && row.proposal !== "review");
  if (selected) {
    if (selected.type === "schema") return "synoptique";
    if (selected.type === "coupe") return "coupe";
    // A generic network or architecture label alone cannot turn a schematic into a scaled plan.
    if (selected.type === "reseau" || selected.type === "architecture") {
      const explicit = view?.pages?.find(row => row.page === page)?.kind;
      if (explicit) return explicit;
      const fallback = view?.kind ?? detectDrawingKind(plan.document_name);
      if (fallback === "coupe" || fallback === "synoptique") return fallback;
      return "implantation";
    }
  }
  return view?.pages?.find(row => row.page === page)?.kind ?? view?.kind ?? detectDrawingKind(plan.document_name);
}

export function isSupportingView(view: DrawingKind | undefined) {
  return view === "synoptique" || view === "coupe" || view === "mixte";
}
