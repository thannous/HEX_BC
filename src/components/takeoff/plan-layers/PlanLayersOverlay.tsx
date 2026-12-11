"use client";

import { useMemo } from "react";

import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { svgPointsOf } from "@/components/takeoff/plan-overlay-geometry";
import { planLayerColorForItem, type PlanLayerPoint, type PlanLayersResponse } from "@/lib/takeoff/plan-layers/contracts";

import { usePlanLayers, type PlanLayersContextValue } from "./PlanLayersScope";

const NUMBER_FR = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });

function centroid(points: readonly PlanLayerPoint[], width: number, height: number): { x: number; y: number } {
  let sx = 0;
  let sy = 0;
  for (const pt of points) {
    sx += pt.x * width;
    sy += pt.y * height;
  }
  return { x: sx / points.length, y: sy / points.length };
}

function ringPath(points: readonly PlanLayerPoint[], width: number, height: number): string {
  return (
    points.map((pt, index) => `${index === 0 ? "M" : "L"}${pt.x * width} ${pt.y * height}`).join(" ") + " Z"
  );
}

/**
 * Read-only SVG overlay laid underneath the active poste's interactive layers.
 * Entirely `pointer-events-none` so active drawing, snapping, counting, and panning are never intercepted.
 */
export function PlanLayersOverlay({ frame }: { frame: ItemDetailPageFrame }) {
  const layers = usePlanLayers();
  const width = frame.size.width * frame.scale;
  const height = frame.size.height * frame.scale;
  const shown = layers && layers.data && layers.hasActiveOverlay && layers.data.page === frame.page && width > 0 && height > 0
    ? layers : null;
  const data = shown?.data ?? null;
  const prefs = shown?.prefs;
  const hiddenSet = shown?.hiddenSet;
  const activeItemId = shown?.activeItemId;
  // Every other poste's traces and marks, rebuilt only when the layers or the sheet's size change.
  return useMemo(() => (data && prefs && hiddenSet && activeItemId !== undefined
    ? overlayOf(data, prefs, hiddenSet, activeItemId, width, height) : null), [activeItemId, data, hiddenSet, height, prefs, width]);
}

function overlayOf(data: PlanLayersResponse, prefs: PlanLayersContextValue["prefs"], hiddenSet: ReadonlySet<string>,
  activeItemId: string, width: number, height: number) {
  const active = activeItemId.toLowerCase();
  const labelByItem = new Map(data.items.map((item) => [item.itemId.toLowerCase(), item.label]));

  const visibleTraces = prefs.showOtherPostes
    ? data.traces.filter((trace) => {
        const id = trace.itemId.toLowerCase();
        if (id === active || hiddenSet.has(id)) return false;
        return trace.kind === "length" ? prefs.showLengths : prefs.showSurfaces;
      })
    : [];

  const visibleMarks =
    prefs.showOtherPostes && prefs.showCounts
      ? data.countMarks.filter((mark) => {
          const id = mark.itemId.toLowerCase();
          return id !== active && !hiddenSet.has(id);
        })
      : [];

  const visibleRooms = prefs.showRooms && prefs.showSurfaces ? data.rooms : [];

  if (visibleTraces.length === 0 && visibleMarks.length === 0 && visibleRooms.length === 0) {
    return null;
  }

  return (
    <svg
      width={width}
      height={height}
      aria-hidden="true"
      data-testid="plan-layers-overlay"
      className="pointer-events-none absolute left-0 top-0"
    >
      {visibleRooms.map((room) => {
        const pathData = [room.points, ...room.holes].map((ring) => ringPath(ring, width, height)).join(" ");
        const center = centroid(room.points, width, height);
        const tagText = room.finishTag ? ` · ${room.finishTag}` : "";
        return (
          <g key={`room-${room.itemId}`} data-layer-kind="room" data-room-id={room.itemId}>
            <path
              d={pathData}
              fill="var(--color-info)"
              fillOpacity={0.12}
              fillRule="evenodd"
              stroke="var(--color-info)"
              strokeOpacity={0.65}
              strokeWidth={1.75}
              strokeDasharray="6 3"
            />
            {prefs.showLabels && (
              <text
                x={center.x}
                y={center.y}
                textAnchor="middle"
                dominantBaseline="central"
                fill="var(--color-foreground)"
                stroke="var(--color-surface)"
                strokeWidth={3}
                paintOrder="stroke"
                fontSize={11}
                fontWeight={600}
              >
                {`${room.designation}${tagText} (${NUMBER_FR.format(room.areaM2)} m²)`}
              </text>
            )}
          </g>
        );
      })}

      {visibleTraces.map((trace) => {
        const color = planLayerColorForItem(trace.itemId);
        const label = labelByItem.get(trace.itemId.toLowerCase()) ?? "";
        const valueText =
          trace.value?.unit === "m"
            ? `${NUMBER_FR.format(trace.value.value)} ml`
            : trace.value?.unit === "m2"
              ? `${NUMBER_FR.format(trace.value.value)} m²`
              : null;
        const coords = svgPointsOf(trace.points, width, height);
        const center = centroid(trace.points, width, height);

        if (trace.kind === "surface") {
          return (
            <g key={`trace-${trace.id}`} data-layer-kind="surface" data-item-id={trace.itemId}>
              <polygon
                points={coords}
                fill={color}
                fillOpacity={0.14}
                stroke={color}
                strokeOpacity={0.65}
                strokeWidth={1.75}
                strokeDasharray="5 3"
              />
              {prefs.showLabels && (
                <text
                  x={center.x}
                  y={center.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill="var(--color-foreground)"
                  stroke="var(--color-surface)"
                  strokeWidth={3}
                  paintOrder="stroke"
                  fontSize={11}
                  fontWeight={600}
                >
                  {valueText ? `${label} · ${valueText}` : label}
                </text>
              )}
            </g>
          );
        }

        return (
          <g key={`trace-${trace.id}`} data-layer-kind="length" data-item-id={trace.itemId}>
            <polyline
              points={coords}
              fill="none"
              stroke={color}
              strokeOpacity={0.7}
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray="6 3"
            />
            {prefs.showLabels && (
              <text
                x={center.x}
                y={center.y - 6}
                textAnchor="middle"
                fill="var(--color-foreground)"
                stroke="var(--color-surface)"
                strokeWidth={3}
                paintOrder="stroke"
                fontSize={11}
                fontWeight={600}
              >
                {valueText ? `${label} · ${valueText}` : label}
              </text>
            )}
          </g>
        );
      })}

      {visibleMarks.map((mark) => {
        const color = planLayerColorForItem(mark.itemId);
        const cx = mark.x * width;
        const cy = mark.y * height;
        const retained = mark.state === "retained";
        return (
          <g key={`mark-${mark.answerId}-${mark.id}`} data-layer-kind="count" data-item-id={mark.itemId}>
            <circle
              cx={cx}
              cy={cy}
              r={retained ? 5.5 : 5}
              fill={retained ? color : "var(--color-surface)"}
              fillOpacity={retained ? 0.72 : 0.85}
              stroke={retained ? "var(--color-surface)" : color}
              strokeWidth={retained ? 1.5 : 1.75}
              strokeDasharray={retained ? undefined : "2 2"}
            />
          </g>
        );
      })}
    </svg>
  );
}
