"use client";

import { PlanViewport } from "@/components/plan-traces/PlanNavigation";

import { useEffect, useRef, useState } from "react";
import { UiText, useUiLanguage } from "@/components/i18n/ui-copy";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { affaireIntakeFileUrl } from "@/lib/affaires/intake";
import { DESIGN_TOKENS } from "@/lib/design-tokens";
import { downloadBlob } from "@/lib/browser-download";
import { checkHatchedWalls, WALL_TYPES, type WallType } from "@/lib/cad/wall-checks";
import { formatDecimal } from "@/lib/format/fr";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { openPlanPdf, inspectPlanPage } from "@/lib/takeoff/plan-pdf-client";
import { matchHatch, sampleHatch, wallStrip } from "@/lib/takeoff/pdf-wall-legend";
import type { XY } from "@/lib/takeoff/measurement-shapes";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import type { SourcePdf } from "./PlanSheetAssembly";

type Sheet = {
  image: ImageData;
  pointsWidth: number;
  hash: string;
  documentId: string;
  page: number;
  name: string;
};
type Mark = { ring: XY[]; sample: number[] | null; legend: boolean; kind: WallType };
export function PdfWallReview({ projectId, documents }: { projectId: string; documents: SourcePdf[] }) {
  const { text } = useUiLanguage();
  const [id, setId] = useState(documents[0].documentId),
    [page, setPage] = useState("1"),
    [scale, setScale] = useState("");
  const [sheet, setSheet] = useState<Sheet | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [marks, setMarks] = useState<Mark[]>([]),
    [points, setPoints] = useState<XY[]>([]),
    [mode, setMode] = useState("legend"),
    [kind, setKind] = useState<WallType>("mur");
  const [x, setX] = useState(""),
    [y, setY] = useState(""),
    canvas = useRef<HTMLCanvasElement>(null);
  const legend = marks.filter((m) => m.legend);
  const classified = marks.map((m) =>
    m.kind === "à revoir" && !m.legend ? matchHatch(m.sample, legend) : m.kind,
  );
  const factor =
    sheet && +scale > 0 && +scale <= 100_000
      ? pointsToMetres(sheet.pointsWidth, +scale) / sheet.image.width
      : 0;
  const rows = factor
    ? checkHatchedWalls(
        marks.map((m, i) => ({
          id: i,
          key: String(i),
          label: classified[i],
          swatch: m.legend,
          guess: classified[i],
          rings: [m.ring.map(([a, b]): XY => [a * factor, b * factor])],
        })),
        {},
      )
    : [];
  function reset() {
    setSheet(null);
    setMarks([]);
    setPoints([]);
    setError("");
    setScale("");
  }
  async function load() {
    reset();
    setBusy(true);
    try {
      const task = await openPlanPdf(affaireIntakeFileUrl(projectId, id, "preview"));
      try {
        const doc = await task.promise,
          p = await doc.getPage(+page),
          info = await inspectPlanPage(p, task);
        if (info.multiple) throw Error("Isolez la vue à mesurer sur cette feuille à plusieurs échelles.");
        const view = p.getViewport({ scale: Math.min(4, 2000 / Math.max(info.width, info.height)) }),
          surface = document.createElement("canvas");
        surface.width = Math.ceil(view.width);
        surface.height = Math.ceil(view.height);
        await p.render({ canvas: surface, viewport: view }).promise;
        const image = surface.getContext("2d")!.getImageData(0, 0, surface.width, surface.height),
          bytes = new Uint8Array(await doc.getData());
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (v) =>
          v.toString(16).padStart(2, "0"),
        ).join("");
        setSheet({
          image,
          pointsWidth: info.width,
          hash,
          documentId: id,
          page: +page,
          name: documents.find((d) => d.documentId === id)!.fileName,
        });
        setScale(info.denominator?.toString() ?? "");
      } finally {
        await task.destroy();
      }
    } catch (e) {
      setError(userErrorMessage(e, "Lecture impossible."));
    } finally {
      setBusy(false);
    }
  }
  function mark(point: XY) {
    if (
      !sheet ||
      !point.every(Number.isFinite) ||
      point[0] < 0 ||
      point[1] < 0 ||
      point[0] >= sheet.image.width ||
      point[1] >= sheet.image.height
    )
      return;
    setError("");
    const next = [...points, point];
    if (next.length < 3) {
      setPoints(next);
      return;
    }
    try {
      const ring = wallStrip(next[0], next[1], next[2]);
      setMarks([
        ...marks,
        {
          ring,
          sample: sampleHatch(sheet.image, ring),
          legend: mode === "legend",
          kind: mode === "legend" ? kind : "à revoir",
        },
      ]);
      setPoints([]);
    } catch (e) {
      setError(userErrorMessage(e, "Repères invalides."));
    }
  }
  useEffect(() => {
    const c = canvas.current,
      ctx = c?.getContext("2d");
    if (!sheet || !ctx || !c) return;
    c.width = sheet.image.width;
    c.height = sheet.image.height;
    ctx.putImageData(sheet.image, 0, 0);
    ctx.lineWidth = 2;
    marks.forEach((m, i) => {
      ctx.strokeStyle = m.legend ? DESIGN_TOKENS.brandOrange : DESIGN_TOKENS.brandBlue;
      ctx.beginPath();
      m.ring.forEach(([a, b], k) => (k ? ctx.lineTo(a, b) : ctx.moveTo(a, b)));
      ctx.closePath();
      ctx.stroke();
      ctx.fillText(String(i + 1), ...m.ring[0]);
    });
    for (const [a, b] of points) {
      ctx.beginPath();
      ctx.arc(a, b, 4, 0, 2 * Math.PI);
      ctx.stroke();
    }
  }, [sheet, marks, points]);
  return (
    <section className="space-y-2" aria-label="Murs et hachures du PDF">
      <label>
        Document
        <NativeSelect
          disabled={busy}
          value={id}
          onChange={(e) => {
            reset();
            setId(e.target.value);
          }}
        >
          {documents.map((d) => (
            <option key={d.documentId} value={d.documentId}>
              {d.fileName}
            </option>
          ))}
        </NativeSelect>
      </label>
      <label>
        Page
        <Input
          disabled={busy}
          type="number"
          min={1}
          value={page}
          onChange={(e) => {
            reset();
            setPage(e.target.value);
          }}
        />
      </label>
      <Button size="sm" disabled={busy || !(+page >= 1)} onClick={() => void load()}>
        Charger le plan de cloisons
      </Button>
      {sheet && (
        <>
          <label>
            Échelle confirmée - 1 /
            <Input
              type="number"
              min={0.01}
              max={100000}
              value={scale}
              onChange={(e) => setScale(e.target.value)}
            />
          </label>
          <label>
            Repérage
            <NativeSelect
              value={mode}
              onChange={(e) => {
                setMode(e.target.value);
                setPoints([]);
              }}
            >
              <option value="legend">Échantillon de légende</option>
              <option value="object">Ouvrage du plan</option>
            </NativeSelect>
          </label>
          {mode === "legend" && (
            <label>
              Type dans la légende
              <NativeSelect value={kind} onChange={(e) => setKind(e.target.value as WallType)}>
                {WALL_TYPES.slice(0, -1).map((t) => (
                  <option key={t} value={t}>
                    {text(t)}
                  </option>
                ))}
              </NativeSelect>
            </label>
          )}
          <p>
            Indiquez les deux extrémités de l&apos;axe puis un bord de la bande hachurée. Repère{" "}
            {points.length + 1} sur 3.
          </p>
          <PlanViewport label="Vue des murs">
            <canvas
              ref={canvas}
              aria-label="Repérer une bande hachurée"
              className="block h-auto w-full"
              onClick={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                mark([
                  ((e.clientX - box.left) * sheet.image.width) / box.width,
                  ((e.clientY - box.top) * sheet.image.height) / box.height,
                ]);
              }}
            />
          </PlanViewport>
          <div className="flex flex-wrap gap-2">
            <label>
              X (px)
              <Input type="number" value={x} onChange={(e) => setX(e.target.value)} />
            </label>
            <label>
              Y (px)
              <Input type="number" value={y} onChange={(e) => setY(e.target.value)} />
            </label>
            <Button size="sm" disabled={!x || !y} onClick={() => mark([+x, +y])}>
              Placer le repère
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => (points.length ? setPoints(points.slice(0, -1)) : setMarks(marks.slice(0, -1)))}
            >
              Annuler le dernier repère
            </Button>
          </div>
          {marks.map((m, i) => (
            <label key={i}>
              {m.legend ? "Légende" : "Ouvrage"} {i + 1}
              <NativeSelect
                value={classified[i]}
                onChange={(e) =>
                  setMarks(marks.map((v, k) => (k === i ? { ...v, kind: e.target.value as WallType } : v)))
                }
              >
                {WALL_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {text(t)}
                  </option>
                ))}
              </NativeSelect>
            </label>
          ))}
          <ul>
            {rows.map((r) => (
              <li key={r.id}>
                {text(r.kind)} - {r.measurement
                  ? <UiText value="{net} m nets" values={{ net: formatDecimal(r.measurement.net, 2) }} />
                  : "Axe à vérifier"}
              </li>
            ))}
          </ul>
          {!!rows.length && (
            <Button
              size="sm"
              onClick={() =>
                downloadBlob(
                  new Blob(
                    [
                      JSON.stringify({
                        format: "mergeone-metre",
                        version: 1,
                        kind: "cloisons",
                        source: {
                          name: sheet.name,
                          documentId: id,
                          page: sheet.page,
                          sha256: sheet.hash,
                          denominator: +scale,
                        },
                        data: { marks, classified, rows },
                      }),
                    ],
                    { type: "application/json" },
                  ),
                  "cloisons-p" + page + ".mergeone.json",
                )
              }
            >
              Exporter le contrôle des murs
            </Button>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
