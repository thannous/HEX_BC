import { cadOpenGates, type CadDrawing } from "./model";

const doorName = /porte|door|menui/i;
const doorTag = /^(?:rep[eè]re[_ -]porte|door[_ -]?(?:mark|id)|num[eé]ro[_ -]?porte)$/i;
const genericTag = /^(?:rep[eè]re|mark)$/i;
const fittingName = /poignee|paumelle|charniere|gond|serrure|quincaillerie|ferrure|loquet|cadre|chambranle|huisserie|dormant|bequille|gache|handle|hinge|lockset|hardware|latch|closer|frame|jamb|escutcheon|knob|doorstop/;
const assemblyName = /ensemble|assemblage|assembly|groupe|group|collection|container/;

/** One occurrence per opening. The DXF reader emits parent INSERTs before their children. */
export function drawingDoorOpenings(drawing: CadDrawing, shown: readonly boolean[]) {
  const gates = cadOpenGates(drawing, (layer) => shown[layer]);
  const ignored = new Uint8Array(drawing.inserts.length);
  const candidates = drawing.inserts.map((insert, index) => {
    const block = drawing.blocks[insert.block]?.label ?? "";
    const name = block.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    if (ignored[insert.parent] || !shown[insert.layer] ||
        (insert.gate >= 0 && !gates[insert.gate]) || fittingName.test(name)) {
      ignored[index] = 1;
      return null;
    }
    const mark = insert.attributes.find((attribute) => attribute.value.trim() && doorTag.test(attribute.tag));
    const tag = mark ?? insert.attributes.find((attribute) => attribute.value.trim() && genericTag.test(attribute.tag));
    const onDoorLayer = doorName.test(drawing.layers[insert.layer].name);
    const named = doorName.test(name);
    const assembly = assemblyName.test(name);
    // An attributed opening outranks a block name, and a block name outranks the inherited layer.
    let rank = onDoorLayer || named ? 1 : 0;
    if (named && !assembly) rank = 2;
    if (tag && rank && !assembly) rank = 3;
    if (mark) rank = 4;
    return { label: tag?.value || block, rank, assembly };
  });
  const strongestDescendant = new Uint8Array(candidates.length);
  for (let i = candidates.length - 1; i >= 0; i--) {
    const parent = drawing.inserts[i].parent;
    if (parent >= 0) strongestDescendant[parent] = Math.max(strongestDescendant[parent], candidates[i]?.rank ?? 0, strongestDescendant[i]);
  }
  const insideOpening = new Uint8Array(candidates.length);
  const openings: { tag: string; source: string }[] = [];
  candidates.forEach((candidate, i) => {
    const parent = drawing.inserts[i].parent;
    if (parent >= 0 && insideOpening[parent]) {
      insideOpening[i] = 1;
    } else if (candidate?.rank && candidate.rank >= strongestDescendant[i] &&
        !(candidate.assembly && candidate.rank === 1 && strongestDescendant[i] > 0)) {
      insideOpening[i] = 1;
      openings.push({ tag: candidate.label, source: "INSERT-" + i });
    }
  });
  return openings;
}
