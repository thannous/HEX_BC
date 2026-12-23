import { NETWORK_MATERIALS } from "@/lib/takeoff/rules/network-diameters";
import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { textFrame } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { mentionsNetwork, networkOfLegendText, PAGE_CODES, parsePipeLabel } from "@/lib/takeoff/vectors/vocabulary";

// The codes that name another network at another design office (vocabulary.ts PAGE_CODES): the page decides. What it
// writes of the code, in its legend, comes first: its network, or something else. Without a definition, « REC » is the
// return of the hot water on a page that labels hot water pipes and no return under its usual name, on a pipe of a
// material hot water runs in. Anywhere else the label keeps the code as a fluid the estimate does not know: a member says
// what its colour is.

/** The network whose own pipes a page must label for the code to be read without a definition. */
const COMPANION = { RECS: "ECS" } as const;
/** How far from its code the words of a legend may be on their row, in text heights, whatever they say; further, they must name a fluid. */
const DEFINITION_REACH = 14;
const WORDS = /\p{L}{4,}/u;
const FLUID = /(?<!\p{L})(?:eaux?|r[ée]cup|recycl|pluvi|condens)/iu;

const namesFluid = (text: string) => FLUID.test(text) || mentionsNetwork(text);
/** A pipe's own label says what runs in the pipe, never what its code means. */
const isPipeLabel = (text: string) => { const { dn, material } = parsePipeLabel(text); return dn !== null || material !== null; };

/**
 * What the page writes of a code: the words of its line, when they define it (« REC : retour ECS », « Retour ECS (REC) ») or
 * name a fluid (« Réseau REC, eau de récupération »); the nearest words of its row when it stands alone, on either side.
 * Never a pipe's label, its sub-network (« REC-Nord ») nor a note (« Colonne REC »).
 */
function definitionsOf(code: string, lines: readonly VectorText[]): string[] {
  const word = new RegExp(`(?<![\\p{L}\\p{N}])${code}(?![\\p{L}\\p{N}])`, "u");
  const defined = new RegExp(`^\\s*${code}(?:\\s*[:=(]|\\s+[–—-]?)\\s*\\S|[:=(]\\s*${code}\\s*\\)?\\s*$`, "u");
  return lines.flatMap((line) => {
    if (!word.test(line.str)) return [];
    const rest = line.str.replace(word, " ").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (rest) return WORDS.test(rest) && !isPipeLabel(line.str) && (defined.test(line.str) || namesFluid(rest)) ? [rest] : [];
    const frame = textFrame(line.angle);
    let next: { gap: number; text: string } | null = null;
    for (const other of lines) {
      if (other === line || Math.abs(other.angle - line.angle) > 0.02 || !WORDS.test(other.str)) continue;
      if (Math.abs(frame.up(other.x - line.x, other.y - line.y)) > 0.5 * line.height) continue;
      const along = frame.along(other.x - line.x, other.y - line.y), gap = Math.max(along - line.width, -along - other.width);
      if (gap < -0.5 * line.height || (next && gap >= next.gap) || isPipeLabel(other.str) || (gap > DEFINITION_REACH * line.height && !namesFluid(other.str))) continue;
      next = { gap, text: other.str };
    }
    return next ? [next.text] : [];
  });
}

/** The labels of a page, those of a code it bears out carrying their network. */
export function namePageCodes(labels: readonly LabelBlock[], lines: readonly VectorText[]): LabelBlock[] {
  const codes = new Set(labels.flatMap(({ label: { unlistedFluid } }) => (unlistedFluid && Object.hasOwn(PAGE_CODES, unlistedFluid) ? [unlistedFluid] : [])));
  if (!codes.size) return [...labels];
  const printed = new Set(labels.map(({ label }) => label.network));
  const borneOut = new Set([...codes].filter((code) => {
    const network = PAGE_CODES[code], definitions = definitionsOf(code, lines);
    if (definitions.length) return definitions.every((text) => networkOfLegendText(text) === network);
    return printed.has(COMPANION[network as keyof typeof COMPANION]) && !printed.has(network);
  }));
  return labels.map((block) => {
    const { unlistedFluid, ...label } = block.label;
    if (!unlistedFluid || !borneOut.has(unlistedFluid)) return block;
    const network = PAGE_CODES[unlistedFluid];
    return label.material && NETWORK_MATERIALS[network].includes(label.material) ? { ...block, label: { ...label, network } } : block;
  });
}
