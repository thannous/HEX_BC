import { svgPointsOf } from "@/components/takeoff/plan-overlay-geometry";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";

import type { ItemDetailPageFrame } from "./ItemDetailPlanPane";

export function PlanAreasLayer({ frame, areas }: { frame: ItemDetailPageFrame; areas: readonly TakeoffPlanArea[] }) {
  const here = areas.filter((area) => area.page === frame.page);
  if (!here.length) return null;
  const width = frame.size.width * frame.scale;
  const height = frame.size.height * frame.scale;
  return <svg className="pointer-events-none absolute inset-0 overflow-visible" width={width} height={height} role="img"
    aria-label={here.map((area) => `${area.mode === "include" ? "À mesurer" : "À exclure"} · ${area.label}`).join(", ")}>
    {here.map((area) => {
      const color = area.mode === "include" ? "var(--info)" : "var(--warning)";
      const points = svgPointsOf(area.outline, width, height);
      const top = area.outline.reduce((first, point) => point.y < first.y ? point : first);
      return <g key={area.id}>
        <polygon points={points} fill={color} fillOpacity={0.14} stroke={color} strokeWidth={2} strokeDasharray={area.mode === "exclude" ? "5 3" : undefined} />
        <text x={top.x * width} y={Math.max(12, top.y * height - 5)} fill={color} stroke="var(--paper)" strokeWidth={3} paintOrder="stroke" fontSize={13}>
          {area.mode === "include" ? "À mesurer" : "À exclure"} · {area.label}
        </text>
      </g>;
    })}
  </svg>;
}
