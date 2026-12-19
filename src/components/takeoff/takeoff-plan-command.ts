import type { PlanCommand } from "@/lib/assistant/takeoff-review-contract";
import { modalDialogOpen } from "@/lib/modal-dialog";
import { EARLIER_ANALYSIS_PARAM } from "@/lib/takeoff/earlier-analysis";
import type { PlanBox } from "@/lib/takeoff/plan-bring";
import { labelExcerpt } from "@/lib/takeoff/label-excerpt";

import { locatePlanLabel, type PlanLabelHit } from "./locate-plan-label";
import type { PlanMark, PlanMarkView } from "./plan-mark-view";
import { activeSheet } from "./takeoff-tool-context";
import { createPlanFraming } from "./takeoff-plan-framing";
import type { TakeoffToolViewStore } from "./takeoff-tool-view";

const unavailable = { erreur: "La feuille a changé ou n’est plus disponible. Relisez le contexte du métré." };
const busy = { erreur: "Terminez le geste en cours sur le plan avant de réessayer." };
const refs = new WeakMap<object, string>();
const running = new WeakSet<TakeoffToolViewStore>();
/** The shape each drawing gesture previews. */
export const planGestureShapes = { entourer: "circle", encadrer: "rectangle", losange: "diamond" } as const;

/** A dialog, an unsaved atelier state or a pending confirmation holds the plan. */
function planHeld({ atelier, detail }: ReturnType<TakeoffToolViewStore["read"]>) {
  return modalDialogOpen() || Boolean(atelier && !atelier.canLeavePlan()) || Boolean(detail && "confirming" in detail && detail.confirming);
}

function shownSheet(store: TakeoffToolViewStore) {
  const view = store.read();
  return activeSheet(new URLSearchParams(window.location.search), view, view.atelierPlan ? view.atelier : undefined);
}

function surface(store: TakeoffToolViewStore) {
  const views = store.read();
  const mark = views.planMark;
  if (!mark || typeof window === "undefined") return;
  const shown = shownSheet(store);
  if (!shown?.sheet.affiche || shown.owner !== mark.owner) return;
  const visit = mark.visit ?? mark.owner;
  let repere = refs.get(visit);
  if (!repere) {
    repere = crypto.randomUUID();
    refs.set(visit, repere);
  }
  return { mark, repere, page: shown.sheet.page };
}

/** A local sheet handle. Neither the file, the view's identifiers nor its text go to the voice server. */
export function currentPlanRef(store: TakeoffToolViewStore) {
  return surface(store)?.repere ?? null;
}

/** Read only what the selected object needs. The same opaque handle guards later WebMCP commands. */
export function readPlanAnnotation(store: TakeoffToolViewStore, visit: object) {
  if (new URLSearchParams(window.location.search).has(EARLIER_ANALYSIS_PARAM)) return null;
  const view = surface(store);
  if (!view || (view.mark.visit ?? view.mark.owner) !== visit || planHeld(store.read())) return null;
  return { page: view.page, repere: view.repere, mark: view.mark.current() };
}

function centre({ x0, x1, y0, y1 }: PlanBox) {
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
}
function percent(point: { x: number; y: number }) {
  return { x: Math.round(point.x * 10_000) / 100, y: Math.round(point.y * 10_000) / 100 };
}

export function previewBox(size: PlanMarkView["size"], point: { x: number; y: number }, target?: PlanBox, percentSize?: number): PlanBox {
  const { width, height } = size;
  const unit = Math.min(width, height) / 100;
  const preferred = target ? Math.max((target.x1 - target.x0) * width, (target.y1 - target.y0) * height) * 1.35 : 6 * unit;
  // A circle on an A0 sheet must be round on paper. Keep its outline on the page even at an edge.
  const side = percentSize ? percentSize * unit : Math.max(4 * unit, Math.min(30 * unit, preferred));
  const dx = side / width;
  const dy = side / height;
  const x0 = Math.min(1 - dx, Math.max(0, point.x - dx / 2));
  const y0 = Math.min(1 - dy, Math.max(0, point.y - dy / 2));
  return { x0, y0, x1: x0 + dx, y1: y0 + dy };
}

function candidates(total: number, hits: PlanLabelHit[], chosen?: number) {
  const choix = hits.map(({ label, box }, index) => ({
    occurrence: index + 1, libelle: labelExcerpt(label, 36), ...percent(centre(box)),
  }));
  const cause = chosen ? `Le repère n° ${chosen} est introuvable.` : "Plusieurs emplacements correspondent.";
  const positions = choix.slice(0, 3).map(hit => `n° ${hit.occurrence} à ${Math.round(hit.x)} % de la gauche et ${Math.round(hit.y)} % du haut`);
  return { erreur: `${cause} ${total} résultats. Précisez le numéro ou le libellé. ${positions.join(", ")}.`, total, choix };
}

async function apply(store: TakeoffToolViewStore, action: PlanCommand, signal: AbortSignal) {
  const before = surface(store);
  if (!before || before.repere !== action.repere || signal.aborted) return unavailable;
  const href = window.location.href;
  const { geste, texte, x, y, occurrence, taille } = action;
  const previous = before.mark.current();
  let hit: PlanLabelHit | undefined;
  if (texte) {
    const found = await locatePlanLabel(before.mark.sheet, texte, signal, occurrence);
    if (signal.aborted || currentPlanRef(store) !== before.repere || window.location.href !== href) return unavailable;
    if (found.status === "hidden_layer") return { erreur: "La feuille contient des calques masqués. Indiquez un point visible sur le dessin." };
    if (found.status === "no_text") return { erreur: "Aucun texte lisible sur cette feuille. Indiquez un point en pourcentage depuis la gauche et le haut." };
    if (found.status !== "ok") return { erreur: "La lecture du texte de la feuille est indisponible." };
    if (!found.total) return { erreur: "Aucun libellé correspondant sur cette feuille. Précisez le nom ou la position." };
    hit = occurrence ? found.selected : found.total === 1 ? found.hits[0] : undefined;
    if (!hit) return candidates(found.total, found.hits, occurrence);
  }
  const now = surface(store);
  const views = store.read();
  if (!now || now.repere !== before.repere || previous !== now.mark.current() || signal.aborted) return unavailable;
  if (planHeld(views)) return busy;
  const result = { page: now.page, enregistre: false, compte: false } as const;
  if (geste === "gomme" || geste === "quitter_gomme") {
    const eraser = now.mark.eraser;
    if (!eraser) return { erreur: "La gomme du métré est disponible dans le détail d’un poste." };
    if (previous && geste === "gomme") return { erreur: "Enregistrez ou effacez d’abord le repère temporaire." };
    const erreur = eraser.change(geste === "gomme");
    if (erreur) return { erreur };
    return { ...result, etat: geste === "gomme" ? "gomme_active" : "gomme_quittee" };
  }
  if (now.mark.eraser?.active) return { erreur: "Quittez la gomme avant de changer la vue ou le repère." };
  if (geste === "effacer") {
    if (!previous) return { erreur: "Aucun repère temporaire à effacer." };
    return now.mark.preview(null) ? { ...result, etat: "efface" } : busy;
  }
  const point = hit ? centre(hit.box) : x !== undefined && y !== undefined ? { x: x / 100, y: y / 100 } : undefined;
  if (geste === "entourer" || geste === "encadrer" || geste === "losange") {
    if (!point && !previous) return { erreur: "Précisez le libellé à repérer ou ses coordonnées sur la feuille." };
    const label = hit?.label ?? (point ? "Repère sur le plan" : previous!.label);
    const box = point ? previewBox(now.mark.size, point, hit?.box, taille)
      : taille ? previewBox(now.mark.size, centre(previous!.box), undefined, taille) : previous!.box;
    const mark: PlanMark = { kind: planGestureShapes[geste], box, label: labelExcerpt(label.replace(/\s+/gu, " ").trim(), 80) };
    if (!now.mark.preview(mark)) return busy;
    return { ...result, etat: "apercu", forme: geste, libelle: mark.label, ...percent(centre(box)) };
  }

  const frame = views.atelierFrame;
  if (!frame || frame.owner !== now.mark.owner) return { erreur: "Ouvrez la feuille dans l’Atelier pour déplacer la vue." };
  const zoom = geste === "ajuster" ? 1 : geste === "centrer" ? Math.max(3, frame.position.zoom)
    : frame.position.zoom * (geste === "agrandir" ? 1.5 : 1 / 1.5);
  const focus = point ?? (previous ? centre(previous.box) : null);
  const bounded = (n: number) => Math.min(100, Math.max(0, n));
  const at = focus ? percent(focus) : { x: bounded(frame.position.x), y: bounded(frame.position.y) };
  const framing = createPlanFraming(store, () => shownSheet(store), true);
  const moved = await framing.move({ ...at, zoom: Math.min(12, Math.max(1, zoom)), repere: framing.offer().cadrage?.repere }, signal);
  if ("erreur" in moved) return moved;
  return { ...result, etat: "vue", zoom: moved.cadrage.zoom, ...moved.centre };
}

export async function executePlanCommand(store: TakeoffToolViewStore, action: PlanCommand, signal?: AbortSignal) {
  if (running.has(store)) return busy;
  running.add(store);
  try {
    const deadline = AbortSignal.timeout(15_000);
    const result = await apply(store, action, signal ? AbortSignal.any([signal, deadline]) : deadline);
    if (!("erreur" in result) && store.read().planNotice) store.publish("planNotice", null);
    return result;
  } finally {
    running.delete(store);
  }
}

export async function runPlanCommand(store: TakeoffToolViewStore, action: PlanCommand): Promise<string | null> {
  const result = await executePlanCommand(store, action);
  const message = "erreur" in result ? result.erreur : null;
  if (message && currentPlanRef(store) === action.repere) store.publish("planNotice", { message, repere: action.repere });
  return message;
}
