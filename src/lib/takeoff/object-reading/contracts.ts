import { z } from "zod";

import { MAX_CEILING_CENTS } from "@/lib/ai/request-ceilings";
import {
  takeoffResponseCountSchema as count,
  takeoffResponseTimestampSchema as timestamp,
  takeoffResponseUuidSchema as uuid,
} from "@/lib/takeoff/response-contracts";
import type { UnreadReason } from "./answer";
import { OBJECT_KIND_KEY } from "./kinds";
import type { ObjectDoubt } from "./merge";
import { OBJECT_READER } from "./reader";

/**
 * « Compter les objets », as the server and the screen exchange it: the book of an affaire, what a reading will send and
 * cost, its launch, its progress, what became of its finds. The database (20261223040000_takeoff_object_reading.sql,
 * 20261223064000_takeoff_object_marks.sql) decides every gesture again.
 * Boxes, frames and points are on the displayed page, normalised to 0..1 from its top left.
 */

export const OBJECT_BOOK_LIMITS = { kinds: 24, examplesPerKind: 8, examples: 30, masks: 40, label: 80, rule: 400, sentence: 300 } as const;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const page = z.number().int().min(1).max(100_000);
const unit = z.number().min(0).max(1);
/** The database takes neither a null character nor half a surrogate pair: they are left out, no book nor paid answer is refused for one. */
const storable = z.string().transform((text) => text.replaceAll("\0", "").replace(/\p{Surrogate}/gu, ""));
const words = (max: number, min = 1) => storable.pipe(z.string().trim().min(min, "Ce texte est à remplir.").max(max, `Ce texte est trop long : ${max} caractères au plus.`));
const box = z.tuple([unit, unit, unit, unit]).refine(([x0, y0, x1, y1]) => x1 > x0 && y1 > y0, { message: "Ce cadre n’a pas d’étendue sur le plan." });

/** A picture of the book is a place on a plan, cut again from the very same bytes: no image is stored. */
const example = z.strictObject({ planFileId: uuid, sha256, page, box, sentence: words(OBJECT_BOOK_LIMITS.sentence) });
const kindKey = z.string().regex(OBJECT_KIND_KEY);
const kind = z.strictObject({
  key: kindKey,
  label: words(OBJECT_BOOK_LIMITS.label),
  counts: words(OBJECT_BOOK_LIMITS.rule),
  excludes: words(OBJECT_BOOK_LIMITS.rule, 0),
  /** The poste that receives the count, or null: « Sans poste ». */
  itemId: uuid.nullable(),
  enabled: z.boolean(),
  examples: z.array(example).max(OBJECT_BOOK_LIMITS.examplesPerKind, `Gardez ${OBJECT_BOOK_LIMITS.examplesPerKind} exemples au plus par sorte.`),
});

/**
 * The book as read and as sent back. `revision`: the one seen, 0 for an affaire without a book. What a person can get
 * wrong has its sentence, for the screen that checks the book before it sends it.
 */
export const objectBookSchema = z.strictObject({
  revision: count,
  kinds: z.array(kind).max(OBJECT_BOOK_LIMITS.kinds, `Gardez ${OBJECT_BOOK_LIMITS.kinds} sortes au plus.`)
    .refine((kinds) => new Set(kinds.map(({ key }) => key)).size === kinds.length, { message: "Cette sorte est déjà dans le carnet." })
    .refine((kinds) => kinds.reduce((sum, { examples }) => sum + examples.length, 0) <= OBJECT_BOOK_LIMITS.examples,
      { message: `Gardez ${OBJECT_BOOK_LIMITS.examples} exemples au plus.` }),
  /** What is painted white before anything is sent: title block, legend, names. */
  masks: z.array(z.strictObject({ sha256, page, box })).max(OBJECT_BOOK_LIMITS.masks, `Gardez ${OBJECT_BOOK_LIMITS.masks} zones masquées au plus.`),
});
export type ObjectBook = z.infer<typeof objectBookSchema>;
/** Names a framed place: the pictures of the book are given under it. */
export const exampleKey = ({ sha256: plan, page: on, box: [x0, y0, x1, y1] }: Pick<ObjectBook["kinds"][number]["examples"][number], "sha256" | "page" | "box">) =>
  [plan, on, x0, y0, x1, y1].join(":");
/** The examples of the book cut to their frames, a PNG in base64 each; null: its plan is gone or cannot be drawn, the example is to be framed again. */
export const objectBookPicturesSchema = z.record(z.string(), z.string().nullable());
/** The book as a reading keeps it, from its launch: only what is masked later on reaches it. */
export const sealedObjectBookSchema = objectBookSchema.omit({ revision: true });

/** A ceiling as it is offered: up to the next half euro, an amount one can say. */
export const roundCeiling = (cents: number) => Math.ceil(cents / 50) * 50;

const zone = { tile: count, frame: box, denominator: z.number().positive() };
const connectionId = z.string().min(1).max(200);
const euroCents = z.number().int().positive().max(MAX_CEILING_CENTS);

/** What the person reads before they launch: the zones sent (`waiting`), the price expected and the ceiling offered. */
export const objectReadingPreviewSchema = z.strictObject({
  planFileId: uuid, page, bookRevision: count.min(1), connectionId,
  tiles: z.array(z.strictObject({ ...zone, state: z.enum(["waiting", "blank"]) })),
  examples: count,
  estimateEuroCents: euroCents, ceilingEuroCents: euroCents,
  /** The most the company allows. */
  maxCeilingEuroCents: euroCents,
});
export type ObjectReadingPreview = z.infer<typeof objectReadingPreviewSchema>;

/** A page of a plan, by its very bytes, whichever copy of it is open: how a reading is found again. As sent in an address. */
export const objectReadingSheetSchema = z.strictObject({ sha256, page: z.coerce.number().pipe(page) });
export type ObjectReadingSheet = z.infer<typeof objectReadingSheetSchema>;

/** What the person confirms: their key as it was shown, and the most the whole reading may cost. */
const payment = { expectedConnectionId: connectionId, ceilingEuroCents: euroCents };

/** The launch: what was shown (the book, the price, the key), refused when it has changed since. `intentKey`: a launch sent again is the same reading. */
export const objectReadingLaunchSchema = z.strictObject({ planFileId: uuid, page, bookRevision: count.min(1), estimateEuroCents: euroCents, ...payment, intentKey: uuid });
export type ObjectReadingLaunch = z.infer<typeof objectReadingLaunchSchema>;

/** What a sheet is asked: what reading it would send and cost, or to be read. */
export const objectReadingRequestSchema = z.discriminatedUnion("action", [
  /** `readingId`: what is left of a reading already there, priced with its own book and zones, whatever the affaire's book became. */
  z.strictObject({ action: z.literal("preview"), planFileId: uuid, page, readingId: uuid.optional() }),
  objectReadingLaunchSchema.extend({ action: z.literal("launch") }),
]);
export type ObjectReadingRequest = z.infer<typeof objectReadingRequestSchema>;

/**
 * A new ceiling, once the first one is reached or no longer leaves room for a zone, as after MergeOne was closed with
 * zones on their way. What the reading already cost and holds counts against it. Null: the ceiling already confirmed.
 */
const resumed = { payment: z.strictObject(payment).nullable() };
/**
 * « Arrêter », « Reprendre » every zone that waits, or « Relire » the zones named and no other. `publish` proposes on
 * their postes the finds they do not have yet, free and from anywhere; `again`: the kinds of « Proposer quand même », whose
 * poste is already decided or verified.
 */
export const objectReadingCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("stop") }),
  z.strictObject({ action: z.literal("resume"), ...resumed }),
  z.strictObject({ action: z.literal("reread"), tiles: z.array(count).min(1).max(OBJECT_READER.maxTiles), ...resumed }),
  z.strictObject({ action: z.literal("publish"), again: z.array(kindKey).max(OBJECT_BOOK_LIMITS.kinds) }),
]);
export type ObjectReadingCommand = z.infer<typeof objectReadingCommandSchema>;

/** What a zone keeps of its last call: the answer as received, and what it is checked against (`readTileAnswer`). */
export const objectTileAnswerSchema = z.strictObject({
  code: z.string().min(1),
  picture: z.strictObject({ width: z.number().positive(), height: z.number().positive(), frame: z.tuple([z.number(), z.number(), z.number(), z.number()]) }),
  text: storable.nullable(),
  complete: z.boolean(),
});
export type ObjectTileAnswer = z.infer<typeof objectTileAnswerSchema>;

/**
 * Why a reading stopped before its end. « Reprendre » does not pay again for what was read. The first ones are said by
 * the database, the others by the process that reads.
 */
export const OBJECT_READING_STOPS = {
  PERSON: "La lecture a été arrêtée.",
  BUDGET_EXHAUSTED: "Le plafond est atteint.",
  CALL_OVER_BOUND: "Une zone a coûté plus que prévu.",
  PAYER_NOT_ELIGIBLE: "La personne qui paie n’a plus accès à cette affaire.",
  PLAN_REPLACED: "Le plan a été remplacé.",
  DISABLED: "Le comptage des objets a été désactivé.",
  KEY_REFUSED: "Votre clé API OpenAI ne permet plus cette lecture.",
  KEY_EMPTY: "Votre compte OpenAI a atteint sa limite de dépense.",
  PROVIDER_BUSY: "OpenAI ne répond pas : reprenez plus tard.",
  REQUEST_REJECTED: "OpenAI a refusé une zone : reprenez pour lire les autres.",
  PICTURE_REDUCED: "OpenAI réduit les images du plan : rien d’autre n’a été envoyé.",
  FAILED: "La lecture s’est interrompue : reprenez-la.",
} as const;
export type ObjectReadingStop = keyof typeof OBJECT_READING_STOPS;

const unreadReason = z.enum(["truncated", "invalid", "contradiction", "code", "lost", "image_missing", "refused", "stopped"] satisfies UnreadReason[]);
const doubt = z.enum(["confidence", "outside_frame", "same_object", "other_kind"] satisfies ObjectDoubt[]);

/** Why the finds of a kind are not proposed on a poste. The last two are the person's own decision: « Proposer quand même ». */
export const OBJECT_KIND_HOLDS = {
  no_poste: "Sans poste.",
  off: "Cette sorte n’est plus comptée.",
  poste_removed: "Ce poste a été supprimé.",
  not_on_sheet: "Ce poste n’est pas ouvert sur cette feuille.",
  plan_replaced: "Le plan a été remplacé.",
  not_counted: "Ce poste ne se compte pas en unités.",
  sent: "Ce plan est déjà envoyé au devis.",
  not_ready: "L’analyse de ce plan n’est pas terminée.",
  decided: "Déjà décidé.",
  verified: "Déjà vérifié.",
} as const;
export type ObjectKindHold = keyof typeof OBJECT_KIND_HOLDS;

/** A reading as the screen follows it. */
export const objectReadingStatusSchema = z.strictObject({
  id: uuid, planFileId: uuid, page,
  /**
   * `interrupted`: not ended, but nothing reads it any more (its lease has ended). « Reprendre » for who pays, « Arrêter »
   * for whoever may write in the affaire: until one of them, the sheet cannot be launched again.
   */
  state: z.enum(["reading", "interrupted", "stopped", "done"]),
  stopReason: z.enum(Object.keys(OBJECT_READING_STOPS) as [ObjectReadingStop, ...ObjectReadingStop[]]).nullable(),
  /** The member who started it, whose key pays: the only one who may resume it or have a zone read again. */
  mine: z.boolean(),
  tiles: z.array(z.strictObject({
    ...zone,
    state: z.enum(["waiting", "blank", "read", "unread"]),
    unreadReason: unreadReason.nullable(),
    /** « Relire » is still possible: a zone is sent twice at most. */
    mayReread: z.boolean(),
  })),
  /** The finds, merged (`mergeTiles`). A point asked because it lies outside its frame may lie just off the page. */
  objects: z.array(z.strictObject({ kind: z.string(), point: z.strictObject({ x: z.number(), y: z.number() }), confidence: unit, doubt: doubt.nullable(), tile: count, rank: count })),
  /**
   * What became of each kind that was read, for « Résultat ». The poste is the one of the affaire's present book. The finds
   * are proposed when the reading ends and when the book links a kind: `toPropose` left without a `held` on an ended
   * reading means that it could not be done, and `publish` does it.
   */
  kinds: z.array(z.strictObject({
    key: kindKey, label: z.string(),
    /** The finds, and those of them that are questions. */
    objects: count, questions: count,
    itemId: uuid.nullable(), poste: z.string().nullable(),
    /** The finds its poste does not have yet, neither as a mark nor among those a person took away; and why not. */
    toPropose: count,
    held: z.enum(Object.keys(OBJECT_KIND_HOLDS) as [ObjectKindHold, ...ObjectKindHold[]]).nullable(),
    /** The marks that wait for a person on its poste, on this sheet; `checked`: none does, and the person ended there. */
    toCheck: count, checked: z.boolean(),
  })),
  /** Every zone read came back empty: the sheet is to be read again, never zero. */
  nothing: z.boolean(),
  /** What it cost, what the answers of unknown cost may add to it, and the most both may reach. */
  costNanoUsd: count, heldNanoUsd: count, ceilingNanoUsd: count,
  createdAt: timestamp, finishedAt: timestamp.nullable(),
});
export type ObjectReadingStatus = z.infer<typeof objectReadingStatusSchema>;

/** Why nothing was started, resumed or saved: the sentence the person reads. The first part is raised by the database. */
export const OBJECT_READING_REFUSALS = {
  TAKEOFF_OBJECTS_DISABLED: "Le comptage des objets n’est pas ouvert à votre entreprise.",
  TAKEOFF_OBJECTS_FORBIDDEN: "Vous ne pouvez pas compter les objets de cette affaire.",
  TAKEOFF_OBJECTS_INVALID: "Cette demande n’est plus valable : rechargez la page.",
  TAKEOFF_OBJECTS_NOT_FOUND: "Cette lecture n’existe plus.",
  TAKEOFF_OBJECTS_BOOK_STALE: "Le carnet a été modifié ailleurs : rechargez-le.",
  TAKEOFF_OBJECTS_BOOK_CHANGED: "Le carnet a changé, relisez-le.",
  TAKEOFF_OBJECTS_SHEET_CHANGED: "La feuille a changé : vérifiez son nouveau prix.",
  TAKEOFF_OBJECTS_NO_KIND: "Choisissez au moins une sorte à compter.",
  TAKEOFF_OBJECTS_PLAN_UNKNOWN: "Ouvrez d’abord ce plan dans le métré.",
  TAKEOFF_OBJECTS_PLAN_REPLACED: "Le plan a été remplacé.",
  TAKEOFF_OBJECTS_RUNNING: "Une lecture de cette feuille est déjà en cours.",
  TAKEOFF_OBJECTS_HELD: "Les dernières zones arrivent : réessayez dans quelques minutes.",
  TAKEOFF_OBJECTS_INTENT_CONFLICT: "Cette lecture a déjà été lancée avec d’autres réglages : rechargez la page.",
  TAKEOFF_OBJECTS_NOT_PAYER: "Seule la personne qui a lancé cette lecture peut la reprendre : elle se paie avec sa clé.",
  TAKEOFF_OBJECTS_ATTEMPTS_SPENT: "Cette zone a déjà été lue deux fois : comptez-la à la main.",
  TAKEOFF_OBJECTS_MARKS_CHANGED: "Les repères viennent de changer : réessayez.",
  TAKEOFF_OBJECTS_POSTE_UNKNOWN: "Ce poste n’est pas dans cette affaire : choisissez-en un autre.",
  TAKEOFF_OBJECTS_NOT_LOCAL: "Ouvrez MergeOne sur votre ordinateur pour lire cette feuille.",
  TAKEOFF_OBJECTS_KEY_REQUIRED: "Cette lecture se paie avec votre clé API OpenAI.",
  TAKEOFF_OBJECTS_SCALE_REQUIRED: "L’échelle de la feuille n’est pas connue.",
  TAKEOFF_OBJECTS_TOO_MANY_ZONES: `Masquez ce qui n’est pas à lire : ${OBJECT_READER.maxTiles} zones au plus.`,
  TAKEOFF_OBJECTS_NOTHING_TO_READ: "Il n’y a rien à lire sur cette feuille.",
  TAKEOFF_OBJECTS_CEILING_TOO_HIGH: "Ce plafond dépasse le maximum de votre entreprise.",
  TAKEOFF_OBJECTS_IMAGE_MISSING: "Une image de cette feuille ne peut pas être dessinée : comptez-la à la main.",
  TAKEOFF_OBJECTS_EXAMPLE_GONE: "Le plan d’un exemple n’est plus disponible : encadrez-le de nouveau.",
  TAKEOFF_OBJECTS_EXAMPLE_UNDRAWN: "Une image de la page d’un exemple ne peut pas être dessinée : encadrez cet exemple ailleurs.",
  TAKEOFF_OBJECTS_READER_CHANGED: "La lecture automatique a changé depuis : lancez une nouvelle lecture.",
} as const;
export type ObjectReadingRefusal = keyof typeof OBJECT_READING_REFUSALS;

/** The refusal a database error names, when it is one of these. */
export function objectReadingRefusal(message: string | null | undefined): ObjectReadingRefusal | null {
  const code = message?.trim() ?? "";
  return Object.hasOwn(OBJECT_READING_REFUSALS, code) ? code as ObjectReadingRefusal : null;
}
