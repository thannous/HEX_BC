"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { measuredShape, retainedGeometryLabel } from "@/lib/takeoff/measurement-shapes";
import { exportBookEntry } from "@/lib/takeoff/measurement-book";
import type { MetreDxfPage } from "@/lib/takeoff/metre-dxf";
import { tileOrder, ceilingOrder, earthworks } from "@/lib/takeoff/trade-quantities";

const labels: Record<string, string> = {
  netArea: "Surface nette (m²)",
  cutPieces: "Pièces posées",
  tiles: "Carreaux entamés",
  packs: "Boîtes à commander",
  reused: "Pièces taillées dans des chutes",
  offcutsM2: "Chutes rectangulaires restantes (m²)",
  orderedTiles: "Carreaux commandés",
  panels: "Dalles à commander",
  mainM: "Porteurs (m)",
  runners: "Barres porteuses",
  hangers: "Suspentes",
  crossM: "Entretoises (m)",
  crossPieces: "Entretoises",
  perimeterM: "Cornière périphérique (m)",
  edgeStock: "Barres de rive",
  cut: "Déblai (m³)",
  fill: "Remblai (m³)",
  balance: "Excédent de déblai (m³)",
};
export function OrderQuantities({ page }: { page: MetreDxfPage }) {
  const surfaces = page.items.filter((i) => retainedGeometryLabel(i) && i.geometry.kind === "surface"),
    [id, setId] = useState(surfaces[0]?.takeoff_item_id ?? "");
  const [suite, setSuite] = useState("sol"),
    [w, setW] = useState("600"),
    [h, setH] = useState("600"),
    [pack, setPack] = useState("4");
  const [main, setMain] = useState("1.2"),
    [hangers, setHangers] = useState("1.2"),
    [stock, setStock] = useState("3.6"),
    [profiles, setProfiles] = useState(""),
    [rotate, setRotate] = useState(false);
  const [order, setOrder] = useState<{
    page: MetreDxfPage; suite: string; trace: string | null;
    parameters: { w: string; h: string; pack: string; main: string; hangers: string; stock: string; rotate: boolean; profiles: string };
    result: Record<string, number>;
  } | null>(null),
    [error, setError] = useState("");
  function calculate() {
    try {
      let quantities: Record<string, number>;
      if (suite === "terre") {
        const sections = profiles
          .trim()
          .split(/\r?\n/)
          .map((row) => {
            const cells = row.split(/[;\t]/).map((s) => s.trim().replace(",", "."));
            if (cells.length !== 3 || cells.some((v) => !v))
              throw new Error("Saisissez les trois valeurs de chaque profil.");
            return { station: +cells[0], cut: +cells[1], fill: +cells[2] };
          });
        quantities = earthworks(sections);
      } else {
        const item = surfaces.find((i) => i.takeoff_item_id === id),
          shape = item && measuredShape(item);
        if (!shape) throw new Error("Choisissez un contour de surface retenu avec une échelle utilisable.");
        const dimensions = { width: +w / 1000, height: +h / 1000 };
        quantities = suite === "sol"
            ? tileOrder(shape, dimensions, +pack, rotate)
            : ceilingOrder(shape, dimensions, +main, +hangers, +stock);
        // The layout uses the measured polygon. Report the same accepted net area as the estimate.
        if (item?.surface_deductions && "netArea" in quantities) quantities.netArea = item.surface_deductions.net_m2;
      }
      setOrder({ page, suite, trace: suite === "terre" ? null : id,
        parameters: { w, h, pack, main, hangers, stock, rotate, profiles }, result: quantities });
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Calcul impossible.");
      setOrder(null);
    }
  }
  return (
    <section className="space-y-2" aria-label="Quantités à commander">
      <div
        className="space-y-2"
        onChange={() => {
          setOrder(null);
          setError("");
        }}
      >
        <label>
          Ouvrage
          <NativeSelect value={suite} onChange={(e) => setSuite(e.target.value)}>
            <option value="sol">Revêtement de sol</option>
            <option value="plafond">Faux plafond</option>
            <option value="terre">Terrassement par profils</option>
          </NativeSelect>
        </label>
        {suite === "terre" ? (
          <label>
            Profils successifs · abscisse (m), surface de déblai (m²), surface de remblai (m²)
            <Textarea
              placeholder={"0;2;1\n10;4;0"}
              value={profiles}
              onChange={(e) => setProfiles(e.target.value)}
            />
          </label>
        ) : (
          <>
            <label>
              Surface nette
              <NativeSelect value={id} onChange={(e) => setId(e.target.value)}>
                {surfaces.map((i) => (
                  <option key={i.takeoff_item_id} value={i.takeoff_item_id}>
                    {retainedGeometryLabel(i)}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  [w, setW, "Largeur (mm)"],
                  [h, setH, "Longueur (mm)"],
                  ...(suite === "sol"
                    ? ([[pack, setPack, "Carreaux par boîte"]] as const)
                    : ([
                        [main, setMain, "Entraxe porteurs (m)"],
                        [hangers, setHangers, "Entraxe suspentes (m)"],
                        [stock, setStock, "Longueur des barres (m)"],
                      ] as const)),
                ] as const
              ).map(([value, set, label]) => (
                <label key={label}>
                  {label}
                  <Input
                    size="sm"
                    type="number"
                    step="any"
                    value={value}
                    onChange={(e) => set(e.target.value)}
                  />
                </label>
              ))}
            </div>
            {suite === "sol" && (
              <label>
                Orientation des chutes
                <NativeSelect
                  value={rotate ? "libre" : "fixe"}
                  onChange={(e) => setRotate(e.target.value === "libre")}
                >
                  <option value="fixe">Sens de pose conservé</option>
                  <option value="libre">Rotation à 90° autorisée</option>
                </NativeSelect>
              </label>
            )}
          </>
        )}
      </div>
      <Button size="sm" onClick={calculate}>
        Calculer les quantités
      </Button>
      {error && <p role="alert">{error}</p>}
      {order && order.page === page && (
        <>
          <dl>
            {Object.entries(order.result).map(([key, v]) => (
              <div key={key} className="flex gap-2">
                <dt>{labels[key]}</dt>
                <dd>{v.toLocaleString("fr-FR", { maximumFractionDigits: 3 })}</dd>
              </div>
            ))}
          </dl>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              exportBookEntry(order.page, "commande-" + order.suite, {
                trace: order.trace, parameters: order.parameters, result: order.result,
              })
            }
          >
            Exporter le quantitatif de commande
          </Button>
        </>
      )}
    </section>
  );
}
