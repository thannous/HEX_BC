import type { SymbolExample } from "./count-marks-symbol-contracts";
import {
  COUNT_MARK_DUPLICATE_POINTS, mayBeSameCountObject, shownSearchProposal, type CountMarkPageSize, type CountMarkShown,
} from "./count-marks-view";
import { boxContains, type Box } from "./vectors/geometry";

/**
 * Rapproche les repères retenus de cette feuille des détections encore en jeu.
 * La preuve reste au point détecté, même si le repère a été déplacé depuis.
 * Une position ne peut couvrir qu'un seul symbole, même à cheval sur deux cadres.
 */
export function checkSymbolPositions(shown: readonly CountMarkShown[], example: SymbolExample, size: CountMarkPageSize,
  exclusions: readonly Box[] = []) {
  const proposalOf = shownSearchProposal(shown, example);
  const detections = shown.flatMap((mark, index) => {
    if (mark.state !== "retained" && mark.state !== "proposed" && mark.state !== "to_attribute") return [];
    const point = proposalOf(mark.mark);
    if (!point || exclusions.some((box) => boxContains(box, point))) return [];
    return [{ point, number: index + 1, retained: mark.state === "retained", nearby: [] as number[] }];
  });

  // Sur une grande feuille, éviter de comparer chaque repère aux 200 détections
  // possibles à chaque décision, même si les équipements sont alignés.
  const cells: (typeof detections | undefined)[] = [];
  const side = 32;
  const cell = (v: number) => Math.max(0, Math.min(side - 1, Math.floor(v * side)));
  const marginX = (COUNT_MARK_DUPLICATE_POINTS + 1e-9) / size.width;
  const marginY = (COUNT_MARK_DUPLICATE_POINTS + 1e-9) / size.height;
  for (const detection of detections) {
    const { x, y, box } = detection.point;
    const left = cell(Math.min(x - marginX, box?.[0] ?? x));
    const right = cell(Math.max(x + marginX, box?.[2] ?? x));
    const top = cell(Math.min(y - marginY, box?.[1] ?? y));
    const bottom = cell(Math.max(y + marginY, box?.[3] ?? y));
    for (let row = top; row <= bottom; row++) {
      for (let col = left; col <= right; col++) (cells[row * side + col] ??= []).push(detection);
    }
  }

  let assigned = 0;
  shown.forEach((mark, index) => {
    if (mark.state !== "retained") return;
    let nearest: typeof detections[number] | undefined;
    let best = Infinity;
    for (const detection of cells[cell(mark.y) * side + cell(mark.x)] ?? []) {
      const { x, y, box } = detection.point;
      const inside = box && mark.x >= box[0] && mark.x <= box[2] && mark.y >= box[1] && mark.y <= box[3];
      if (!inside && !mayBeSameCountObject(mark, detection.point, size)) continue;
      const distance = ((mark.x - x) * size.width) ** 2 + ((mark.y - y) * size.height) ** 2;
      if (distance < best || (distance === best && detection.number === index + 1)) {
        nearest = detection;
        best = distance;
      }
    }
    if (nearest) {
      nearest.nearby.push(index + 1);
      assigned++;
    }
  });

  // Un candidat encore à relire ne constitue pas un oubli à lui seul.
  const duplicates = detections.filter(({ nearby }) => nearby.length > 1);
  const compensated = duplicates.length > 0 && assigned >= detections.length;
  const missing = detections.filter((d) => !d.nearby.length && (d.retained || compensated));
  return { duplicates, missing };
}
