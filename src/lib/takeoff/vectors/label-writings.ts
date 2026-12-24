import { parsePipeLabel } from "@/lib/takeoff/vectors/vocabulary";

// The other ways design offices write a pipe's label, put back in the order and the spacing parsePipeLabel reads: the code
// glued to its size (« EUØ100 »), the unit glued to it (« Ø200mm »), the network after the size (« Ø250 PVC EP 3 % »), a size
// without a sign (« PVC 100 », « EU 100 », « EF 14/16 »), the number of a stack (« EP05 Ø100 »), the number before its sign
// (« 225Ø @ 1:80 », « Ø = 600 mm »). Only the vector reading asks for them (labels.ts readMergedLabelBlocks): the text of the
// label stays the printed one.

/** Codes a plan glues to a size or prints after it. In capitals only: « ep » is a thickness, « ev » a word of a note. */
const CODES = "EUV|EUG|EU|EV|EP|VP|EFS|EF|ECS|EC|EG|AEP|COND|GAZ|RIA";
const SIGN = "[Øø⌀∅]";
/** The outer diameters gravity pipes are sold in, and the nominal ones of the largest. */
const DRAIN_SIZES = new Set([32, 40, 50, 63, 75, 80, 90, 100, 110, 125, 140, 150, 160, 200, 250, 300, 315, 400, 500, 600]);
const SIZE_FIRST = new RegExp(String.raw`^(?:\d{1,2}(?:[.,]\d+)?\s*%\s*)?(?:DN\s*|${SIGN}\s*)\d{2,4}(?![\d.,]*\d)`, "i");
/** A thickness, a cost or a level after the code, never the network of the size before it (« Ø100 EP 10 cm »). */
const CODE_AFTER = new RegExp(String.raw`(?<![\p{L}\p{N}])(${CODES})(?![\p{L}\p{N}]|\s*[:=.]?\s*\d+(?:[.,]\d+)?\s*(?:[cm]?m)\b)`, "gu");
/** A copper or multilayer tube by its two diameters, inner then outer (« 14/16 », « 12x16 »): read by the first, as « Ø14/16 » is. */
const TUBE_PAIR = /(?<![\d/x×.,])(\d{2})\s?[/x×]\s?(\d{2})(?![\d/x×.,]*\d|\s*[x×/])/;
/** An outer diameter by its wall (« 16x2 », « 20x2,0 »). */
const TUBE_WALL = /(?<![\d/x×.,])([1-6]\d)(?=\s?[x×]\s?\d(?:[.,]\d)?(?![\d.,]*\d))/;

/**
 * A size whose number does not follow its sign: before it (« 450Ø », « 100 mm Ø »), past an « = », after « dia. », or without
 * a sign, before a slope (« 225 @ 1:84 »). « 3 Ø 100 » counts three holes.
 */
const NUMBER_FIRST: ReadonlyArray<[RegExp, string]> = [
  [new RegExp(String.raw`${SIGN}\s*[=:]\s*(\d{2,4})(?!\d)(?:\s?mm\b)?`, "gu"), "Ø$1"],
  [new RegExp(String.raw`(?<![\d.,/x×]|\d\s)(\d{2,4})\s?(?:mm\s?)?${SIGN}(?!\s*\d)`, "gu"), "Ø$1 "],
  [/(?<![\p{L}\p{N}])dia\.?\s*(\d{2,4})(?!\d)(?:\s?mm\b)?/giu, "Ø$1"],
  [/(?<![\d.,/x×]|\d\s)(\d{2,4})\s?(?:mm\s?)?dia\b/giu, "Ø$1 "],
  [new RegExp(String.raw`(?<!${SIGN}\s*|DN\s*|[\d.,/x×])(\d{2,4})(?=(?:\s?mm)?\s*@\s*1\s*[:/]\s*\d)`, "giu"), "Ø$1"],
];
const NETWORK_FIRST = /^(?:EUV|EU|EV|VP)(?:\/EV)?[\s-]+/u;

/** `text` as parsePipeLabel reads it, or `text` itself when it is written as usual. */
export function usualWriting(text: string): string {
  let out = text
    .replace(new RegExp(String.raw`(?<![\p{L}\p{N}])(${CODES})(?=(?:${SIGN}|DN)\s*\d)`, "gu"), "$1 ")
    .replace(new RegExp(String.raw`(?<=(?:DN|${SIGN})\s*\d{1,4})(?=mm\b|(?:${CODES})(?![\p{L}\p{N}]))`, "giu"), " ")
    .replace(/(?<![\p{L}\p{N}])diam(?:[èe]tre)?\.?\s*(?=(?!10\b)\d{2,4}\b)/giu, "Ø")
    // A material by one small letter after the code (« EUf »).
    .replace(/(?<![\p{L}\p{N}])(EU|EV|EP|EUV|VP)([a-z])(?=\s)/gu, "$1 $2")
    // The number of a stack is no part of its network's code (« EP05 Ø100 », « EP18+19 - Ø140 »).
    .replace(new RegExp(String.raw`^(EUV|EU|EV|EP|VP)\d{1,2}(?:\+\d{1,2})*(?=\s*-?\s*(?:DN|${SIGN})\s*\d)`, "u"), "$1 ");
  if (parsePipeLabel(out).dn === null) out = NUMBER_FIRST.reduce((read, [pattern, usual]) => read.replace(pattern, usual), out).trim();
  if (SIZE_FIRST.test(out)) {
    const after = out.replace(SIZE_FIRST, "");
    const codes = new Set([...after.matchAll(CODE_AFTER)].map(([, code]) => code));
    if (codes.size === 1) out = `${[...codes][0]} ${out}`;
  }
  const { network, dn } = parsePipeLabel(out);
  if (dn !== null) return out;
  const pair = new RegExp(String.raw`(?<=${SIGN}\s*)(\d{2})(?=\s?[x×]\s?\d{1,2}(?:[.,]\d)?(?!\d))`, "u");
  if (pair.test(out)) return out.replace(pair, "$1 ");
  if (network === "EF" || network === "ECS" || network === "RECS" || network === "EFA" || network === "HW") {
    if (TUBE_WALL.test(out)) return out.replace(TUBE_WALL, "Ø$1 ");
    const tube = TUBE_PAIR.exec(out);
    const [inner, outer] = tube ? [Number(tube[1]), Number(tube[2])] : [0, 0];
    return tube && outer > inner && outer - inner <= 7 ? out.replace(TUBE_PAIR, "Ø$1 /$2") : out;
  }
  // A size without a sign: a number a gravity pipe is sold in, right after its material or its network, and nothing else
  // but a unit, a slope or a class. « EP 100 » is a thickness as often as a pipe.
  const bare = /^((?:(?:EUV|EU|EV|VP)(?:\/EV)?[\s-]+)?(?:(?:PVC|pvc|fonte|Fonte|FONTE|gr[èe]s|Gr[èe]s|GR[ÈE]S)\s*)?)(\d{2,3})(?=(?:\s*mm)?(?:\s*(?:SN|CR|PN)\s*\d+|\s+(?:PVC|pvc|fonte))?(?:\s+[ip]?\s*=?\s*\d+(?:[.,]\d+)?\s*%)?\s*$)/u.exec(out);
  // The number of a stack (« EU 40 ») is read as a size only with a material, a slope or a class beside it, or from 100 on:
  // no building numbers a hundred of them.
  const named = bare !== null && (/[a-zè]/iu.test(bare[1].replace(NETWORK_FIRST, "")) || out.length > bare[0].length || (bare[1] !== "" && Number(bare[2]) >= 100));
  if (bare && named && DRAIN_SIZES.has(Number(bare[2]))) return `${bare[1].trimEnd()} Ø${out.slice(bare[1].length)}`;
  return out;
}

/** What a pipe's label may print beside its size: its material and class, its slope, its length, its flow, what it serves. */
const BESIDE_SIZE = [
  // Its slope and its length as civil engineers write them: « @ 1:80 », « i = 0,006 m/m », « d = 67,00 m ».
  /@\s*1\s*[:/]\s*\d+(?:\s\d+)?/gu, /\b(?:pente|p|i)?\.?\s*[=:]?\s*0[.,]\d+\s*m\/m/giu, /\bd(?:ist)?\.?\s*=\s*\d+(?:[.,]\d+)?\s*m\b/giu,
  /\bvers\s.*$/iu,
  /\b(?:lg|long(?:ueur)?|l)?\.?\s*=?\s*\d+(?:[.,]\d+)?\s*(?:ml|m)\b/giu,
  /\b(?:pente|p|i)?\.?\s*[=:]?\s*\d+(?:[.,]\d+)?\s*(?:%|‰|[cm]m\/m)/giu,
  /\b(?:SN|CR|PN|SDR|classe?|s[ée]rie)\s*\d+(?:[.,]\d+)?\b/giu, /\b\d{2,3}\s?A\b/gu,
  /\b(?:u?PVC(?:-?[CU])?|PEHD|PE\s?\d{2,3}|PE-?X|PER|PE|PP|multi-?couches?|multi-?c|cuivre|cu|acier|inox|galva|fonte|gr[èe]s|b[ée]ton|SMU)(?![\p{L}\p{N}])/giu,
  /(?<![\p{L}])(?:noirs?|galvanis[ée]e?s?|[ée]crouis?|recuits?|ductiles?|pression|[ée]vacuation|r[ée]seau(?:\s+[A-Z]?\d{1,2})?|tubes?|tuyaux?|canalisations?|conduites?|collecteurs?|aller|retour|d[ée]part|pente|calo\p{L}*|isol\p{L}*|mm)(?![\p{L}])/giu,
];

/** Whether a text prints a pipe's size, what goes with it, and neither a network nor anything else (« DN 100 », « Ø200 PVC SN8 3 % -> »). */
export function isPipeSizeAlone(text: string): boolean {
  const usual = usualWriting(text.replace(/\s+/g, " ").trim()), { network, dn, unlistedFluid } = parsePipeLabel(usual);
  if (network !== null || dn === null || unlistedFluid) return false;
  const size = /(?:DN\s*|[Øø⌀∅]\s*)\d{1,4}(?:[.,]\d)?(?![\d.,]*\d)(?:\s*[/x×]\s*\d{1,2}(?:[.,]\d{1,2})?(?!\d))?/i;
  if (!size.test(usual)) return false;
  return !/[\p{L}\p{N}]/u.test(BESIDE_SIZE.reduce((rest, pattern) => rest.replace(pattern, " "), usual.replace(size, " ")));
}
