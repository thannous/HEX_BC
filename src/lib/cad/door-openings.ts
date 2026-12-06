import { cadOpenGates, type CadDrawing } from "./model";

const doorName = /porte|door|menui/i;
const doorTag = /^(?:rep[eè]re[_ -]porte|door[_ -]?(?:mark|id)|num[eé]ro[_ -]?porte)$/i;
const genericTag = /^(?:rep[eè]re|mark)$/i;

/** One occurrence per opening. The DXF reader emits parent INSERTs before their children. */
export function drawingDoorOpenings(drawing: CadDrawing, shown: readonly boolean[]) {
  const gates = cadOpenGates(drawing, (layer) => shown[layer]);
  const candidates = drawing.inserts.map((insert) => {
    if (!shown[insert.layer] || (insert.gate >= 0 && !gates[insert.gate])) return null;
    const block = drawing.blocks[insert.block]?.label ?? "";
    const mark = insert.attributes.find((attribute) => doorTag.test(attribute.tag));
    const tag = mark ?? insert.attributes.find((attribute) => genericTag.test(attribute.tag));
    const onDoorLayer = doorName.test(drawing.layers[insert.layer].name);
    const specific = !!mark || doorName.test(block) || (onDoorLayer && !!tag?.value);
    return { label: tag?.value || block, specific, onDoorLayer };
  });
  // An unmarked assembly on the doors layer may contain several marked doors.
  const containsDoor = new Uint8Array(candidates.length);
  for (let i = candidates.length - 1; i >= 0; i--) {
    const parent = drawing.inserts[i].parent;
    if (parent >= 0 && (candidates[i]?.specific || containsDoor[i])) containsDoor[parent] = 1;
  }
  const insideOpening = new Uint8Array(candidates.length);
  const openings: { tag: string; source: string }[] = [];
  candidates.forEach((candidate, i) => {
    const parent = drawing.inserts[i].parent;
    if (parent >= 0 && insideOpening[parent]) {
      insideOpening[i] = 1;
    } else if (candidate && (candidate.specific || (candidate.onDoorLayer && !containsDoor[i]))) {
      insideOpening[i] = 1;
      openings.push({ tag: candidate.label, source: "INSERT-" + i });
    }
  });
  return openings;
}
