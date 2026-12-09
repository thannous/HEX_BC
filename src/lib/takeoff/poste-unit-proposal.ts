import { MEASUREMENT_UNITS, type MeasurementUnitDimension } from "@/lib/units/normalize";
import { unitFromDesignationEnd } from "@/lib/units/stated-unit";

/**
 * The unit a manual poste's name says it is measured in: « Lavabo » is counted, « Plinthe » measured in length,
 * « Carrelage » in area, « Béton » in volume. A short trade vocabulary, one family per word; a word is found whole,
 * case and accents aside, singular or plural (« câbles », « tuyaux »). A name that says no family, or two
 * (« Peinture des portes », « Collier de fixation pour tube cuivre », « Robinet d’alimentation »), proposes nothing:
 * the unit stays the member's to give. « Calorifuge » is in none: the trade measures it in length or in area
 * (docs/metier/referentiel-metre.md).
 *
 * The unit proposed is the referential's (src/lib/units/units.json), as its symbol: length is « ml », the code every
 * takeoff quantity in length is normalised to (« m » is one of its aliases). A family whose unit the referential does
 * not hold, or holds inactive, proposes nothing.
 *
 * The bench's organ vocabulary (bench/keys.ts) is a ground truth for counted fixtures only; it says nothing of length,
 * area or volume, so it is not this one.
 */

type Family = Extract<MeasurementUnitDimension, "count" | "length" | "area" | "volume">;

/** Each family's words, written in the singular; a phrase is several words in order (« faux plafond »). */
const VOCABULARY: Record<Family, readonly string[]> = {
  count: [
    "porte", "fenetre", "trappe", "lavabo", "lave-mains", "vasque", "evier", "wc", "urinoir", "douche", "baignoire",
    "radiateur", "bouche", "grille", "robinet", "mitigeur", "vanne", "clapet", "siphon", "regard", "compteur",
    "chauffe-eau", "ballon", "ventilo-convecteur", "prise", "interrupteur", "luminaire",
    // Network components, counted apart from the run they sit on.
    "collier", "support", "raccord", "coude", "te", "manchon", "bouchon", "nourrice", "collecteur",
  ],
  length: [
    "plinthe", "tube", "tuyau", "tuyauterie", "canalisation", "conduite", "cable", "goulotte", "fourreau", "gaine", "conduit",
    "chemin de cable", "main courante", "gouttiere", "corniche",
    // Plumbing network runs.
    "chute", "descente", "colonne", "alimentation", "evacuation", "reseau",
  ],
  area: [
    "carrelage", "faience", "peinture", "enduit", "faux plafond", "cloison", "doublage", "chape", "parquet", "moquette",
    "revetement de sol", "etancheite",
  ],
  volume: ["beton", "remblai", "deblai"],
};

const UNIT_OF_FAMILY: Record<Family, string> = { count: "u", length: "ml", area: "m2", volume: "m3" };

const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const wordsOf = (value: string) => fold(value).split(/[^a-z0-9]+/).filter(Boolean);

/** A word of the name is the vocabulary's word, or its plural (« câbles », « tuyaux »). */
const sameWord = (word: string, wanted: string) => word === wanted || word === `${wanted}s` || word === `${wanted}x`;

function says(words: readonly string[], phrase: readonly string[]) {
  for (let start = 0; start + phrase.length <= words.length; start += 1) {
    if (phrase.every((wanted, offset) => sameWord(words[start + offset], wanted))) return true;
  }
  return false;
}

const PHRASES = (Object.entries(VOCABULARY) as Array<[Family, readonly string[]]>)
  .flatMap(([family, entries]) => entries.map((entry) => ({ family, words: wordsOf(entry) })));

/** Phrases that name no network although they hold one of its words: a pedestal basin is no column of pipes. */
const NOT_A_RUN = ["sur colonne"].map(wordsOf);

/** The name's words, with the phrases of NOT_A_RUN taken out. */
function wordsOfName(name: string): string[] {
  const words = wordsOf(name);
  for (const phrase of NOT_A_RUN) {
    for (let start = 0; start + phrase.length <= words.length; start += 1) {
      if (phrase.every((wanted, offset) => sameWord(words[start + offset], wanted))) words.splice(start, phrase.length);
    }
  }
  return words;
}

/**
 * The unit symbol a poste's name proposes (« u », « ml », « m² », « m³ »), or null when it says none or several. A unit
 * the name states at its end (« Coffrage béton (m²) », « Plinthe / ml », unitFromDesignationEnd) wins over the words.
 */
export function proposeManualPosteUnit(name: string): string | null {
  const stated = unitFromDesignationEnd(name);
  const statedUnit = stated ? MEASUREMENT_UNITS.find((candidate) => candidate.code === stated && candidate.active) : undefined;
  if (statedUnit) return statedUnit.symbol;
  const words = wordsOfName(name);
  if (words.length === 0) return null;
  const families = new Set(PHRASES.filter((phrase) => says(words, phrase.words)).map((phrase) => phrase.family));
  if (families.size !== 1) return null;
  const [family] = families;
  const unit = MEASUREMENT_UNITS.find((candidate) => candidate.code === UNIT_OF_FAMILY[family] && candidate.active);
  return unit?.symbol ?? null;
}
