import { sha256Hex } from "@/lib/takeoff/sha256";
import type { TilePicture } from "./grid";
import type { ObjectKind } from "./kinds";
import { OBJECT_READER } from "./reader";

/**
 * What the model reads for one zone, in order. The constant part (rules, then the book) comes first and is the same,
 * byte for byte, for every zone of a reading: the provider keeps it from one zone to the next. The zone comes last.
 */

/** Changes with any word below: a reading records the version it was made with. */
export const OBJECT_PROMPT_VERSION = "objets-1";

export type PromptPart =
  /** `endOfPrefix`: the last block of the constant part. */
  | { type: "text"; text: string; endOfPrefix?: true }
  /** PNG, raw base64. */
  | { type: "image"; data: string; width: number; height: number };

/** One way a kind is drawn in this job: its framed picture, and the sentence that says what to recognise. */
export type BookExample = { sentence: string; data: string; width: number; height: number };
export type BookKind = Pick<ObjectKind, "key" | "label" | "counts" | "excludes"> & { examples: readonly BookExample[] };

const sentence = (text: string) => text.trim().replace(/\.$/, "");

const INTRODUCTION = "Tu es métreur en plomberie, chauffage et ventilation. Tu relèves les objets dessinés sur un morceau de plan vu de dessus. "
  + "Voici les sortes, avec la règle validée par la personne qui mesure.";
const EXAMPLES = "Exemples de cette affaire, l'objet est entouré de rose. Ils viennent d'autres endroits. "
  + "L'absence d'un exemple ne dit rien de la présence de la sorte.";
const INSTRUCTIONS = "Relève chaque objet dont le centre est dans le cadre rose, rien dans la marge grise. "
  + "Beaucoup de morceaux n'ont aucun objet : répondre zéro est normal, n'invente rien. Place le point au milieu du symbole, pas sur l'étiquette. "
  + "Un objet dessiné deux fois au même endroit compte une fois. "
  + "Un objet douteux se rend avec une confiance basse, il n'est pas passé sous silence. "
  + "`nombres` donne pour chaque sorte le nombre que tu mettrais dans ton métré, zéros compris. Fin du carnet.";

/** The constant part: the rules, the book, the instructions. `kinds` holds the enabled kinds only. */
export function bookParts(kinds: readonly BookKind[]): PromptPart[] {
  const rules = kinds.map(({ key, label, counts, excludes }) =>
    `${key} · ${label}. On compte : ${sentence(counts)}.${excludes.trim() ? ` On ne compte pas : ${sentence(excludes)}.` : ""}`);
  const examples = kinds.flatMap(({ key, examples: own }) => own.flatMap(({ sentence: text, data, width, height }): PromptPart[] => [
    { type: "text", text: `Exemple, ${key} : ${sentence(text)}.` }, { type: "image", data, width, height }]));
  return [
    { type: "text", text: [INTRODUCTION, ...rules].join("\n") },
    ...(examples.length > 0 ? [{ type: "text" as const, text: EXAMPLES }, ...examples] : []),
    { type: "text", text: INSTRUCTIONS, endOfPrefix: true },
  ];
}

/** The part of one zone: where its frame lies in the picture, then the picture. */
export function tileParts({ width, height, framePx }: Pick<TilePicture, "width" | "height" | "framePx">, data: string): PromptPart[] {
  const [x0, y0, x1, y1] = framePx.map(Math.round);
  return [
    { type: "text", text: `Image de ${width} x ${height} pixels, ${OBJECT_READER.pxPerM} pixels par mètre réel. Cadre rose de (${x0}, ${y0}) à (${x1}, ${y1}). `
      + "Les coordonnées partent du coin haut gauche de l'image entière, pas du cadre. Recopie le code imprimé dans la marge." },
    { type: "image", data, width, height },
  ];
}

/** Characters no reader mistakes for one another in print (no B8, G6, I1, O0Q, S5, Z2). */
const CODE_LETTERS = "ACDEFHJKLMNPRTUVWXY3479";

/**
 * The code printed in a zone's margin: copied back, it proves that the answer is about this picture. It depends on the
 * reading (`seed`) and no two zones of a reading share one.
 */
export function zoneCodes(seed: string, count: number): string[] {
  const codes = new Set<string>();
  for (let draw = 0; codes.size < count; draw += 1) {
    const hash = sha256Hex(`${seed}:${draw}`);
    codes.add(Array.from({ length: 4 }, (_, i) => CODE_LETTERS[Number.parseInt(hash.slice(i * 4, i * 4 + 4), 16) % CODE_LETTERS.length]).join(""));
  }
  return [...codes];
}
