import type { PlanBox } from "@/lib/takeoff/plan-bring";
import type { PipeNetworkCode } from "@/lib/takeoff/trade-keys";
import { pluralCount } from "@/lib/text/plural";
import { STROKE_UNITS, type QuestionPageStrokes, type ReviewAnswerCommand, type ReviewQuestionsView } from "@/lib/takeoff/vectors/review-questions-contracts";

// What « Réseaux à nommer » shows of a takeoff's questions (review-questions-contracts.ts): one entry per drawing convention, open,
// answered or set aside, and how the entry shown follows an answer, another member's change or a tap on the plan.

export type QuestionEntry =
  | ({ kind: "question" } & ReviewQuestionsView["questions"][number])
  | ({ kind: "answered" } & ReviewQuestionsView["answered"][number])
  | ({ kind: "aside" } & ReviewQuestionsView["aside"][number]);
export type QuestionTarget = QuestionEntry["targets"][number];
export type QuestionPen = QuestionEntry["pen"];
export type QuestionAnswer = NonNullable<ReviewAnswerCommand["answer"]>;
type PageStrokes = QuestionPageStrokes["strokes"];

/** Every entry, in the order the panel lists them. */
export function questionEntries(view: ReviewQuestionsView): QuestionEntry[] {
  return [
    ...view.questions.map((entry) => ({ kind: "question" as const, ...entry })),
    ...view.answered.map((entry) => ({ kind: "answered" as const, ...entry })),
    ...view.aside.map((entry) => ({ kind: "aside" as const, ...entry })),
  ];
}

/** The entry that draws one of these pens on one of these sheets: an entry's id changes once its first sheet is answered. */
export function entryDrawing(entries: readonly QuestionEntry[], targets: readonly QuestionTarget[]): QuestionEntry | null {
  const pens = new Set(targets.flatMap(({ page, groups }) => groups.map((group) => `${page} ${group}`)));
  return entries.find((entry) => entry.targets.some(({ page, groups }) => groups.some((group) => pens.has(`${page} ${group}`)))) ?? null;
}

/**
 * What the panel shows once an answer is kept. A question answered gives way to what it left open (a sheet it was told
 * to spare), else to the question that took its rank, else to the first. Any other gesture stays on the same strokes.
 */
export function entryAfter(before: ReviewQuestionsView, after: ReviewQuestionsView, asked: QuestionEntry, command: ReviewAnswerCommand): QuestionEntry | null {
  const entries = questionEntries(after);
  if (asked.kind !== "question" || command.answer === null) return entryDrawing(entries, command.targets);
  const questions = entries.filter((entry) => entry.kind === "question");
  const sent = new Set(command.targets.map(({ page }) => page));
  const rank = before.questions.findIndex(({ id }) => id === asked.id);
  return entryDrawing(questions, asked.targets.filter(({ page }) => !sent.has(page))) ?? questions[rank] ?? questions[0] ?? null;
}

/** An entry's strokes on a sheet, laid end to end; null when the reading keeps none of them. */
export function entryStrokes(entry: QuestionEntry, page: string | null, strokes: PageStrokes) {
  const drawn = (entry.targets.find((target) => target.page === page)?.groups ?? []).flatMap((group) => strokes[group] ? [strokes[group]] : []);
  return drawn.length ? { cut: drawn.some(({ cut }) => cut), at: drawn.flatMap(({ at }) => at) } : null;
}

/** The part of the sheet strokes take, or null without strokes. */
export function strokesBox(at: readonly number[]): PlanBox | null {
  if (at.length < 4) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let index = 0; index < at.length; index += 2) {
    x0 = Math.min(x0, at[index]);
    x1 = Math.max(x1, at[index]);
    y0 = Math.min(y0, at[index + 1]);
    y1 = Math.max(y1, at[index + 1]);
  }
  return { x0: x0 / STROKE_UNITS, y0: y0 / STROKE_UNITS, x1: x1 / STROKE_UNITS, y1: y1 / STROKE_UNITS };
}

export type AnswersLeft = { words: string; end: string; go: string; href: string };
/**
 * What is left to do with the answers a takeoff does not count, and where; null: nothing, or not by this member. A new reading of the plan counts them, at its own price. A plan read against the affaire's list has its lengths by item:
 * « Couleur du réseau » takes them there at once, from the networks named here; what is no pipe leaves nothing to take.
 */
export function answersLeft(view: ReviewQuestionsView, { rereadHref, postsHref }: { rereadHref: string | null; postsHref: string | null }): AnswersLeft | null {
  if (!view.can_answer || view.waiting === 0) return null;
  if (!postsHref) return rereadHref === null ? null : { words: `${pluralCount(view.waiting, "réponse")} ${view.waiting > 1 ? "attendent" : "attend"} une nouvelle analyse.`,
    end: "C’est répondu. Une nouvelle analyse du plan en tiendra compte.", go: "Relire le plan", href: rereadHref };
  const named = view.answered.filter(({ answer, counted }) => answer !== "autre" && !counted).length;
  return named === 0 ? null : { words: `${pluralCount(named, "longueur")} à prendre dans les postes.`,
    end: "C’est répondu. Prenez ces longueurs dans les postes.", go: "Ouvrir les postes", href: postsHref };
}

/** How far a kind of entry counts from a tap: what waits for an answer comes before what lies along it, set aside. */
const REACH = { question: 1, answered: 1.5, aside: 2 } as const;
/** The part of the reach under which every stroke is under the finger alike. */
const UNDER_FINGER = 1 / 3;

/** The entry of the stroke a tap is for, `within` this far of a point of the sheet; point, size and reach in sheet points. */
export function entryAt(entries: readonly QuestionEntry[], page: string, strokes: PageStrokes, point: { x: number; y: number },
  size: { width: number; height: number }, within: number): QuestionEntry | null {
  let nearest = Infinity, found: QuestionEntry | null = null;
  const across = size.width / STROKE_UNITS, down = size.height / STROKE_UNITS;
  for (const entry of entries) {
    const at = entryStrokes(entry, page, strokes)?.at ?? [];
    let gap = Infinity;
    for (let index = 0; index + 3 < at.length; index += 4) {
      const x0 = at[index] * across, y0 = at[index + 1] * down, dx = at[index + 2] * across - x0, dy = at[index + 3] * down - y0;
      const length = dx * dx + dy * dy;
      const along = length === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - x0) * dx + (point.y - y0) * dy) / length));
      gap = Math.min(gap, Math.hypot(point.x - x0 - along * dx, point.y - y0 - along * dy));
    }
    const far = Math.max(gap, within * UNDER_FINGER) * REACH[entry.kind];
    if (gap <= within && far < nearest) [nearest, found] = [far, entry];
  }
  return found;
}

/** Every pipe network, as a plumber looks for one. */
export const NETWORK_GROUPS: ReadonlyArray<{ label: string; codes: readonly PipeNetworkCode[] }> = [
  { label: "Eau", codes: ["EF", "ECS", "RECS", "EFA"] },
  { label: "Évacuation", codes: ["EU", "EV", "EUV", "EP", "VP", "COND", "EUG", "EUH", "EUR"] },
  { label: "Gaz et incendie", codes: ["GAZ", "RIA", "CS", "SPK"] },
  { label: "Chauffage et froid", codes: ["HW", "HW-S", "HW-R", "CHW", "CHW-S", "CHW-R", "GLY", "GLY-S", "GLY-R", "HRC", "HRC-S", "HRC-R", "CW", "CW-S", "CW-R"] },
];

const HUES: ReadonlyArray<readonly [below: number, name: string]> = [[15, "rouge"], [45, "orange"], [70, "jaune"], [165, "vert"],
  [185, "turquoise"], [200, "bleu clair"], [255, "bleu"], [285, "violet"], [330, "magenta"], [345, "rose"], [361, "rouge"]];

function colourName(colour: string): string {
  const digits = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(colour);
  if (!digits) return "à motif";
  const [red, green, blue] = digits.slice(1).map((part) => Number.parseInt(part, 16) / 255);
  const most = Math.max(red, green, blue), least = Math.min(red, green, blue), spread = most - least;
  if (spread < 0.1) return most < 0.25 ? "noir" : least > 0.92 ? "blanc" : "gris";
  const turn = most === red ? (green - blue) / spread : most === green ? 2 + (blue - red) / spread : 4 + (red - green) / spread;
  const hue = (turn * 60 + 360) % 360, name = HUES.find(([below]) => hue < below)?.[1] ?? "rouge";
  return most < 0.7 && (name === "orange" || name === "jaune") ? hue < 50 ? "marron" : "kaki" : name;
}

/** The colour that shows a pen on paper: its first one that is not white. */
export const penColour = ({ colors }: QuestionPen) => colors.find((colour) => colour.startsWith("#") && colourName(colour) !== "blanc");

/** Its dashes as a sample shows them, in pixels, whatever the plan's scale; none for a plain line. */
export function penDashes({ dash }: QuestionPen): string | undefined {
  const lengths = (dash?.split("@")[0] ?? "").split(",").map(Number).filter((length) => length > 0);
  const step = Math.max(0.6, Math.min(3, 14 / lengths.reduce((sum, length) => sum + length, 0)));
  return lengths.length ? lengths.map((length) => length * step).join(" ") : undefined;
}

const signature = ({ colors, width, dash, layer }: QuestionPen) => JSON.stringify([colors, width, dash, layer]);

/**
 * How the member names each entry's pen: its colours and its dashes, as its sample shows them (« Magenta tireté »). Pens
 * that would read alike are told apart by their width (« Gris fin », « Gris épais »), else by a number. Read over all the
 * entries, so that a name holds whatever the answers move from one list to the other.
 */
export function penNames(entries: readonly QuestionEntry[]): (pen: QuestionPen) => string {
  const alike = new Map<string, Map<string, QuestionPen>>();
  for (const { pen } of entries) {
    const words = penWords(pen), key = `${words.colour}${words.dash}`;
    if (!alike.has(key)) alike.set(key, new Map());
    alike.get(key)?.set(signature(pen), pen);
  }
  const names = new Map<string, string>();
  for (const pens of alike.values()) {
    const sorted = [...pens].sort(([a, one], [b, two]) => one.width - two.width || (a < b ? -1 : 1));
    const thinner = sorted.length === 2 && sorted[1][1].width >= 1.5 * sorted[0][1].width;
    sorted.forEach(([key, pen], rank) => {
      const { colour, dash } = penWords(pen);
      names.set(key, sorted.length === 1 ? `${colour}${dash}` : thinner ? `${colour} ${rank === 0 ? "fin" : "épais"}${dash}` : `${colour}${dash} ${rank + 1}`);
    });
  }
  return (pen) => {
    const { colour, dash } = penWords(pen);
    return names.get(signature(pen)) ?? `${colour}${dash}`;
  };
}

function penWords({ colors, dash }: QuestionPen): { colour: string; dash: string } {
  const names = [...new Set(colors.map(colourName))];
  const words = names.length === 0 ? "trait" : names.length > 2 ? "plusieurs couleurs" : names.join(" et ");
  return { colour: words[0].toLocaleUpperCase("fr") + words.slice(1), dash: dash ? " tireté" : "" };
}
