/**
 * What an observation's evidence cites (owner decision of 2026-12-08): the terms it quotes (« … », “…”, "…"), else its
 * words written in capitals (« un LAVABO et un LM »), apart from plan vocabulary and function words that name no
 * fixture. Pure and light: the server's locator (count-mark-labels.ts, which re-exports these and adds the poste's own
 * fallback terms) and the plan's « Surbrillance du poste » (poste-highlight.ts, in the browser) read the same terms.
 */

/** One character as the terms compare it: no accent, lower case. */
export const foldCharacter = (character: string) => character.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export type LabelToken = { text: string; start: number; end: number };

/** Whole tokens of a text, case and accents folded, with their place in it (a separator is anything else). */
export function labelTokens(value: string): LabelToken[] {
  const found: LabelToken[] = [];
  if (/^[ -~]*$/.test(value)) {
    const words = /[a-zA-Z0-9]+/g;
    let token;
    while ((token = words.exec(value))) {
      found.push({ text: token[0].toLowerCase(), start: token.index, end: words.lastIndex });
    }
    return found;
  }
  let current: LabelToken | null = null;
  for (let index = 0; index < value.length; index += 1) {
    const folded = foldCharacter(value[index]);
    if (/^[a-z0-9]+$/.test(folded)) {
      if (current) {
        current.text += folded;
        current.end = index + 1;
      } else current = { text: folded, start: index, end: index + 1 };
    } else if (current) {
      found.push(current);
      current = null;
    }
  }
  if (current) found.push(current);
  return found;
}

const QUOTED = /«\s*([^«»]{1,80}?)\s*»|“([^“”]{1,80})”|"([^"]{1,80})"/gu;

/**
 * The most tokens a quote may have to be searched: a label of three lines (« Tampon de visite » / « ht 1.1 m R99 », a
 * height being two tokens) quoted whole. A longer quote is a sentence, and the evidence's other terms are read instead.
 * A quote of more than QUOTE_SHORT_TOKENS that the page does not hold counts as not quoted (ownCitedTerms): before labels
 * of several lines were read, such a quote was never searched, and the evidence's capital words stood in for it.
 */
const QUOTE_MAX_TOKENS = 12;
export const QUOTE_SHORT_TOKENS = 6;

/** The terms an evidence quotes, as written, each once (folded), with a letter, at most QUOTE_MAX_TOKENS tokens, not only function words. */
export function quotedTerms(evidence: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const match of evidence.matchAll(QUOTED)) {
    const term = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    const tokens = labelTokens(term);
    const key = tokens.map((token) => token.text).join(" ");
    if (!tokens.length || tokens.length > QUOTE_MAX_TOKENS || !/[a-z]/.test(key) || onlyFunctionWords(tokens) || seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms;
}

/**
 * Capital words of a plan that never label a fixture: the schematic's own heading (TYPE), sizes and materials (DN, PVC, PE,
 * PER), networks (EF, EC, ECS, EFS, EU, EV, EP), levels (RDC, SS, R), and the abbreviations a sentence may write in
 * capitals (NB).
 */
const CAPITAL_STOPWORDS = new Set(["TYPE", "DN", "PVC", "PE", "PER", "EF", "EC", "ECS", "EFS", "EU", "EV", "EP", "RDC", "SS",
  "R", "NB"]);
/**
 * French function words (folded): a label written in capitals holds them (« SIPHON DE SOL »), but alone they name
 * nothing and a plan prints them everywhere (every lowercase « de » is a whole token « DE »). Never a term on their own.
 */
const FUNCTION_WORDS = new Set(["a", "au", "aux", "avec", "c", "ce", "d", "dans", "de", "des", "du", "en", "entre", "et", "l",
  "la", "le", "les", "ou", "par", "pour", "qu", "sans", "selon", "ses", "son", "sa", "sous", "sur", "un", "une", "vers"]);
/** Whether every token of a term is a function word (« de », « à la », « D' »): such a term locates nothing. */
export const onlyFunctionWords = (tokens: readonly LabelToken[]) => tokens.every((token) => FUNCTION_WORDS.has(token.text));
const CAPITAL_WORD = /(?<![\p{L}\p{N}])\p{Lu}{2,}(?![\p{L}\p{N}])/gu;

/** The words of an evidence written entirely in capitals (two letters or more, accents allowed), each once, stopwords out. */
export function capitalTerms(evidence: string): string[] {
  const seen = new Set<string>();
  return [...evidence.matchAll(CAPITAL_WORD)].map((match) => match[0]).filter((word) => {
    const tokens = labelTokens(word);
    const key = tokens.map((token) => token.text).join(" ");
    if (CAPITAL_STOPWORDS.has(word) || !key || onlyFunctionWords(tokens) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The terms an evidence cites of its own: its quotes, else its capital words; none when it cites nothing (the poste's
 * fallback terms are the locator's alone: they never stand in for what the model said it read). With the page known
 * (`onPage`: whether it holds a term), a long quote it does not hold is no quote (QUOTE_SHORT_TOKENS).
 */
export function ownCitedTerms(evidence: string, onPage?: (term: string) => boolean): string[] {
  const quoted = quotedTerms(evidence).filter((term) => !onPage || labelTokens(term).length <= QUOTE_SHORT_TOKENS || onPage(term));
  return quoted.length ? quoted : capitalTerms(evidence);
}
