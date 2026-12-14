import { foldText } from "@/lib/text/fold";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";

import { compareSizes, readSize, type SizeReading } from "./size-keys";

/**
 * Proposes catalogue articles for a request line (TI-690, delivery 3). Deterministic, no AI: the office
 * reads the proposals and chooses; nothing is linked without that choice.
 *
 * Order of trust:
 *  1. a reference written by the technician that is ours or a supplier's: first, flagged when the line
 *     describes another size;
 *  2. a usual name the office has taught for that article (learned when it links a line);
 *  3. the closest articles by type words, material and size.
 * Never proposed: another size, another material, another stainless grade. « inox » alone keeps every
 * stainless grade: the office then picks the one it orders.
 */

export type MatchRequestLine = {
  reference: string | null;
  product_type: string | null;
  /** The line's own material, else the request's presumed material: a hint for the proposals. */
  material: string | null;
  material_precision: string | null;
  dimension: string | null;
  unit: string | null;
};

export type MatchArticle = {
  id: string;
  reference: string | null;
  designation: string;
  product_type: string | null;
  material: string | null;
  grade: string | null;
  dimensions: string | null;
  standard: string | null;
  unit: string | null;
  catalogue_status: "draft" | "validated";
  supplier_skus: readonly string[];
  /** Usual names the office has taught for this article. */
  aliases: readonly string[];
};

export type MatchCandidate = {
  product_id: string;
  /** 0 to 100, for ordering only. */
  score: number;
  via: "reference" | "alias" | "ranked";
  /** Why it is proposed, in words the office reads. */
  reasons: string[];
  /** What to check before choosing it. */
  warnings: string[];
};

type PreparedArticle = {
  article: MatchArticle;
  words: ReadonlySet<string>;
  angle: number | null;
  materialWords: ReadonlySet<string>;
  /** Grade and standard words (« 304L », « EN 10255 »), compared with the line's precision. */
  precision: Precision | null;
  gradeLabel: string | null;
  size: SizeReading | null;
  sizeLabel: string | null;
  references: ReadonlySet<string>;
  aliases: ReadonlySet<string>;
};

export type PreparedCatalogue = readonly PreparedArticle[];

export type MatchOptions = {
  /** How many proposals at most: five by default. */
  limit?: number;
  /** Additional identity evidence may pass the ranking threshold for a compatible article. */
  allowLowScore?: (article: MatchArticle) => boolean;
  /**
   * The office searches by hand (its own words replace the line's type): another size, material or angle
   * is then proposed too, with a warning, after every article that agrees with the line. Without it, such
   * an article is never proposed.
   */
  byHand?: boolean;
};

const MAX_CANDIDATES = 5;
const MIN_SCORE = 40;
const MIN_TYPE_SIMILARITY = 0.34;
const STOP_WORDS = new Set(["a", "au", "aux", "avec", "de", "des", "du", "en", "et", "la", "le", "les", "pour", "sur", "un", "une"]);
/** Technicians' abbreviations, folded. Usual names taught by the office cover the rest. */
const ABBREVIATIONS: Record<string, string> = { t: "te", red: "reduction", reduc: "reduction", coud: "coude", vanne: "vanne" };

/** An angle is part of what the piece is (a 45° elbow is not a 90° one): kept as a word, « 45deg ». */
function angleOf(text: string | null | undefined): number | null {
  const match = /(\d{2,3})\s*(?:°|deg(?:res?)?\b)/.exec(foldText(text ?? ""));
  return match ? Number(match[1]) : null;
}

function words(text: string | null | undefined): Set<string> {
  const out = new Set<string>();
  const angle = angleOf(text);
  if (angle !== null) out.add(`${angle}deg`);
  for (const raw of foldText(text ?? "").split(/[^a-z0-9]+/)) {
    if (!raw || STOP_WORDS.has(raw) || /^\d+$/.test(raw)) continue;
    const word = ABBREVIATIONS[raw] ?? raw;
    out.add(word.length > 3 && /[sx]$/.test(word) ? word.slice(0, -1) : word);
  }
  return out;
}

/**
 * Whether two written units differ: by their codes in the shared referential when both are known
 * (« pcs » and « pièce » are both « u »), by their folded text otherwise (« barres » is not « ml »). One
 * rule for the matcher's warning and for the server, which marks the quantity doubtful when a link
 * replaces the unit.
 */
export function unitsDiffer(left: string | null | undefined, right: string | null | undefined): boolean {
  if (left === right || !left?.trim() || !right?.trim()) return false;
  const leftCode = normalizeMeasurementUnit(left).unitCode;
  const rightCode = normalizeMeasurementUnit(right).unitCode;
  if (leftCode && rightCode) return leftCode !== rightCode;
  return foldText(left).trim() !== foldText(right).trim();
}

function referenceKey(text: string | null | undefined) {
  return foldText(text ?? "").replace(/[^a-z0-9]/g, "");
}

/** The key a usual name is stored and compared under: its words, folded, sorted. */
export function aliasKey(text: string | null | undefined) {
  return [...words(text)].sort().join(" ");
}

/** One letter added, dropped or changed: a technician's typo in a word of five letters or more. */
function oneEditApart(left: string, right: string) {
  if (Math.abs(left.length - right.length) > 1 || Math.min(left.length, right.length) < 5) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (left.length > right.length) i += 1;
    else if (right.length > left.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return edits + (left.length - i) + (right.length - j) <= 1;
}

function found(word: string, in_: ReadonlySet<string>) {
  if (in_.has(word)) return true;
  if (/deg$/.test(word)) return false;
  for (const candidate of in_) if (oneEditApart(word, candidate)) return true;
  return false;
}

/**
 * How close the line's words are to the article's. A short request names a long designation (coverage),
 * and among articles that hold every word, the one with fewer extra words is closer (dice). A technician
 * names the piece first and describes it after (« vanne eau glacée f/f bleu »): when that first word is
 * the article's, the article is at least a fair proposal, whatever the description adds.
 */
function typeSimilarity(line: ReadonlySet<string>, article: ReadonlySet<string>) {
  if (line.size === 0 || article.size === 0) return 0;
  let shared = 0;
  let headFound: boolean | undefined;
  for (const word of line) {
    const matches = found(word, article);
    if (matches) shared += 1;
    if (headFound === undefined && !word.endsWith("deg")) headFound = matches;
  }
  const coverage = shared / line.size;
  const dice = (2 * shared) / (line.size + article.size);
  const blended = 0.6 * coverage + 0.4 * dice;
  return headFound ? Math.max(blended, 0.5) : blended;
}

/**
 * The piece's name in the line, as written: its first word that is neither a stop word nor a number. Keep both its
 * printed name for the warning and its normalized word for the comparison.
 */
function pieceName(text: string | null | undefined) {
  for (const raw of (text ?? "").split(/[^\p{L}\p{N}]+/u)) {
    const folded = foldText(raw);
    if (!folded || STOP_WORDS.has(folded) || /^\d+$/.test(folded)) continue;
    const [word] = words(raw);
    return word === undefined ? null : { word, name: raw.toLowerCase() };
  }
  return null;
}

/**
 * The size a line and an article share, in the line's own writing first when it differs from the article's
 * nominal diameter: « Ø 22, soit DN 20 » under a line written « Ø 22 », not a bare « DN 20 » that reads as another size.
 */
function sharedSizeLabel(written: string | null | undefined, lineSize: SizeReading | null, label: string) {
  const own = written?.trim();
  const compact = (text: string) => foldText(text).replace(/\s+/g, "");
  if (!own || lineSize?.od == null || lineSize.dn === null || !label.startsWith("DN") || compact(own) === compact(label)) return label;
  return `${own}, soit ${label}`;
}

function sizeLabel(size: SizeReading | null) {
  if (!size) return null;
  if (size.metric !== null) return `M${size.metric}`;
  if (size.dn !== null) return size.reduce !== null ? `DN ${size.dn} × ${size.reduce}` : `DN ${size.dn}`;
  if (size.od !== null) return size.reduceOd !== null ? `Ø ${size.od} × ${size.reduceOd}` : `Ø ${size.od}`;
  return null;
}

export function prepareCatalogue(articles: readonly MatchArticle[]): PreparedCatalogue {
  const byGrade = new Map<string, Precision | null>();
  return articles.map((article) => {
    // The same grade and standard recur across sizes. Share only within this catalogue.
    const gradeLabel = [article.grade, article.standard].map((value) => value?.trim()).filter(Boolean).join(" ") || null;
    if (gradeLabel && !byGrade.has(gradeLabel)) byGrade.set(gradeLabel, precisionOf(gradeLabel));
    // A size column that holds none (« pour profil 38/24 ») leaves the designation to tell it.
    const size = readSize(article.dimensions, article.material)
      ?? readSize(article.product_type, article.material)
      ?? readSize(article.designation, article.material);
    return {
      article,
      words: new Set([...words(article.product_type), ...words(article.designation)]),
      angle: angleOf(article.product_type) ?? angleOf(article.designation),
      materialWords: words(article.material),
      precision: gradeLabel ? byGrade.get(gradeLabel) ?? null : null,
      gradeLabel,
      size,
      sizeLabel: sizeLabel(size),
      references: new Set([article.reference, ...article.supplier_skus].map(referenceKey).filter(Boolean)),
      aliases: new Set(article.aliases.map(aliasKey).filter(Boolean)),
    };
  });
}

type MaterialVerdict = "same" | "family" | "unknown" | "different";

const PRECISION_KINDS = ["grade", "pressure", "standard", "other"] as const;
type PrecisionKind = (typeof PRECISION_KINDS)[number];

/** What a word of a precision says: a grade (« 316L », « A4 »), a pressure class (« PN16 »), a standard number. */
function precisionKind(word: string): PrecisionKind | null {
  if (["en", "iso", "din", "nf", "norme", "classe"].includes(word)) return null;
  if (/^pn\d+$/.test(word)) return "pressure";
  if (/^\d{3}[a-z]{0,2}$/.test(word) || /^a[24]$/.test(word)) return "grade";
  if (/^\d{4,5}$/.test(word)) return "standard";
  return /^\d{1,2}$/.test(word) ? null : "other";
}

// Typically one word per kind. Keep all alternatives when the label lists several.
type Alternatives = string | string[];
type Precision = Partial<Record<PrecisionKind, Alternatives>>;

/** Group words once per grade label and once per request line. */
function precisionOf(text: string | null): Precision | null {
  if (!text) return null;
  let kinds: Precision | null = null;
  for (const word of foldText(text).split(/[^a-z0-9]+/)) {
    if (!word || STOP_WORDS.has(word)) continue;
    const kind = precisionKind(word);
    if (!kind) continue;
    kinds ??= {};
    const prior = kinds[kind];
    if (!prior) kinds[kind] = word;
    else if (typeof prior === "string") kinds[kind] = [prior, word];
    else prior.push(word);
  }
  return kinds;
}

function agreesWith(word: string, offered: Alternatives) {
  return typeof offered === "string" ? offered === word : offered.includes(word);
}

/**
 * The line's precision (« 316L PN16 ») against the article's grade and standard, each kind on its own: a
 * shared pressure class never hides another grade. Another grade, pressure class or standard number is a
 * conflict; agreement on one of them with no conflict is the same precision. Without a precision on the line
 * there is nothing to compare; when the article says nothing of what the line asks, it is unknown.
 */
function comparePrecisions(asked: Precision | null, offered: Precision | null): "none" | "same" | "unknown" | "different" {
  if (!asked) return "none";
  if (!offered) return "unknown";
  let shared = false;
  for (const kind of PRECISION_KINDS) {
    const words = asked[kind];
    const theirs = offered[kind];
    if (!words || !theirs) continue;
    const agree = typeof words === "string" ? agreesWith(words, theirs) : words.some((word) => agreesWith(word, theirs));
    if (!agree && kind !== "other") return "different";
    shared ||= agree;
  }
  return shared ? "same" : "unknown";
}

function compareMaterials(line: ReadonlySet<string>, article: ReadonlySet<string>): MaterialVerdict {
  if (line.size === 0 || article.size === 0) return "unknown";
  for (const word of line) if (!article.has(word)) return "different";
  return line.size === article.size ? "same" : "family";
}

/**
 * The proposals for a line, the safest first.
 *
 * The screen's bulk link relies on this output: it links a line to its first proposal only when that
 * proposal comes by reference or by usual name and carries no warning. So every doubt about such a proposal
 * is a warning here: a reference that names another size, a usual name that brings a size or a material the
 * line does not give, several articles behind one reference or one usual name, a draft, another unit.
 */
export function matchLine(
  line: MatchRequestLine,
  catalogue: PreparedCatalogue,
  options: MatchOptions = {},
): MatchCandidate[] {
  const limit = options.limit ?? MAX_CANDIDATES;
  const byHand = options.byHand === true;
  const lineWords = words(line.product_type);
  const piece = pieceName(line.product_type);
  const lineAngle = angleOf(line.product_type);
  const lineMaterial = words(line.material);
  const linePrecision = precisionOf(line.material_precision);
  const linePrecisionLabel = line.material_precision?.trim() ?? "";
  const lineSize = readSize(line.dimension, line.material);
  const lineSizeLabel = sizeLabel(lineSize);
  const lineReference = referenceKey(line.reference);
  const lineAlias = aliasKey(line.product_type);

  const candidates: Array<MatchCandidate & { mismatches: number }> = [];
  for (const entry of catalogue) {
    // A reference and a manual search keep even contradictory pieces, with all their warnings.
    const reference = lineReference.length >= 4 && entry.references.has(lineReference);
    const strict = !byHand && !reference;
    const size = compareSizes(lineSize, entry.size);
    if (strict && size === "different") continue;
    const material = compareMaterials(lineMaterial, entry.materialWords);
    const otherAngle = lineAngle !== null && entry.angle !== null && lineAngle !== entry.angle;
    if (strict && (material === "different" || otherAngle)) continue;
    const precision = comparePrecisions(linePrecision, entry.precision);
    if (strict && precision === "different") continue;
    const reasons: string[] = [];
    const warnings: string[] = [];

    let via: MatchCandidate["via"] = "ranked";
    let score: number;
    let mismatches = 0;
    if (reference) {
      via = "reference";
      score = 100;
      reasons.push("Même référence");
      // The reference comes first, but what the line says against it is the office's to settle.
      if (size === "different") {
        warnings.push(`La référence désigne une autre dimension (${entry.sizeLabel}) que la ligne (${lineSizeLabel}) : vérifiez.`);
      }
      if (material === "different") {
        warnings.push(`La référence désigne une autre matière (${entry.article.material?.trim()}) que la ligne (${line.material?.trim()}) : vérifiez.`);
      }
      if (precision === "different") {
        warnings.push(`La référence désigne une autre nuance (${entry.gradeLabel}) que la ligne (${linePrecisionLabel}) : vérifiez.`);
      }
      if (otherAngle) {
        warnings.push(`La référence désigne un autre angle (${entry.angle}°) que la ligne (${lineAngle}°) : vérifiez.`);
      }
    } else {
      if (size === "different") {
        mismatches += 1;
        warnings.push(`Autre dimension (${entry.sizeLabel ?? entry.article.dimensions?.trim()}) que la ligne (${lineSizeLabel ?? line.dimension?.trim()}).`);
      }
      if (material === "different") {
        mismatches += 1;
        warnings.push(`Autre matière (${entry.article.material?.trim()}) que la ligne (${line.material?.trim()}).`);
      }
      if (precision === "different") {
        mismatches += 1;
        warnings.push(`Autre nuance (${entry.gradeLabel}) que la ligne (${linePrecisionLabel}).`);
      }
      if (otherAngle) {
        mismatches += 1;
        warnings.push(`Autre angle (${entry.angle}°) que la ligne (${lineAngle}°).`);
      }
      if (lineAlias && entry.aliases.has(lineAlias)) {
        via = "alias";
        score = 95;
        reasons.push("Nom usuel appris");
        // A usual name says which piece, not which size or material: what the line leaves open, the office checks.
        if (lineSize === null && entry.size !== null) {
          warnings.push(`La ligne ne donne pas de dimension ; l’article est en ${entry.sizeLabel ?? entry.article.dimensions?.trim()} : vérifiez.`);
        } else if (lineSize !== null && entry.size !== null && size === "unknown") {
          warnings.push(`Dimension de la ligne (${lineSizeLabel ?? line.dimension?.trim()}) et de l’article (${entry.sizeLabel ?? entry.article.dimensions?.trim()}) à rapprocher : vérifiez.`);
        }
        if (precision === "unknown") {
          warnings.push(`La ligne précise « ${linePrecisionLabel} » ; l’article n’en dit rien : vérifiez.`);
        }
        if (lineMaterial.size === 0 && entry.materialWords.size > 0) {
          warnings.push(`La ligne ne donne pas de matière ; l’article est en ${entry.article.material?.trim()} : vérifiez.`);
        }
      } else {
        const similarity = typeSimilarity(lineWords, entry.words);
        if (similarity < MIN_TYPE_SIMILARITY && !options.allowLowScore?.(entry.article)) continue;
        // Ranked on its other words: the first thing to check, before a unit or a draft.
        if (piece && !found(piece.word, entry.words)) warnings.push(`L’article ne nomme pas « ${piece.name} » : vérifiez la pièce.`);
        score = similarity * 45;
        score += { same: 30, unknown: 10, different: 0 }[size];
        score += { same: 20, family: 14, unknown: 6, different: 0 }[material];
        if (precision === "same") score += 5;
      }
    }

    if (size === "same" && entry.sizeLabel) reasons.push(`Même dimension (${sharedSizeLabel(line.dimension, lineSize, entry.sizeLabel)})`);
    if (via !== "reference") {
      if (material === "same") reasons.push("Même matière");
      if (precision === "same" && entry.gradeLabel) reasons.push(`Même nuance (${entry.gradeLabel})`);
      if (material === "family") reasons.push(`Matière de la famille « ${line.material?.trim()} »`);
    }
    if (unitsDiffer(line.unit, entry.article.unit)) {
      score -= 10;
      warnings.push(`Unité de l’article : ${entry.article.unit} (ligne : ${line.unit}).`);
    }
    if (entry.article.catalogue_status === "draft") {
      score -= 1;
      warnings.push("Article en brouillon : à valider dans le catalogue.");
    }
    if (via === "ranked" && score < MIN_SCORE && !options.allowLowScore?.(entry.article)) continue;
    // Searched by hand: what disagrees with the line comes after everything that agrees, and scores lower.
    score -= 25 * mismatches;
    candidates.push({
      product_id: entry.article.id, score: Math.max(0, Math.min(100, Math.round(score))), via, reasons, warnings, mismatches,
    });
  }

  const rank = { reference: 0, alias: 1, ranked: 2 } as const;
  const sorted = candidates.sort((left, right) =>
    Number(left.mismatches > 0) - Number(right.mismatches > 0)
    || rank[left.via] - rank[right.via]
    || right.score - left.score);

  // Several articles behind the first tier (one reference, or one usual name taught on several articles):
  // none of them is the obvious one. Counted before the limit, so that the cut cannot hide the tie.
  const top = sorted[0];
  if (top && top.mismatches === 0 && top.via !== "ranked") {
    const tied = sorted.filter((candidate) => candidate.via === top.via && candidate.mismatches === 0);
    if (tied.length > 1) {
      const warning = top.via === "reference"
        ? "Plusieurs articles portent cette référence : choisissez."
        : "Plusieurs articles portent ce nom usuel : choisissez.";
      for (const candidate of tied) candidate.warnings.push(warning);
    }
  }

  return sorted.slice(0, limit).map((candidate) => ({
    product_id: candidate.product_id, score: candidate.score, via: candidate.via, reasons: candidate.reasons, warnings: candidate.warnings,
  }));
}
