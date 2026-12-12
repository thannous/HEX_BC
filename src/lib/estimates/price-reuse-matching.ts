/**
 * Reprise des prix d'un devis de référence (docs/metier/reprise-des-prix.md) : rapprochement déterministe des
 * désignations. Un article n'est « identique » que si ses cotes (DN, dimensions, diamètre, épaisseur, classe de
 * pression), ses mots et son unité sont les mêmes ; une cote différente l'exclut, un mot ou une cote en moins le laisse
 * « à vérifier ». L'IA ne départage ensuite que ces cas, parmi les candidats trouvés ici.
 */

export type PriceReuseTargetLine = {
  id: string;
  title: string;
  unitCode: string | null;
  /** Titres des sections parentes, de la racine à la section de la ligne. */
  sectionPath: readonly string[];
};

export type PriceReuseReferenceLine = PriceReuseTargetLine & {
  priced: boolean;
  /** Égal pour deux lignes dont la reprise écrirait exactement les mêmes saisies de prix. */
  priceKey: string;
};

export type PriceReuseMatchStatus = "identical" | "to_review" | "new";

export type PriceReuseCandidate = {
  referenceId: string;
  exact: boolean;
  score: number;
  differences: string[];
};

export type PriceReuseMatch = {
  lineId: string;
  status: PriceReuseMatchStatus;
  proposedReferenceId: string | null;
  candidates: PriceReuseCandidate[];
  notes: string[];
};

export const PRICE_REUSE_MAX_CANDIDATES = 5;
const SIMILARITY_THRESHOLD = 0.5;

export type DimensionKind = "size" | "fraction" | "dn" | "pn" | "labeled" | "diameter" | "mm";
type PriceCharacteristic = DimensionKind | "inox_grade" | "dn_sequence" | "male_thread" | "female_thread";
const DIMENSION_LABELS: Record<PriceCharacteristic, string> = {
  size: "dimension", fraction: "fraction", dn: "DN", pn: "classe de pression", labeled: "cote repérée",
  diameter: "diamètre", mm: "cote en mm", inox_grade: "nuance inox",
  dn_sequence: "suite de DN", male_thread: "filetage mâle", female_thread: "filetage femelle",
};

const NUMBER = "(\\d+(?:\\.\\d+)?)";
// Order matters: a size « Ø22x19mm » is read before its diameter marker and its « mm ».
// Read on normalizeDimensionText output; also used by the takeoff bench (TI-660) to read a DN.
export const DIMENSION_PATTERNS: ReadonlyArray<{ kind: DimensionKind; pattern: RegExp; value: (match: string[]) => string }> = [
  { kind: "size", pattern: new RegExp(`(?:\\bo\\s*)?\\b${NUMBER}\\s*x\\s*${NUMBER}(?:\\s*mm\\b)?`, "g"),
    value: (match) => `${number(match[1])}x${number(match[2])}` },
  // Order-sensitive values: 3/4 is not 4/3, H 600 L 1000 is not H 1000 L 600.
  { kind: "fraction", pattern: /\b(\d+)\s*\/\s*(\d+)\b/g, value: (match) => `${number(match[1])}/${number(match[2])}` },
  { kind: "mm", pattern: new RegExp(`\\b(?:ep|epais|epaisseur)\\b\\.?\\s*${NUMBER}(?:\\s*mm\\b)?`, "g"),
    value: (match) => `${number(match[1])}mm` },
  { kind: "dn", pattern: new RegExp(`\\bdn\\s*-?\\s*${NUMBER}\\b`, "g"), value: (match) => `dn${number(match[1])}` },
  { kind: "pn", pattern: new RegExp(`\\bpn\\s*${NUMBER}\\b`, "g"), value: (match) => `pn${number(match[1])}` },
  { kind: "labeled", pattern: new RegExp(`\\b([hlp])\\s*=?\\s*${NUMBER}\\b`, "g"),
    value: (match) => `${match[1]}${number(match[2])}` },
  { kind: "diameter", pattern: new RegExp(`\\bo\\s*${NUMBER}\\b`, "g"), value: (match) => `o${number(match[1])}` },
  { kind: "mm", pattern: new RegExp(`\\b${NUMBER}\\s*mm\\b`, "g"), value: (match) => `${number(match[1])}mm` },
];

// Only words that never change the article. Location (sous, sur, dans), « à », « avec » and single letters (M/F,
// classe A, courbe C, 304L) do; elided articles (d', l') are removed before tokenizing.
const STOPWORDS = new Set(["au", "aux", "de", "des", "du", "en", "et", "la", "le", "les", "par", "pour", "un", "une"]);

type Signature = {
  dimensions: Map<PriceCharacteristic, string[]>;
  dimensionKeys: PriceCharacteristic[];
  dimensionJoined: Map<PriceCharacteristic, string>;
  dnKey: string | undefined;
  words: string[];
  multiEndTitle: string | null;
  combinedGenders: boolean;
  onlyDimensions: boolean;
  empty: boolean;
};

function number(value: string) {
  return String(Number(value));
}

function normalize(text: string) {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/\b[dlj]['’]/g, " ")
    .replace(/[ø⌀]/g, " o ").replace(/×/g, "x")
    .replace(/\bdiam(?:etre)?\b\.?/g, " o ")
    .replace(/(\d),(\d)/g, "$1.$2")
    .replace(/([a-z])(\d)/g, "$1 $2").replace(/(\d)([a-z])/g, "$1 $2");
}

/** The text DIMENSION_PATTERNS read: accent-free, lowercase, « Ø » as « o », decimal point, letters apart from digits. */
export const normalizeDimensionText = normalize;

function singular(word: string) {
  if (word.length <= 3 || /^\d/.test(word)) return word;
  if (word.endsWith("aux")) return word.slice(0, -1);
  return word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

function wordsOf(text: string) {
  return [...new Set(text.split(/[^a-z0-9.]+/).map((word) => word.replace(/^\.+|\.+$/g, ""))
    .filter((word) => word.length > 0 && !STOPWORDS.has(word)).map(singular))].sort();
}

// A fraction may start with whole inches (1 1/2 or 1"1/2). A standalone inch mark also identifies an integer size.
const INCHES = String.raw`(?:(?:\d+(?:\s*["″”]\s*|\s+))?\d+\s*\/\s*\d+(?:\s*["″”])?|\d+(?:[.,]\d+)?\s*["″”])`;
const GENDER = "(?:M|F|[Mm][Aa][Ll][Ee]|[Ff][Ee][Mm][Ee][Ll][Ll][Ee])";
const INCHES_THEN_GENDER_PATTERN = new RegExp(
  String.raw`\b(${INCHES})\s*(${GENDER})\b(?!\s*\/\s*[MF]\b)`,
  "g"
);
const GENDER_THEN_INCHES_PATTERN = new RegExp(
  String.raw`\b(${GENDER})\s*(${INCHES})`,
  "g"
);
const INCHES_PATTERN = new RegExp(String.raw`\b(${INCHES})`, "g");
const VULGAR_FRACTIONS: Record<string, string> = { "¼": " 1/4", "½": " 1/2", "¾": " 3/4" };
// Leftover units, separators and numbers cannot give dimensions a service name ("DN20/32", "Ø32 mm").
const DIMENSION_WORDS = new Set(["x", "a", "mm", "cm", "m", "ml", "pouce", "dn", "pn"]);

function threadSize(raw: string) {
  const fraction = /^(?:(\d+)(?:\s*["″”]\s*|\s+))?(\d+)\s*\/\s*(\d+)/.exec(raw);
  if (!fraction) return number(raw.replace(/[\s"″”]/g, "").replace(",", ".")) + '"';
  const whole = fraction[1] ? number(fraction[1]) + " " : "";
  return whole + number(fraction[2]) + "/" + number(fraction[3]);
}

function signatureOf(title: string): Signature {
  const dimensions = new Map<PriceCharacteristic, string[]>();
  function add(kind: PriceCharacteristic, value: string) {
    const values = dimensions.get(kind);
    if (values) values.push(value);
    else dimensions.set(kind, [value]);
  }
  // Preserve M/m here: "1/2 m" can mean half a metre, while "1/2 M" labels a male end.
  let raw = title.normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[¼½¾]/g, (glyph) => VULGAR_FRACTIONS[glyph]!);
  const describesVessel = /\b(?:ballons?|cuves?|reservoirs?|citernes?|chauffe[- ]eau)\b/i.test(raw);
  raw = raw.replace(/\b(inox(?:ydable)?|aisi)(?=\d)/gi, "$1 ");
  raw = raw.replace(/\b(304|316)(\s*l)?\b/gi, (match, grade: string, suffix: string | undefined, index: number) => {
    const prefix = raw.slice(0, index);
    const next = raw.slice(index + match.length);
    const followsMaterial = /\b(?:inox(?:ydable)?|aisi)\s*$/i.test(prefix);
    if (/[ø⌀]\s*$|\b(?:dn|pn|diam(?:etre)?|[hlp])\s*[.=:-]?\s*$/i.test(prefix) || /^\s*mm\b/i.test(next)) return match;
    // On a vessel, 304 L and 316 L can specify capacity; only a material prefix establishes the grade.
    if (!followsMaterial && (!suffix || describesVessel)) return match;
    // A separated "L 600" labels a length; "316 L 22x1,2" names a grade then a tube size.
    const lengthLabel = /^\s/.test(suffix ?? "") && /^\s*\d/.test(next) && !/^\s*\d+(?:[.,]\d+)?\s*[x×]\s*\d/i.test(next);
    if (lengthLabel && !followsMaterial) return match;
    add("inox_grade", grade + (suffix && !lengthLabel ? "L" : ""));
    return lengthLabel ? suffix! : " ";
  });
  // DN20x32, DN 20 × 32 and DN20 × DN32 all name the same ordered ports.
  // The first DN stays available for the index; the sequence distinguishes a different second or third port.
  raw = raw.replace(/\bdn\s*-?\s*(\d+(?:[.,]\d+)?(?:\s*[x×]\s*(?:dn\s*-?\s*)?\d+(?:[.,]\d+)?)+)(?:\s*mm)?(?![\w/"″”]|[.,]\d|\s+\d+\s*\/)/gi,
    (_match, sequence: string) => {
      const sizes = sequence.split(/\s*[x×]\s*(?:dn\s*-?\s*)?/i).map((value) => number(value.replace(",", ".")));
      add("dn", "dn" + sizes[0]);
      add("dn_sequence", sizes.join("x"));
      return " ";
    });
  // Consume labelled DN/PN before bare inches: in "DN 20 1/2 M", 20 belongs to DN.
  raw = raw.replace(/\b(dn|pn)\s*-?\s*(\d+(?:[.,]\d+)?)\b/gi, (_match, label: string, value: string) => {
    const kind = label.toLowerCase() as "dn" | "pn";
    add(kind, kind + number(value.replace(",", ".")));
    return " ";
  });
  function bindThread(rawSize: string, gender?: string) {
    const size = threadSize(rawSize);
    add("fraction", size);
    if (gender) add(gender[0].toLowerCase() === "m" ? "male_thread" : "female_thread", size);
    return " ";
  }
  // A grouped MF or F/M never says which size is male without an established notation convention.
  let combinedGenders = false;
  raw = raw.replace(/(?<![a-z])(?:m\s*[/.-]?\s*f|f\s*[/.-]?\s*m)(?![a-z])/gi, () => {
    combinedGenders = true;
    return " ";
  });
  raw = raw
    .replace(INCHES_THEN_GENDER_PATTERN,
      (_match, size: string, gender: string) => bindThread(size, gender))
    .replace(GENDER_THEN_INCHES_PATTERN,
      (_match, gender: string, size: string) => bindThread(size, gender))
    .replace(INCHES_PATTERN, (_match, size: string) => bindThread(size));
  let text = normalize(raw);
  for (const { kind, pattern, value } of DIMENSION_PATTERNS) {
    text = text.replace(pattern, (...match: string[]) => {
      add(kind, value(match));
      return " ";
    });
  }
  const endCount = (dimensions.get("male_thread")?.length ?? 0) + (dimensions.get("female_thread")?.length ?? 0);
  const dimensionJoined = new Map<PriceCharacteristic, string>();
  for (const [kind, values] of dimensions) {
    const countMatters = kind === "male_thread" || kind === "female_thread";
    const sorted = (countMatters ? values : [...new Set(values)]).sort();
    dimensions.set(kind, sorted);
    dimensionJoined.set(kind, sorted.join("|"));
  }
  const dimensionKeys = [...dimensions.keys()].sort();
  const words = wordsOf(text);
  const hasOnlyDimensions =
    dimensions.size > 0 && words.every((word) => !/[a-z]/.test(word) || DIMENSION_WORDS.has(word));
  return {
    dimensions,
    dimensionKeys,
    dimensionJoined,
    dnKey: dimensionJoined.get("dn"),
    words,
    combinedGenders,
    multiEndTitle: endCount > 2 ? normalize(title) : null,
    onlyDimensions: hasOnlyDimensions,
    empty: words.length === 0 && dimensions.size === 0,
  };
}

function countSharedSorted(left: readonly string[], right: readonly string[]): number {
  let i = 0;
  let j = 0;
  let shared = 0;
  while (i < left.length && j < right.length) {
    const leftWord = left[i]!;
    const rightWord = right[j]!;
    if (leftWord === rightWord) {
      shared += 1;
      i += 1;
      j += 1;
    } else if (leftWord < rightWord) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return shared;
}

function dice(left: readonly string[], right: readonly string[]) {
  const total = left.length + right.length;
  if (total === 0) return 1;
  return (2 * countSharedSorted(left, right)) / total;
}

function signatureKey(signature: Signature) {
  return signature.dimensionKeys
    .map((kind) => `${kind}:${signature.dimensions.get(kind)!.join(",")}`).join(";") + `|${signature.words.join(" ")}`;
}

/** Keep the same article signature, dropping only its single nominal diameter.
 * A reduction, a range, an ordered replacement or a compound thread has no scalar DN for sorting. */
export function singleDnArticle(title: string) {
  const text = normalize(title);
  const matches = [...text.matchAll(/\bdn\s*-?\s*(\d+(?:\.\d+)?)\b/g)];
  if (matches.length !== 1 || /\bdn\s*-?\s*\d+(?:\.\d+)?\s*(?:[x/–—-]|a|au|jusqu[\s’']+a)\s*\d|\b(?:entree|sortie|amont|aval|vers|contre|depuis|remplac\w*)\b|[→←]/.test(text)) return null;
  const dn = Number(matches[0][1]);
  const signature = signatureOf(title);
  if (!Number.isFinite(dn) || dn <= 0 || !signature.dnKey || signature.onlyDimensions || signature.combinedGenders ||
      signature.multiEndTitle || signature.dimensions.has("dn_sequence")) return null;
  const ordered = /\b(?:sur|sous|par)\b/.test(text) ? text.replace(matches[0][0], "dn").match(/[a-z]+|\d+(?:\.\d+)?/g) : null;
  const key = JSON.stringify([signatureKey({ ...signature, dimensionKeys: signature.dimensionKeys.filter(k => k !== "dn") }), ordered]);
  return { dn, key, words: signature.words };
}

/** An unambiguous article with an explicit nominal diameter for intra-estimate controls. */
export function exactDnArticleKey(title: string): string | null {
  const signature = signatureOf(title);
  if (!signature.dnKey || signature.onlyDimensions || signature.combinedGenders) return null;
  // The matcher already preserves ordered DN25×40 ports. Separate inlet/outlet
  // labels and replacements also need their words in order (copper to steel vs steel to copper).
  const normalized = normalize(title);
  const directional = (signature.dimensions.get("dn")?.length ?? 0) > 1 ||
    /\b(?:entree|sortie|amont|aval|vers|par|contre|sur|sous|depuis|remplac\w*)\b|[→←]/.test(normalized);
  const ordered = directional ? normalized.match(/[a-z]+|\d+(?:\.\d+)?|[→←]/g) : null;
  return JSON.stringify([signatureKey(signature), signature.multiEndTitle, ordered]);
}

function unitOf(code: string | null) {
  const unit = code?.trim().toLowerCase();
  return unit ? unit : null;
}

function displayDimension(value: string) {
  return value.replace(/^dn/, "DN").replace(/^pn/, "PN").replace(/^([hlp])(?=\d)/, (letter) => letter.toUpperCase())
    .replace(/^o/, "Ø").replace(/mm$/, " mm").replace(/\./g, ",");
}

type Comparison = { exact: boolean; score: number; differences: string[] };

function compareIfCandidate(
  target: Signature,
  reference: Signature,
  precomputedSharedWords?: number
): Comparison | null {
  // Check dimension conflicts and count missing dimensions without allocating strings or Sets.
  const targetKeys = target.dimensionKeys;
  const referenceKeys = reference.dimensionKeys;
  let missing = 0;
  let ti = 0;
  let ri = 0;
  while (ti < targetKeys.length && ri < referenceKeys.length) {
    const tk = targetKeys[ti]!;
    const rk = referenceKeys[ri]!;
    if (tk === rk) {
      if (target.dimensionJoined.get(tk) !== reference.dimensionJoined.get(rk)) {
        return null;
      }
      ti += 1;
      ri += 1;
    } else if (tk < rk) {
      missing += 1;
      ti += 1;
    } else {
      missing += 1;
      ri += 1;
    }
  }
  missing += (targetKeys.length - ti) + (referenceKeys.length - ri);

  const targetLen = target.words.length;
  const referenceLen = reference.words.length;
  const totalWords = targetLen + referenceLen;

  let shared: number;
  let similarity: number;
  if (totalWords === 0) {
    shared = 0;
    similarity = 1;
  } else {
    if (precomputedSharedWords !== undefined) {
      shared = precomputedSharedWords;
    } else {
      const minLen = targetLen < referenceLen ? targetLen : referenceLen;
      const maxPossible = (2 * minLen) / totalWords;
      if (maxPossible - 0.05 * missing < SIMILARITY_THRESHOLD) {
        return null;
      }
      shared = countSharedSorted(target.words, reference.words);
    }
    similarity = (2 * shared) / totalWords;
  }

  const sameWords = shared === targetLen && shared === referenceLen;
  const hasCombinedGenders = target.combinedGenders || reference.combinedGenders;
  const bothOnlyDimensions = target.onlyDimensions && reference.onlyDimensions;
  const multiEndMismatch = Boolean(
    target.multiEndTitle && reference.multiEndTitle && target.multiEndTitle !== reference.multiEndTitle
  );
  const exact =
    missing === 0 &&
    sameWords &&
    !hasCombinedGenders &&
    !bothOnlyDimensions &&
    !multiEndMismatch;

  const score = exact ? 1 : Math.max(0, similarity - 0.05 * missing);
  if (!exact && score < SIMILARITY_THRESHOLD) {
    return null;
  }

  // Only build human-readable differences for surviving candidates.
  const differences: string[] = [];
  if (missing > 0) {
    let di = 0;
    let dj = 0;
    while (di < targetKeys.length && dj < referenceKeys.length) {
      const tk = targetKeys[di]!;
      const rk = referenceKeys[dj]!;
      if (tk === rk) {
        di += 1;
        dj += 1;
      } else if (tk < rk) {
        const mine = target.dimensions.get(tk)!;
        differences.push(`Sans ${DIMENSION_LABELS[tk]} dans la référence (ligne : ${mine.map(displayDimension).join(", ")})`);
        di += 1;
      } else {
        const theirs = reference.dimensions.get(rk)!;
        differences.push(`Sans ${DIMENSION_LABELS[rk]} sur la ligne (référence : ${theirs.map(displayDimension).join(", ")})`);
        dj += 1;
      }
    }
    while (di < targetKeys.length) {
      const tk = targetKeys[di]!;
      const mine = target.dimensions.get(tk)!;
      differences.push(`Sans ${DIMENSION_LABELS[tk]} dans la référence (ligne : ${mine.map(displayDimension).join(", ")})`);
      di += 1;
    }
    while (dj < referenceKeys.length) {
      const rk = referenceKeys[dj]!;
      const theirs = reference.dimensions.get(rk)!;
      differences.push(`Sans ${DIMENSION_LABELS[rk]} sur la ligne (référence : ${theirs.map(displayDimension).join(", ")})`);
      dj += 1;
    }
  }

  if (!sameWords) {
    const onlyTarget: string[] = [];
    const onlyReference: string[] = [];
    let wi = 0;
    let wj = 0;
    while (wi < targetLen && wj < referenceLen) {
      const tw = target.words[wi]!;
      const rw = reference.words[wj]!;
      if (tw === rw) {
        wi += 1;
        wj += 1;
      } else if (tw < rw) {
        onlyTarget.push(tw);
        wi += 1;
      } else {
        onlyReference.push(rw);
        wj += 1;
      }
    }
    while (wi < targetLen) {
      onlyTarget.push(target.words[wi]!);
      wi += 1;
    }
    while (wj < referenceLen) {
      onlyReference.push(reference.words[wj]!);
      wj += 1;
    }
    if (onlyReference.length > 0) differences.push(`Mots en plus dans la référence : ${onlyReference.join(", ")}`);
    if (onlyTarget.length > 0) differences.push(`Mots absents de la référence : ${onlyTarget.join(", ")}`);
  }

  if (hasCombinedGenders) {
    differences.push("Confirmez à quelle extrémité correspond chaque filetage mâle ou femelle.");
  }
  if (bothOnlyDimensions) {
    differences.push("Les cotes seules ne désignent pas une prestation.");
  }
  if (multiEndMismatch) {
    differences.push("Vérifiez la position des sorties de ce raccord.");
  }

  return { exact, score, differences };
}

type Ranked = PriceReuseCandidate & { index: number; section: number; priceKey: string };

function byRank(left: Ranked, right: Ranked) {
  return Number(right.exact) - Number(left.exact) || right.score - left.score || right.section - left.section ||
    left.index - right.index;
}

/** One result per target line, in the target order; deterministic for the same input. */
export function matchPriceReuseLines(input: {
  targets: readonly PriceReuseTargetLine[];
  references: readonly PriceReuseReferenceLine[];
}): PriceReuseMatch[] {
  const references = input.references.map((line, index) => ({
    line, index, signature: signatureOf(line.title), unit: unitOf(line.unitCode), section: wordsOf(normalize(line.sectionPath.join(" "))),
  })).filter((entry) => entry.line.priced && !entry.signature.empty);

  // Pre-filter by unit, DN, and inverted word postings to avoid O(T * R) scans inside large unit buckets.
  const byUnitAndDn = new Map<string, number[]>();
  const byUnitWord = new Map<string, Map<string, number[]>>();
  const byUnitEmptyWords = new Map<string, number[]>();
  const unitsBySignature = new Map<string, Set<string>>();
  const push = (map: Map<string, number[]>, key: string, position: number) => {
    const list = map.get(key);
    if (list) list.push(position);
    else map.set(key, [position]);
  };
  references.forEach((entry, position) => {
    const signature = signatureKey(entry.signature);
    if (entry.unit) (unitsBySignature.get(signature) ?? unitsBySignature.set(signature, new Set()).get(signature)!).add(entry.unit);
    if (!entry.unit) return;
    push(byUnitAndDn, `${entry.unit}\u0000${entry.signature.dnKey ?? ""}`, position);
    const words = entry.signature.words;
    if (words.length === 0) {
      push(byUnitEmptyWords, entry.unit, position);
    } else {
      let wordIndex: Map<string, number[]> | undefined = byUnitWord.get(entry.unit);
      if (!wordIndex) {
        wordIndex = new Map<string, number[]>();
        byUnitWord.set(entry.unit, wordIndex);
      }
      for (let wi = 0; wi < words.length; wi += 1) {
        push(wordIndex, words[wi]!, position);
      }
    }
  });

  const stamp = new Uint32Array(references.length);
  const sharedCounts = new Uint16Array(references.length);
  let currentStamp = 0;

  return input.targets.map((target): PriceReuseMatch => {
    const signature = signatureOf(target.title);
    const unit = unitOf(target.unitCode);
    if (signature.empty) return { lineId: target.id, status: "new", proposedReferenceId: null, candidates: [], notes: [] };
    const section = wordsOf(normalize(target.sectionPath.join(" ")));
    const dn = signature.dnKey;
    const ranked: Ranked[] = [];

    if (unit !== null) {
      const targetWords: readonly string[] = signature.words;
      if (targetWords.length === 0) {
        const emptyBucket: number[] | undefined = byUnitEmptyWords.get(unit);
        if (emptyBucket) {
          for (let i = 0; i < emptyBucket.length; i += 1) {
            const reference = references[emptyBucket[i]!]!;
            if (dn && reference.signature.dnKey && reference.signature.dnKey !== dn) continue;
            const comparison = compareIfCandidate(signature, reference.signature, 0);
            if (!comparison) continue;
            ranked.push({
              referenceId: reference.line.id,
              exact: comparison.exact,
              score: comparison.score,
              differences: comparison.differences,
              index: reference.index,
              section: dice(section, reference.section),
              priceKey: reference.line.priceKey,
            });
          }
        }
      } else {
        const dnMatching: number[] | undefined = dn ? byUnitAndDn.get(`${unit}\u0000${dn}`) : undefined;
        const dnAbsent: number[] | undefined = dn ? byUnitAndDn.get(`${unit}\u0000`) : undefined;
        const dnBucketCost = dn
          ? (dnMatching?.length ?? 0) + (dnAbsent?.length ?? 0)
          : Number.POSITIVE_INFINITY;
        const unitWords: Map<string, number[]> | undefined = byUnitWord.get(unit);
        let postingCost = 0;
        if (unitWords) {
          for (let wi = 0; wi < targetWords.length; wi += 1) {
            postingCost += unitWords.get(targetWords[wi]!)?.length ?? 0;
          }
        }

        if (dn && dnBucketCost <= postingCost) {
          const scanList = (list: number[] | undefined) => {
            if (!list) return;
            for (let i = 0; i < list.length; i += 1) {
              const reference = references[list[i]!]!;
              const comparison = compareIfCandidate(signature, reference.signature);
              if (!comparison) continue;
              ranked.push({
                referenceId: reference.line.id,
                exact: comparison.exact,
                score: comparison.score,
                differences: comparison.differences,
                index: reference.index,
                section: dice(section, reference.section),
                priceKey: reference.line.priceKey,
              });
            }
          };
          scanList(dnMatching);
          scanList(dnAbsent);
        } else if (unitWords && postingCost > 0) {
          currentStamp += 1;
          const candidatePositions: number[] = [];
          for (let wi = 0; wi < targetWords.length; wi += 1) {
            const posting: number[] | undefined = unitWords.get(targetWords[wi]!);
            if (!posting) continue;
            for (let pi = 0; pi < posting.length; pi += 1) {
              const pos = posting[pi]!;
              if (stamp[pos] !== currentStamp) {
                stamp[pos] = currentStamp;
                sharedCounts[pos] = 1;
                candidatePositions.push(pos);
              } else {
                sharedCounts[pos] = sharedCounts[pos]! + 1;
              }
            }
          }
          for (let ci = 0; ci < candidatePositions.length; ci += 1) {
            const pos = candidatePositions[ci]!;
            const reference = references[pos]!;
            if (dn && reference.signature.dnKey && reference.signature.dnKey !== dn) continue;
            const comparison = compareIfCandidate(signature, reference.signature, sharedCounts[pos]!);
            if (!comparison) continue;
            ranked.push({
              referenceId: reference.line.id,
              exact: comparison.exact,
              score: comparison.score,
              differences: comparison.differences,
              index: reference.index,
              section: dice(section, reference.section),
              priceKey: reference.line.priceKey,
            });
          }
        }
      }
    }
    ranked.sort(byRank);
    // The same price repeated (same designation in several sections) is one article: keep its best-placed line.
    const exactPrices = new Set<string>();
    const kept = ranked.filter((candidate) => {
      if (!candidate.exact) return true;
      if (exactPrices.has(candidate.priceKey)) return false;
      exactPrices.add(candidate.priceKey);
      return true;
    }).slice(0, PRICE_REUSE_MAX_CANDIDATES);
    const candidates = kept.map(({ referenceId, exact, score, differences }) => ({
      referenceId, exact, score: Math.round(score * 1000) / 1000, differences,
    }));
    const notes: string[] = [];
    if (candidates.length === 0) {
      if (unit === null) notes.push("Ligne sans unité : le prix ne peut pas être repris.");
      const otherUnits = [...(unitsBySignature.get(signatureKey(signature)) ?? [])].filter((other) => other !== unit);
      for (const other of otherUnits.sort()) notes.push(`Même désignation en ${other} dans la référence : unité à vérifier.`);
      return { lineId: target.id, status: "new", proposedReferenceId: null, candidates, notes };
    }
    if (exactPrices.size > 1) {
      notes.push("Plusieurs prix pour cet article dans la référence : choisissez la section qui correspond.");
      return { lineId: target.id, status: "to_review", proposedReferenceId: candidates[0].referenceId, candidates, notes };
    }
    return {
      lineId: target.id, status: candidates[0].exact ? "identical" : "to_review",
      proposedReferenceId: candidates[0].referenceId, candidates, notes,
    };
  });
}
