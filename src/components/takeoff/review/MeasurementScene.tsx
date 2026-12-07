"use client";

import { useMemo, useState } from "react";
import { useUiLanguage } from "@/components/i18n/ui-copy";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { DESIGN_TOKENS } from "@/lib/design-tokens";
import { exportBookEntry } from "@/lib/takeoff/measurement-book";
import type { MetreDxfPage } from "@/lib/takeoff/metre-dxf";
import { measuredShape, retainedGeometryLabel } from "@/lib/takeoff/measurement-shapes";
import {
  extrudeMeasurements,
  projectScene,
  type MeasuredSolid,
  type SolidKind,
} from "@/lib/takeoff/measurement-scene";
const colors = {
  mur: DESIGN_TOKENS.brandBlue,
  plafond: DESIGN_TOKENS.success,
  retombée: DESIGN_TOKENS.warning,
  gaine: DESIGN_TOKENS.danger,
};

export function MeasurementScene({ page }: { page: MetreDxfPage }) {
  const { text } = useUiLanguage();
  const eligible = page.items.filter((i) => retainedGeometryLabel(i));
  const [id, setId] = useState(eligible[0]?.takeoff_item_id ?? ""),
    [kind, setKind] = useState<SolidKind>("mur"),
    [height, setHeight] = useState(""),
    [width, setWidth] = useState(""),
    [base, setBase] = useState("0");
  const [solids, setSolids] = useState<MeasuredSolid[]>([]),
    [yaw, setYaw] = useState(35),
    [pitch, setPitch] = useState(30),
    [error, setError] = useState("");
  const scene = useMemo(() => projectScene(extrudeMeasurements(solids), yaw, pitch), [solids, yaw, pitch]);
  function add() {
    const item = eligible.find((i) => i.takeoff_item_id === id),
      shape = item && measuredShape(item);
    if (
      !shape ||
      !item ||
      !height.trim() ||
      !(+height > 0) ||
      !base.trim() ||
      !Number.isFinite(+base) ||
      (shape.lines.length > 0 && !(+width > 0))
    ) {
      setError("Choisissez une géométrie retenue et renseignez ses dimensions en mètres.");
      return;
    }
    const solid = {
      id,
      label: retainedGeometryLabel(item)!,
      kind,
      shape,
      base: +base,
      height: +height,
      width: shape.lines.length ? +width : 1,
    };
    setSolids([...solids.filter((s) => s.id !== id), solid]);
    setError("");
  }
  return (
    <section className="space-y-2" aria-label="Vue 3D des tracés">
      <label>
        Tracé retenu
        <NativeSelect value={id} onChange={(e) => setId(e.target.value)}>
          {eligible.map((i) => (
            <option key={i.takeoff_item_id} value={i.takeoff_item_id}>
              {retainedGeometryLabel(i)}
            </option>
          ))}
        </NativeSelect>
      </label>
      <label>
        Ouvrage
        <NativeSelect value={kind} onChange={(e) => setKind(e.target.value as SolidKind)}>
          {Object.keys(colors).map((k) => (
            <option key={k} value={k}>
              {text(k)}
            </option>
          ))}
        </NativeSelect>
      </label>
      <div className="flex flex-wrap gap-2">
        <label>
          {kind === "retombée" ? "Altitude de départ de la retombée (m)" : "Altitude basse (m)"}
          <Input type="number" step="any" value={base} onChange={(e) => setBase(e.target.value)} />
        </label>
        <label>
          Hauteur ou épaisseur (m)
          <Input type="number" step="any" value={height} onChange={(e) => setHeight(e.target.value)} />
        </label>
        <label>
          Largeur des tracés linéaires (m)
          <Input type="number" step="any" value={width} onChange={(e) => setWidth(e.target.value)} />
        </label>
      </div>
      <Button size="sm" onClick={add}>
        Afficher cet ouvrage en 3D
      </Button>
      {error && <p role="alert">{error}</p>}
      {solids.length > 0 && (
        <>
          <svg
            role="img"
            aria-label={text("Projection 3D des ouvrages mesurés")}
            viewBox={scene.viewBox}
            className="max-h-96 w-full"
          >
            {scene.faces.map((f, i) => (
              <path
                key={i}
                d={f.paths}
                fill={colors[f.kind]}
                fillRule="evenodd"
                fillOpacity={f.top ? 0.8 : 0.6}
                stroke="currentColor"
                strokeWidth={0.75}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          <label>
            Rotation (°)
            <Input type="range" min={-180} max={180} value={yaw} onChange={(e) => setYaw(+e.target.value)} />
          </label>
          <label>
            Inclinaison (°)
            <Input type="range" min={5} max={85} value={pitch} onChange={(e) => setPitch(+e.target.value)} />
          </label>
          <ul>
            {solids.map((s) => (
              <li key={s.id}>
                {s.label} · {text(s.kind)} · {s.height} m{" "}
                <Button variant="ghost" size="sm" onClick={() => setSolids(solids.filter((v) => v !== s))}>
                  Retirer
                </Button>
              </li>
            ))}
          </ul>
          <Button variant="outline" size="sm" onClick={() => exportBookEntry(page, "scene-3d", { solids })}>
            Exporter la scène mesurée
          </Button>
        </>
      )}
    </section>
  );
}
