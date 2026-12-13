import { stripAccents } from "@/lib/text/fold";

/**
 * M653-02 — the passages of a CCTP a reading of plans receives: the technical prescription alone (owner decision of
 * 2026-12-04). `plan-reading-inputs.ts` applies this rule to every passage of a CCTP; nothing else decides.
 *
 * A passage is the smallest unit its reader isolates: a line of a text or of a PDF page, a row of a table. It is
 * transmitted whole or withheld whole, by code, never by an instruction to the model. A withheld passage stays in the
 * piece, for the member, the comparison and the review.
 *
 * Withheld: a passage that says a price, an amount or a lump sum, that speaks of a quantity, a total or an allowance
 * on a quantity (an overlength, a margin), that writes a number in words, or that prints a number this rule cannot
 * read as a technical characteristic. The rule is an allow-list of numbers: one it does not recognize is taken for a
 * planned quantity. A reading may lose context; it never receives an expected quantity.
 *
 * Read as a characteristic, and transmitted: a nominal diameter or pressure (DN 40, Ø 32, PN 16), a pipe size (20/27,
 * 3/4"), a dimension in mm or cm (alone, a range, or a product of two: « 60 x 45 cm »), a slope in %, a pressure, a
 * temperature, an angle, a power, a flow (alone or a range, never a product: « 6 x 30 m3/h » counts six ouvrages), the
 * number of a standard, of an article, of a page or of a lot, a date, and three installation phrasings in metres
 * (below).
 *
 * A passage is read with the one that follows it: a line cut between a number and its unit (« Ø 22 x 35 », then « m en
 * vide sanitaire ») is withheld. A page break cuts a line as a line break does: of a PDF a member retained only some
 * pages of, the passages that end and open a retained page are read with the page beside it in the document, retained
 * or not; nothing of a page not retained is transmitted. A running header or footer of a PDF may stand between the
 * two halves (« Page 4/20 », « Lot 12 - Plomberie »): a passage is read both with its neighbours and past them.
 *
 * Known limits on the withholding side (context lost): an installation dimension in metres outside the three
 * phrasings (« sur 2 m de hauteur »), a class or material code (M1, PE100, CO2), a capacity in litres, a list or
 * range of diameters (« DN 32 à 50 »), a product of three dimensions (« 40 x 40 x 60 cm »), a cable section (« 3 x
 * 2,5 mm² »), a single-level title number without a dot, the word « neuf » (new, or nine), a passage ending on a
 * diameter before a line that opens with « T », « U » or « Ensemble » or that its reader did not read whole, a waste
 * pipe (« chute ») or a loss (« pertes de charge », « pertes thermiques ») in a passage that also prints a percentage,
 * a percentage on the line after one that ends on such a word (« Pente vers la chute » / « 2 % minimum »), a
 * percentage on the line after one its reader did not read whole (« Pente de 2 % » after a line cut at its bound).
 *
 * Known limits on the other side (a number of ouvrages can pass), none of them closed by this rule:
 * - « un » and « une » are articles as much as numbers: « un robinet par logement » is transmitted;
 * - a number after a word of reference is read as that reference: « lot 12 », « article 4 », « page 48 », « n° 6 »;
 * - a count written as the first factor of a dimension in mm or cm: « 4 x 15 mm »;
 * - an allowance a line break cut from its percentage with other words between them: « Compter des chutes sur les
 *   tubes de » / « 5 % ». Only a line that ends on the word of the allowance, or on link words after it, is recognised;
 * - a running header or footer that changes from page to page by more than its digits (« Page iv ») or spans more than
 *   three lines is not recognised: a quantity a page break cut may be read against it;
 * - the name of a plan, which is not a passage of a CCTP: this rule does not read it.
 */

/** Units a planned quantity is written in. A number before one is never read as a characteristic. */
const QUANTITY_UNIT = "(?:m2|m3|ml|metres?|m|unites?|u|pieces?|pces?|pcs?|ensembles?|ens|kg|tonnes?|t|litres?|l(?!')|ft)(?![a-z0-9])";

/**
 * Units of a characteristic of the ouvrage, never of its quantity. Letters that open an abbreviation are no unit: the
 * « W » of « 4 W.C. » or « 12 W-C » is not a watt, the « V » of « 4 V.M.C. » not a volt.
 */
const CHARACTERISTIC_UNIT = "(?:mm2|mm|cm|m3/h|m/s|mbar|bars?|kpa|mpa|pa|kw|w|v|db\\(a\\)|db|l/min|l/h|l/s|mce|°c|°|%|‰)(?![a-z0-9])(?![.\\-]+[a-z])";
/** The units of a dimension, the only ones a product is read before: « 60 x 45 cm ». */
const LENGTH_UNIT = "(?:mm|cm)(?![a-z0-9])";

const NUMBER = "\\d+(?:[.,]\\d+)?";
/**
 * After a number read as a characteristic: no further digit, no quantity unit (« Ø 22 x 35 m » stays a quantity), the
 * separator of a table's cells between them included (« Ø 22 x 35;m »).
 */
const NOT_A_QUANTITY = `(?![.,]?\\d)(?![ ;,|]{0,3}${QUANTITY_UNIT})`;
const MONTH = "(?:janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)";
const START = "(?<![a-z0-9])";

/** A price, an amount, a tax or a lump sum, with or without a figure. */
const PRICE = new RegExp(`€|${START}(?:eur|euros?|ht|h\\.t|ttc|t\\.t\\.c|tva|hors taxes?|toutes taxes|prix|montants?|tarifs?|couts?|forfait[a-z]*)(?![a-z0-9])`);

/**
 * A quantity spoken of, with or without a figure: « quantité : une », « nombre de colonnes », « total ». An allowance
 * on a quantity is one: « 10 % de surlongueur », « majoré de 5 % », « marge », « foisonnement ».
 */
const QUANTITY_WORD = new RegExp(`${START}(?:(?:quantit[a-z]*|qte|nbre?|tota(?:l|le|ux|les)|surlongueurs?|major(?:ations?|ee?s?)|marges?|foisonnements?)(?![a-z0-9])|nombre d(?:e |'))`);

/**
 * An allowance for offcuts or for losses: « 5 % de chutes », « 5 % de pertes ». « Chute » is first the waste pipe of a
 * building (« chutes EU en PVC DN 100 ») and « perte » a loss of pressure or of heat, both prescriptions: either word
 * withholds a passage only beside a percentage, the one figure of an allowance this rule would otherwise read as a
 * characteristic.
 */
const WASTE = new RegExp(`${START}(?:chutes?|pertes?)(?![a-z0-9])`);
const PERCENTAGE = /[%‰]/;

/**
 * A passage that ends on the word of an allowance, before the line break that cut its percentage off: « Prévoir une
 * surlongueur de » before « 10 % pour les coupes. ». Only link words may follow the word: « de », « est de »,
 * « d'environ », « de l'ordre de », « : ». « Chutes EU en PVC DN 100 » does not end on it.
 */
const ENDS_ON_ALLOWANCE = new RegExp(`${START}(?:surlongueurs?|major(?:ations?|ee?s?)|marges?|foisonnements?|chutes?|pertes?)`
  + "(?:[ :=,]+(?:de|du|des|d'|a|au|est|sont|soit|environ|d'environ|l'ordre|egale?s?))*[ :=,]*$");

/**
 * A number written in words, exact, approximate (« une vingtaine ») or regional (« septante »), and a pair. « un » and
 * « une » are not: they are articles as much as numbers.
 */
const NUMBER_WORD = new RegExp(`${START}(?:deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze|treize|quatorze|quinze|seize|vingts?|trente|quarante|cinquante|soixante|septante|octante|huitante|nonante|cents?|mille|milliers?|millions?|milliards?|(?:huit|diz|douz|quinz|vingt|trent|quarant|cinquant|soixant|cent)aines?|paires?)(?![a-z0-9])`);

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
  // A dimension: a product of two before a unit of length. A third factor may count ouvrages.
  `(?<![\\d.,])${NUMBER} ?[x×] ?${NUMBER} ?${LENGTH_UNIT}`,
  // A dimension, a slope, a pressure, a temperature, a power, a flow: a number or a range before its unit, never
  // another product (« 6 x 30 m3/h », « 2 x 100 % »), whose first factor is left to be read as a quantity.
  `(?<![\\d.,])(?:entre ${NUMBER} et ${NUMBER}|${NUMBER}(?: ?a ?${NUMBER})?) ?${CHARACTERISTIC_UNIT}`,
  // A pipe size or a fraction: « 20/27 », « 3/4" », « 1/4 de tour ».
  `(?<![\\d.,/])\\d{1,3}/\\d{1,3}(?![\\d/])${NOT_A_QUANTITY}`,
].map((source) => new RegExp(source, "g"));

// A spelled-out location needs a boundary. This keeps « bâtiment 24 bouches » subject to the quantity check.
const SCOPE_NUMBER = `\\d{1,3}${NOT_A_QUANTITY}[a-z]?`;
const SCOPE_NOUN = "(?:batiment|niveau|etage|zone|sous-sol)";
const LOCATION_BOUNDARY = "(?=$|\\s*[,.;:()!?/«»\"]|\\s+(?:nord|sud|est|ouest|et|ou|a|au|aux|du|des|de|dans|en|hors|sauf|vers|sur|sous|avec|sans|seulement|uniquement)(?![a-z0-9]))";
const NUMBERED_SCOPE_LOCATION = new RegExp(
  `${START}(?:r\\s*[+-]\\s*\\d{1,2}|(?:z|ss)${SCOPE_NUMBER}|${SCOPE_NOUN}\\s+(?:[a-z]\\s*)?[+-]?${SCOPE_NUMBER}${LOCATION_BOUNDARY})(?![a-z0-9])${NOT_A_QUANTITY}`, "g",
);

// Only the named floor levelling product in a scope. Bare P3 may be a level
// or a plan reference. Keep the quantity guard even across punctuation.
const SCOPE_LEVELLING_CLASS = new RegExp(`${START}ragreage p3${NOT_A_QUANTITY}${LOCATION_BOUNDARY}`, "g");

// Plan sheet references in a scope must follow an explicit cue. Keep an
// adjacent unit (including after a line break or punctuation) out of scope.
const SCOPE_PLAN_SHEET = new RegExp(
  `${START}(?:plan|selon) [a-z][0-9]{2}${LOCATION_BOUNDARY}${NOT_A_QUANTITY}(?![^a-z0-9]*${QUANTITY_UNIT})`, "g",
);
const SCOPE_REFERENCES = [NUMBERED_SCOPE_LOCATION, SCOPE_LEVELLING_CLASS, ...CHARACTERISTICS];
const INSTRUCTION_REFERENCES = [SCOPE_PLAN_SHEET, ...SCOPE_REFERENCES];

/** The numbering that opens a title or a list item: « 3.2.1 », « 3. », « 4) ». Never transmitted. */
const NUMBERING = /^(?:\d{1,2}(?:\.\d{1,2}){1,4}\.?|\d{1,2}[.)])\s+(?=\p{L})/u;
const OPENS_WITH_UNIT = new RegExp(`^(?:${QUANTITY_UNIT}|${CHARACTERISTIC_UNIT})`);
/** What opens the passage that follows one cut before its unit: « m en vide sanitaire ». */
const OPENS_WITH_QUANTITY_UNIT = new RegExp(`^[^a-z0-9]*${QUANTITY_UNIT}`);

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
 *
 * `next` is the passage that follows it in its piece, when it has one: a passage that ends on a number is withheld
 * when the next one opens with a unit of quantity, since a line break may have cut a quantity in two. `null` is a
 * passage its reader did not read whole, and gave no text of: it may have opened with that unit. After the last line of
 * a page, it is the first line of the next page of the document, whether a member retained it or not, and it is also,
 * past a running header or footer, the first line after them (`PlanReadingReference.admit` applies both).
 *
 * `previous` is the last passage read before it in its piece, across a page break the last line of the page before it
 * in the document. `null` is one its reader did not read whole, and gave no text of. A line break may also have cut an
 * allowance from its percentage: a passage that prints a percentage is withheld when `previous` ends on the word of an
 * allowance without one or was not read whole (the word may be in what is missing), and a passage that ends on that
 * word and carries a number is withheld when `next` prints a percentage or was not read whole.
 */
export function prescriptionPassage(passage: string, next?: string | null, previous?: string | null): string | null {
  return filterTechnicalPassage(passage, { next, previous });
}

/** Read the confirmed scope as written, allowing location identifiers wherever they qualify a restriction. */
export function scopePassage(passage: string): string | null {
  return filterTechnicalPassage(passage, { references: SCOPE_REFERENCES });
}

/** A plan mentioned by the estimator never qualifies as a selection filter by itself. */
export function scopeInstructionPassage(passage: string): string | null {
  return filterTechnicalPassage(passage, { references: INSTRUCTION_REFERENCES });
}

/** Hints only. Check the whole passage before calling this, as a word in isolation
 * can be ambiguous (e.g. P3 is a valid class when it follows ragréage). */
export function scopeWarningTerms(passage: string) {
  const words = passage.trim().split(/\s+/);
  const masked = INSTRUCTION_REFERENCES.reduce((text, pattern) =>
    text.replace(pattern, match => match.replace(/\S+/g, "¤")), fold(passage)).split(" ");
  return [...new Set(masked.flatMap((term, index) => {
    if (scopeInstructionPassage(term)) return [];
    return [masked.length === words.length ? words[index] : term];
  }))];
}

function filterTechnicalPassage(passage: string, { next, previous, references = CHARACTERISTICS }: {
  next?: string | null;
  previous?: string | null;
  references?: readonly RegExp[];
}) {
  const whole = passage.trim();
  const untitled = whole.replace(NUMBERING, "");
  // What follows the numbering is a unit: it was a number, not a numbering (« 3.5 m de tube », « 2.5 mm d'épaisseur »).
  const written = OPENS_WITH_UNIT.test(fold(untitled)) ? whole : untitled;
  const read = fold(written);
  if (PRICE.test(read) || QUANTITY_WORD.test(read) || NUMBER_WORD.test(read)) return null;
  if (WASTE.test(read) && PERCENTAGE.test(read)) return null;
  if (next !== undefined && /\d$/.test(read) && (next === null || OPENS_WITH_QUANTITY_UNIT.test(fold(next)))) return null;
  const endsOnAllowance = (text: string) => ENDS_ON_ALLOWANCE.test(text) && !PERCENTAGE.test(text);
  if (PERCENTAGE.test(read) && (previous === null || (previous !== undefined && endsOnAllowance(fold(previous))))) return null;
  if (next !== undefined && /\p{N}/u.test(read) && endsOnAllowance(read) && (next === null || PERCENTAGE.test(fold(next)))) return null;
  const left = references.reduce((text, characteristic) => text.replace(characteristic, "¤"), read);
  return /\p{N}/u.test(left) ? null : written;
}
