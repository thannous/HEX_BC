import { stripAccents } from "@/lib/text/fold";

/**
 * M653-02 — the passages of a CCTP a reading of plans receives: the technical prescription alone (owner decision of
 * 2026-12-04). `plan-reading-inputs.ts` applies this rule to every passage of a CCTP; nothing else decides.
 *
 * A passage is the smallest unit its reader isolates: a line of a text or of a PDF page, a row of a table. It is
 * transmitted whole or withheld whole, by code, never by an instruction to the model. A withheld passage stays in the
 * piece, for the member, the comparison and the review.
 *
 * Withheld: a passage that says a price, an amount or a lump sum, that speaks of a quantity or a total, that writes a
 * number in words, or that prints a number this rule cannot read as a technical characteristic. The rule is an
 * allow-list of numbers: one it does not recognize is taken for a planned quantity. A reading may lose context; it
 * never receives an expected quantity.
 *
 * Read as a characteristic, and transmitted: a nominal diameter or pressure (DN 40, Ø 32, PN 16), a pipe size (20/27,
 * 3/4"), a dimension in mm or cm, a slope in %, a pressure, a temperature, an angle, a power, a flow, the number of a
 * standard, of an article, of a page or of a lot, a date, and three installation phrasings in metres (below).
 *
 * Known limits, all on the withholding side: an installation dimension in metres outside the three phrasings (« sur
 * 2 m de hauteur »), a class or material code (M1, PE100, CO2), a capacity in litres, a list or range of diameters
 * (« DN 32 à 50 »), a single-level title number without a dot, the word « neuf » (new, or nine). One limit on the
 * other side: « un » and « une » are articles as much as numbers, so « un robinet par logement » is transmitted.
 */

/** Units a planned quantity is written in. A number before one is never read as a characteristic. */
const QUANTITY_UNIT = "(?:m2|m3|ml|metres?|m|unites?|u|pieces?|pces?|pcs?|ensembles?|ens|kg|tonnes?|t|litres?|l(?!')|ft)(?![a-z0-9])";

/** Units of a characteristic of the ouvrage, never of its quantity. */
const CHARACTERISTIC_UNIT = "(?:mm2|mm|cm|m3/h|m/s|mbar|bars?|kpa|mpa|pa|kw|w|v|db\\(a\\)|db|l/min|l/h|l/s|mce|°c|°|%|‰)(?![a-z0-9])";

const NUMBER = "\\d+(?:[.,]\\d+)?";
/** After a number read as a characteristic: no further digit, no quantity unit (« Ø 22 x 35 m » stays a quantity). */
const NOT_A_QUANTITY = `(?![.,]?\\d)(?! ?${QUANTITY_UNIT})`;
const MONTH = "(?:janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)";
const START = "(?<![a-z0-9])";

/** A price, an amount, a tax or a lump sum, with or without a figure. */
const PRICE = new RegExp(`€|${START}(?:eur|euros?|ht|h\\.t|ttc|t\\.t\\.c|tva|hors taxes?|toutes taxes|prix|montants?|tarifs?|couts?|forfait[a-z]*)(?![a-z0-9])`);

/** A quantity spoken of, with or without a figure: « quantité : une », « nombre de colonnes », « total ». */
const QUANTITY_WORD = new RegExp(`${START}(?:(?:quantit[a-z]*|qte|nbre?|tota(?:l|le|ux|les))(?![a-z0-9])|nombre d(?:e |'))`);

/** A number written in words. « un » and « une » are not: they are articles as much as numbers. */
const NUMBER_WORD = new RegExp(`${START}(?:deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze|treize|quatorze|quinze|seize|vingts?|trente|quarante|cinquante|soixante|cents?|mille|dizaines?|douzaines?|centaines?)(?![a-z0-9])`);

/**
 * The numbers read as a characteristic or as a reference, each replaced by a mark before the passage is searched for
 * the numbers left. Order matters: a longer reading comes before the shorter one it contains.
 */
const CHARACTERISTICS: readonly RegExp[] = [
  // A date: « 30 novembre 2005 », « décembre 2012 », « 12/05/2024 ».
  `${START}(?:\\d{1,2}(?:er)? )?${MONTH} \\d{4}(?!\\d)`,
  `(?<![\\d/])\\d{1,2}/\\d{1,2}/\\d{4}(?![\\d/])`,
  // A standard and its number: « NF EN 1329-1 », « NF P 40-201 », « DTU 60.1 P1-1 », « norme EN 806-2 ».
  `${START}(?:(?:nf|normes?|iso|dtu|din) )+(?:(?:en|iso|dtu|[a-z]) )*\\d+(?:[.\\-/:+][a-z]?\\d+[a-z]?)*(?: p\\d+(?:-\\d+)*)?${NOT_A_QUANTITY}`,
  // The number of an article, a page, a chapter, a lot, an annex: « article 3.2.1 », « p. 12 », « lot n° 9 ».
  `(?:${START}(?:articles?|art\\.?|chapitres?|chap\\.?|paragraphes?|pages?|p\\.|lots?|annexes?|numero) ?(?:n° ?)?|§ ?|n° ?)\\d+(?:[.\\-]\\d+)*[a-z]?(?![a-z])${NOT_A_QUANTITY}`,
  // A nominal diameter or pressure: « DN 40 », « DN 100/125 », « PN 16 ».
  `${START}(?:dn|pn) ?\\d+(?:/\\d+)?${NOT_A_QUANTITY}`,
  // A diameter, alone or with a thickness: « Ø 32 », « Ø 16 x 1,5 », « diamètre nominal de 40 ».
  `(?:[ø∅⌀]|${START}diam(?:etres?|\\.)?(?: (?:nominal|interieur|exterieur))?(?: de)?) ?${NUMBER}(?: ?[x×/] ?${NUMBER})?${NOT_A_QUANTITY}`,
  // An installation dimension in metres, in three phrasings only: a height above the floor, a pitch, a spacing.
  `${START}a ${NUMBER} ?m(?:etres?)? (?:du|au[- ]dessus du) (?:sol|plancher|plafond)(?![a-z0-9])`,
  `${START}tous les ${NUMBER} ?m(?:etres?)?(?![a-z0-9])`,
  `${START}(?:espace(?:e|s|es|ment)?|entraxe)(?: (?:maxim|minim)(?:al|ale|um))? de ${NUMBER} ?m(?:etres?)?(?![a-z0-9])`,
  // A dimension, a slope, a pressure, a temperature, a power, a flow: a number, a product or a range before its unit.
  `(?<![\\d.,])(?:entre ${NUMBER} et ${NUMBER}|${NUMBER}(?: ?(?:a|x|×) ?${NUMBER}){0,2}) ?${CHARACTERISTIC_UNIT}`,
  // A pipe size or a fraction: « 20/27 », « 3/4" », « 1/4 de tour ».
  `(?<![\\d.,/])\\d{1,3}/\\d{1,3}(?![\\d/])${NOT_A_QUANTITY}`,
].map((source) => new RegExp(source, "g"));

/** The numbering that opens a title or a list item: « 3.2.1 », « 3. », « 4) ». Never transmitted. */
const NUMBERING = /^(?:\d{1,2}(?:\.\d{1,2}){1,4}\.?|\d{1,2}[.)])\s+(?=\p{L})/u;
const OPENS_WITH_UNIT = new RegExp(`^(?:${QUANTITY_UNIT}|${CHARACTERISTIC_UNIT})`);

/**
 * The passage as the rule reads it: compatibility forms unified (m² → m2, no-break spaces), typographic apostrophes and
 * dashes as their keyboard form, invisible characters removed, no accent, lower case.
 */
function fold(passage: string) {
  return stripAccents(passage.normalize("NFKC")).toLowerCase().replace(/[\u00ad\u200b-\u200d\ufeff]/g, "")
    .replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s+/g, " ").trim();
}

/** Whether the passage has anything to read: a letter or a number. */
export function hasPassageContent(passage: string) {
  return /[\p{L}\p{N}]/u.test(passage);
}

/**
 * The passage as a reading receives it, or null when it is withheld. A transmitted passage is the passage as written,
 * without the numbering that opens it: a title's number says nothing of the ouvrage, and a line of a PDF may open with
 * the number that ended the line before.
 */
export function prescriptionPassage(passage: string): string | null {
  const whole = passage.trim();
  const untitled = whole.replace(NUMBERING, "");
  // What follows the numbering is a unit: it was a number, not a numbering (« 3.5 m de tube », « 2.5 mm d'épaisseur »).
  const written = OPENS_WITH_UNIT.test(fold(untitled)) ? whole : untitled;
  const read = fold(written);
  if (PRICE.test(read) || QUANTITY_WORD.test(read) || NUMBER_WORD.test(read)) return null;
  const left = CHARACTERISTICS.reduce((text, characteristic) => text.replace(characteristic, "¤"), read);
  return /\p{N}/u.test(left) ? null : written;
}
