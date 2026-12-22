import { NETWORK_MATERIALS } from "@/lib/takeoff/rules/network-diameters";
import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { textFrame } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { networkOfLegendText, PAGE_CODES, parsePipeLabel } from "@/lib/takeoff/vectors/vocabulary";

// The codes that name another network at another design office (vocabulary.ts PAGE_CODES): the page decides. What it
// writes beside the code, in its legend, comes first: its network, or something else. Without a definition, « REC » is the
// return of the hot water on a page that labels hot water pipes and no return under its usual name, on a pipe of a
// material hot water runs in. Anywhere else the label keeps the code as a fluid the estimate does not know: a member says
// what its colour is.

/** The network whose own pipes a page must label for the code to be read without a definition. */
const COMPANION = { RECS: "ECS" } as const;
/** How far right of its code a legend's words may start, in text heights. */
const DEFINITION_REACH = 14;
const WORDS = /\p{L}{4,}/u;

/** What the page writes beside a code that stands alone or before « : », « = » or « - »: never a pipe's label nor its sub-network (« REC-Nord »). */
function definitionsOf(code: string, lines: readonly VectorText[]): string[] {
  const alone = new RegExp(`^\\s*${code}\\s*[:=.–—-]*\\s*$`, "u"), defined = new RegExp(`^\\s*${code}(?:\\s*[:=]|\\s+[–—-]?)\\s*(\\S.*)$`, "u");
  return lines.flatMap((line) => {
    if (!alone.test(line.str)) {
      const text = defined.exec(line.str)?.[1];
      const label = text ? parsePipeLabel(text) : null;
      return text && label?.dn === null && label.material === null ? [text] : [];
    }
    const frame = textFrame(line.angle);
    let next: { along: number; text: string } | null = null;
    for (const other of lines) {
      if (other === line || Math.abs(other.angle - line.angle) > 0.02) continue;
      const along = frame.along(other.x - line.x, other.y - line.y) - line.width;
      if (along < 0 || along > DEFINITION_REACH * line.height || Math.abs(frame.up(other.x - line.x, other.y - line.y)) > 0.5 * line.height) continue;
      if (!next || along < next.along) next = { along, text: other.str };
    }
    return next ? [next.text] : [];
  }).filter((text) => WORDS.test(text));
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
