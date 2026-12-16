import type { PlanShapeBox, PlanShapeKind } from "@/lib/takeoff/plan-shapes/contracts";
import { planShapeOutline } from "@/lib/takeoff/plan-shapes/geometry";

export function Outline({ box, kind, stroke, weight }: { box: PlanShapeBox; kind: PlanShapeKind; stroke: string; weight: number }) {
  const shape = planShapeOutline(kind, box, 1, 1);
  const props = { fill: "none", stroke, strokeWidth: weight, vectorEffect: "non-scaling-stroke" };
  if (shape.element === "ellipse") return <ellipse {...props} cx={shape.cx} cy={shape.cy} rx={shape.rx} ry={shape.ry} />;
  if (shape.element === "rect") return <rect {...props} x={shape.x} y={shape.y} width={shape.width} height={shape.height} />;
  return <polygon {...props} points={shape.points} />;
}
