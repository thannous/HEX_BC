import { vectorGeometrySegments } from "@/lib/takeoff/plan-bring";
import type { DrawingCheckView, DrawingDoubtView } from "@/lib/takeoff/sheet-look/check-contracts";
import { SHEET_LOOK_FAILURES } from "@/lib/takeoff/sheet-look/contracts";
import { DRAWING_CHECK, type CheckObject } from "@/lib/takeoff/sheet-look/reader";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
import { STROKE_UNITS } from "@/lib/takeoff/vectors/review-questions-contracts";
import { plural } from "@/lib/text/plural";
import { euros, isRunning } from "../../sheet-look/look-price";

/**
 * What the check of a drawing says, in words. Never « compté »: most of these lines are not in the takeoff yet. Never « rien à
 * signaler »: Claude saw a part of the sheet, and the member reads which.
 */

type VectorPage = TakeoffVectorReadingResponse["pages"][number];
export type DrawingFound = NonNullable<DrawingCheckView["found"]>;

const FIGURE = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 }), AND = new Intl.ListFormat("fr"), OR = new Intl.ListFormat("fr", { type: "disjunction" });
const metres = (value: number) => `${FIGURE.format(value)}\u00a0m`;
/** Of the doubts that are not listed: lengths counted several times are too high, and this sums them too. */
const about = (value: number) => (value < 1 ? "moins de 1\u00a0m" : `environ ${FIGURE.format(Math.round(value))}\u00a0m`);

const RESEMBLES: Record<Exclude<CheckObject, "légende" | "schéma">, string> = {
  cadre: "à des cadres d’étiquettes", "trait de rappel": "à des traits de rappel", flèche: "à des flèches", "axe ou coupe": "à des axes ou des coupes",
  "gaine d’air": "à une gaine d’air", bâtiment: "à des traits du bâtiment", appareil: "à des appareils",
};
/** What is drawn off the plan makes a doubt of its own: it holds nothing else. */
const OFF_PLAN = { légende: "de la légende", schéma: "d’un schéma" } as const;
const isOffPlan = (seen: CheckObject): seen is keyof typeof OFF_PLAN => seen in OFF_PLAN;

const QUESTIONS: Record<DrawingDoubtView["kind"], string> = { not_pipe: "Est-ce du tuyau ?", repeated: "En double ?", other_network: "Est-ce le bon réseau ?" };

const geometryOf = (page: VectorPage, id: string) => page.items.find((item) => item.takeoff_item_id === id)?.geometry;
const networkOf = (page: VectorPage, id: string) => geometryOf(page, id)?.network ?? null;
const lineOf = (page: VectorPage, id: string) => ["la ligne", networkOf(page, id)].filter(Boolean).join(" ");

/**
 * One doubt: its question, what makes it one, and the lines it is about. Of one line, its share is said: the member decides the whole
 * of it, and « Exclure » would take away the good strokes with the others.
 */
export function doubtText(page: VectorPage, { kind, seen, network, lines }: DrawingDoubtView) {
  const networks = [...new Set(lines.flatMap(({ id }) => networkOf(page, id) ?? []))], as = networks.length > 0 ? ` en ${AND.format(networks)}` : "";
  const length = lines.reduce((sum, line) => sum + (line.metres ?? 0), 0), whole = lines.length === 1 ? geometryOf(page, lines[0].id)?.length_m ?? null : null;
  const isWhole = whole !== null && whole - length < 0.1, many = !isWhole && Math.round(length * 10) >= 20;
  const measured = isWhole ? `Toute ${lineOf(page, lines[0].id)}, ${metres(whole)},` : whole !== null ? `${metres(length)} sur les ${metres(whole)} mesurés de ${lineOf(page, lines[0].id)}`
    : `${metres(length)} ${many ? "mesurés" : "mesuré"}${as}`, seem = many ? "semblent" : "semble";
  const looks = seen?.some(isOffPlan) ? `${seem} faire partie ${OR.format(seen.filter(isOffPlan).map((one) => OFF_PLAN[one]))}`
    : seen ? `${many ? "ressemblent" : "ressemble"} ${OR.format(seen.flatMap((one) => (isOffPlan(one) ? [] : RESEMBLES[one])))}` : `ne ${seem} pas être du tuyau`;
  return { question: QUESTIONS[kind], sentence: kind === "repeated" ? `Des traits mesurés${as} se longent de très près : à vérifier.`
    : kind === "other_network" ? `${measured} ${seem} être${network ? ` en ${network}` : " d’un autre réseau"}.` : `${measured} ${looks}.` };
}

/** The button of one line of a doubt that holds several. */
export const lineText = (page: VectorPage, { id, metres: length }: DrawingDoubtView["lines"][number]) => [`Ouvrir ${lineOf(page, id)}`, length !== null && metres(length)].filter(Boolean).join(", ");

/** What the listed doubts leave to say, a sentence each. */
export function leftText({ doubts, tooMany, changed, waiting, others }: DrawingFound) {
  if (tooMany) return [`${others.count === 1 ? `Un seul doute porte sur plus de la moitié du tracé, ${about(others.metres)}`
    : `Trop de doutes pour les lister : ${others.count}, ${about(others.metres)} en tout`}. Vérifiez d’abord les réseaux et l’échelle de cette feuille.`];
  const other = doubts.length > 0 ? " autre" : "", some = doubts.length > 0 ? " autres" : "";
  return [
    // Beside a doubt that waits, or one that was there, « aucun doute » would be false.
    !doubts.length && !waiting && !changed && (others.count > 0 ? `Aucun doute d’au moins ${DRAWING_CHECK.minDoubt_m}\u00a0m.` : "Aucun doute sur ce que Claude a pu juger."),
    changed > 0 && `${plural(changed, "doute n’est plus affiché", "doutes ne sont plus affichés")} : des lignes ont changé ou ont été acceptées depuis.`,
    waiting > 0 && `${waiting}${waiting > 1 ? `${some} doutes attendent` : `${other} doute attend`} : ce métré en montre déjà ${DRAWING_CHECK.maxDoubtsOfReading}, plus longs.`,
    others.count > 0 && `${others.count}${others.count > 1 ? `${some} doutes non listés` : `${other} doute non listé`}, ${about(others.metres)}${others.count > 1 ? " en tout" : ""}.`,
  ].filter((text) => text !== false);
}

/** What to do with the doubts listed, right or wrong. Including a line answers nothing, and a doubt about several stays for those left. No other screen changes a network, and of a
 *  takeoff priced by the affaire's list (`itemList`), the complete review gives way to the detail of the postes. */
export const wayOut = (doubts: readonly DrawingDoubtView[], itemList: boolean) => `Doute juste : corrigez la quantité, ou excluez la ligne s’il n’en reste rien.${
  !itemList && doubts.some(({ kind }) => kind === "other_network") ? " Mauvais réseau sur toute la ligne : incluez-la, puis renommez-la dans la revue complète." : ""} Doute faux : incluez puis acceptez ${doubts.some(({ lines }) => lines.length > 1) ? "chacune de ses lignes" : "la ligne"}, il disparaît.`;

/** What was looked at: only the lines without a size are asked about, so a part of the sheet is how a good check ends. `isUnsure`: of most of it, Claude is not sure. */
export function coverageText({ lengths: { shown, asked, unsure } }: DrawingFound) {
  const seen = `les ${metres(shown)} d’eau et de gaz qu’il a vus`;
  return { isUnsure: 2 * unsure > asked, text: `Claude a contrôlé ${shown - asked < 0.1 ? `${seen}.` : `${metres(asked)} sans diamètre, sur ${seen}. Le reste n’est pas contrôlé.`}${
    unsure < 0.1 ? "" : ` Sans avis sûr : ${metres(unsure)}.`}` };
}

/** Where a checked sheet stands, in a word: what is to look at there, else how its last check ended. */
export const standing = ({ state, found }: DrawingCheckView) => (isRunning({ state }) ? "en cours" : found?.doubts.length ? plural(found.doubts.length, "doute")
  : found?.tooMany || found?.waiting ? "à voir" : state === "failed" ? "échoué" : "fait");

/** Why the last check brought nothing, with what it cost when that is known. */
export const failureText = ({ failure, costEuroCents }: DrawingCheckView) => SHEET_LOOK_FAILURES[failure ?? "FAILED"].replace(/\.$/, costEuroCents ? ` (${euros(costEuroCents)}).` : ".");

/** The places of a doubt's strokes on its sheet, as the plan lights them: the line's own segments, at the scale they were measured at. */
export function strokesAt(page: VectorPage, { lines }: DrawingDoubtView): number[] {
  return lines.flatMap(({ id, strokes }) => {
    const geometry = geometryOf(page, id), segments = geometry && vectorGeometrySegments(geometry, page.reading);
    return strokes.flatMap((index) => {
      const at = segments?.[index];
      return at ? [at.x0, at.y0, at.x1, at.y1].map((value) => value * STROKE_UNITS) : [];
    });
  });
}

/** What a doubt is about: read again, the same one is still there. */
export const doubtKey = ({ kind, network, lines }: DrawingDoubtView) => JSON.stringify([kind, network, lines.map(({ id, strokes }) => [id, strokes])]);
