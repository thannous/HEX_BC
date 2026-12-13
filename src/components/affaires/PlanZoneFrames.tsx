import { useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { boxContains, type Box, type Point } from "@/lib/takeoff/vectors/geometry";
import { scaleSummary, zoneCheck, type SheetZone } from "@/lib/takeoff/sheet-zones";

type Corner = "nw" | "ne" | "sw" | "se";
const corners: Corner[] = ["nw", "ne", "sw", "se"];
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export function adjustBounds(box: Box, width: number, height: number, dx: number, dy: number, corner?: Corner) {
  const { x0, y0, x1, y1 } = box;
  if (corner) return {
    x0: corner.endsWith("w") ? clamp(x0 + dx, 0, x1 - 2) : x0,
    x1: corner.endsWith("e") ? clamp(x1 + dx, x0 + 2, width) : x1,
    y0: corner.startsWith("n") ? clamp(y0 + dy, 0, y1 - 2) : y0,
    y1: corner.startsWith("s") ? clamp(y1 + dy, y0 + 2, height) : y1,
  };
  dx = clamp(dx, -x0, width - x1);
  dy = clamp(dy, -y0, height - y1);
  return { x0: x0 + dx, y0: y0 + dy, x1: x1 + dx, y1: y1 + dy };
}

export function PlanZoneFrames({ zones, width, height, active, editable, select, update, pointing, onPoint }: {
  zones: SheetZone[]; width: number; height: number; active: number; editable: boolean;
  select: (i: number) => void; update: (i: number, b: Box) => void;
  pointing: Point[] | null; onPoint: (p: Point | null) => void;
}) {
  const drag = useRef<{ index: number; id: number; start: Point; screen: Point; box: Box; corner?: Corner } | null>(null);
  // Updating the stored bounds clears the checked scale. Preview a drag locally until
  // release so a second finger can take the pointer for a pinch without losing the check.
  const [preview, setPreview] = useState<{ index: number; bounds: Box } | null>(null);
  const zone = zones[active];
  const reference = zone?.reference;
  const check = zone && zoneCheck(zone);
  function discard(e: PointerEvent) {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    setPreview(null);
  }
  const position = (e: MouseEvent) => {
    const rect = e.currentTarget.closest(".plan-zone-layer")!.getBoundingClientRect();
    return { x: width * (e.clientX - rect.left) / rect.width, y: height * (e.clientY - rect.top) / rect.height };
  };
  function start(e: PointerEvent, index: number, corner?: Corner) {
    if (e.button !== 0 || !e.isPrimary || e.currentTarget.closest("[data-hand]")) return;
    if (pointing || !editable || active !== index) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { index, id: e.pointerId, start: position(e), screen: { x: e.clientX, y: e.clientY }, box: zones[index].bounds, corner };
  }
  return <div className="plan-zone-layer" data-pointing={Boolean(pointing)}
    onPointerMove={e => {
      const current = drag.current;
      if (!current || current.id !== e.pointerId) return;
      if (Math.hypot(e.clientX - current.screen.x, e.clientY - current.screen.y) < 4) {
        setPreview(null);
        return;
      }
      const p = position(e);
      const bounds = adjustBounds(current.box, width, height, p.x - current.start.x, p.y - current.start.y, current.corner);
      setPreview({ index: current.index, bounds });
    }}
    onPointerUp={e => {
      const current = drag.current;
      if (!current || current.id !== e.pointerId) return;
      discard(e);
      if (!preview || preview.index !== active || !editable || pointing) return;
      const { x0, x1, y0, y1 } = current.box;
      const next = preview.bounds;
      if (x0 !== next.x0 || x1 !== next.x1 || y0 !== next.y0 || y1 !== next.y1) update(current.index, next);
    }}
    onPointerCancel={discard}
    onLostPointerCapture={discard}
    onClick={e => {
      if (!pointing || e.button !== 0 || e.currentTarget.closest("[data-hand]")) return;
      const p = position(e);
      onPoint(boxContains(zones[active].bounds, p, -0.01) ? p : null);
    }}>
    {zones.map((zone, i) => {
      const { x0, x1, y0, y1 } = preview?.index === i ? preview.bounds : zone.bounds;
      const checked = zoneCheck(zone)?.consistent;
      return <div className="plan-zone-box" key={i} data-active={i === active} data-checked={checked && zone.include}
        style={{ left: x0 / width * 100 + "%", top: y0 / height * 100 + "%",
          width: (x1 - x0) / width * 100 + "%", height: (y1 - y0) / height * 100 + "%" }}>
        {/* eslint-disable-next-line mergeone/no-raw-primitive -- A frame captures exact sheet coordinates and must never scale or shift on press. */}
        <button type="button" className="plan-zone-target" data-plan-handle={editable && i === active && !pointing ? "" : undefined} aria-label={`Zone ${i + 1} · ${scaleSummary([zone])}`}
          title="Flèches pour déplacer, Maj ou Alt et flèches pour redimensionner"
          aria-pressed={i === active} disabled={Boolean(pointing)}
          onPointerDown={e => start(e, i)} onClick={() => select(i)}
          onKeyDown={e => {
            if (!editable || active !== i || !e.key.startsWith("Arrow")) return;
            e.preventDefault();
            const dx = (Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft")) * width / 500;
            const dy = (Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp")) * height / 500;
            update(i, adjustBounds(zone.bounds, width, height, dx, dy, e.shiftKey ? "se" : e.altKey ? "nw" : undefined));
          }}>
          <span>{i + 1} · {zone.ratio ? scaleSummary([zone]) : "?"}</span>
        </button>
        {editable && !pointing && i === active && corners.map(corner => <span key={corner} data-corner={corner}
          className="plan-zone-handle" data-plan-handle="" onPointerDown={e => start(e, i, corner)} />)}
      </div>;
    })}
    {active >= 0 && <svg className="pointer-events-none absolute inset-0 z-10 size-full" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
      {(pointing ?? [zones[active]?.reference?.from, zones[active]?.reference?.to]).map((p, index) =>
        p && <circle key={index} cx={p.x} cy={p.y} r={width / 210} fill="var(--primary)" stroke="var(--paper)" vectorEffect="non-scaling-stroke" />)}
      {!pointing && zones[active]?.reference && <line x1={zones[active].reference.from.x} y1={zones[active].reference.from.y}
        x2={zones[active].reference.to.x} y2={zones[active].reference.to.y} stroke="var(--primary)" strokeWidth="2" vectorEffect="non-scaling-stroke" />}
    </svg>}
    {!pointing && !preview && reference && reference.metres > 0 && check && zone.ratio > 0 &&
      <span className="plan-zone-measure" data-checked={check.consistent}
        style={{ left: clamp((reference.from.x + reference.to.x) / 2 / width * 100, 30, 70) + "%",
          top: clamp((reference.from.y + reference.to.y) / 2 / height * 100, 12, 97) + "%" }}>
        {reference.metres.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 3 })} m
        {" · Écart "}{Math.round(Math.abs(check.measured - reference.metres) * 1000).toLocaleString("fr-FR")} mm
        {" · "}{check.consistent ? (zone.include ? "Zone incluse" : "Échelle contrôlée") : "Échelle à vérifier"}
      </span>}
  </div>;
}
