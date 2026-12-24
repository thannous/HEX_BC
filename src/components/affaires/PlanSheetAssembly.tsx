"use client";

import { PlanViewport } from "@/components/plan-traces/PlanNavigation";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { affaireIntakeFileUrl } from "@/lib/affaires/intake";
import { addFileToDossier } from "@/lib/affaires/intake-upload-client";
import type { ImagePoint } from "@/lib/affaires/plan-revision-overlay";
import { downloadBlob } from "@/lib/browser-download";
import { DESIGN_TOKENS } from "@/lib/design-tokens";
import { formatDecimal, QUANTITY_FORMAT } from "@/lib/format/fr";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { openPlanPdf, inspectPlanPage } from "@/lib/takeoff/plan-pdf-client";
import { assembleSheets, assemblyLength, type SheetJoin } from "@/lib/takeoff/sheet-assembly";
import { formatSheetScaleDenominator, SHEET_SCALE_INPUT_HINT, sheetScaleDenominator } from "@/lib/takeoff/sheet-scale-input";

export type SourcePdf = { documentId: string; fileName: string };
type Source = { id: string; page: number };
type Loaded = Source & {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  denominator: number | null;
  multiple: boolean;
  name: string;
};
const emptyJoin = (): SheetJoin => ({ before: [], after: [] });
function pointOn(event: React.MouseEvent<HTMLCanvasElement>, width: number, height: number) {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) * width) / rect.width,
    y: ((event.clientY - rect.top) * height) / rect.height,
  };
}

function PointPicker({
  sheet,
  points,
  set,
}: {
  sheet: Loaded;
  points: ImagePoint[];
  set(p: ImagePoint[]): void;
}) {
  const ref = useRef<HTMLCanvasElement>(null),
    [x, setX] = useState(""),
    [y, setY] = useState("");
  useEffect(() => {
    const canvas = ref.current,
      ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    canvas.width = sheet.canvas.width;
    canvas.height = sheet.canvas.height;
    ctx.drawImage(sheet.canvas, 0, 0);
    ctx.fillStyle = DESIGN_TOKENS.brandBlue;
    for (const [i, p] of points.entries()) {
      const xx = (p.x * canvas.width) / sheet.width,
        yy = (p.y * canvas.height) / sheet.height;
      ctx.beginPath();
      ctx.arc(xx, yy, 5, 0, 2 * Math.PI);
      ctx.fill();
      ctx.font = "20px sans-serif";
      ctx.fillText(String(i + 1), xx + 6, yy);
    }
  }, [sheet, points]);
  function add(p: ImagePoint) {
    if (points.length < 3) set([...points, p]);
  }
  return (
    <section className="space-y-2">
      <p>
        {sheet.name} · page {sheet.page} · {points.length}/3 repères
      </p>
      <PlanViewport label={"Calage de " + sheet.name}>
        <canvas
          ref={ref}
          className="block h-auto w-full"
          aria-label={"Placer les repères sur " + sheet.name}
          onClick={(e) => add(pointOn(e, sheet.width, sheet.height))}
        />
      </PlanViewport>
      <div className="flex flex-wrap gap-2">
        <label>
          X (%)
          <Input size="sm" type="number" value={x} onChange={(e) => setX(e.target.value)} />
        </label>
        <label>
          Y (%)
          <Input size="sm" type="number" value={y} onChange={(e) => setY(e.target.value)} />
        </label>
        <Button
          size="sm"
          variant="outline"
          disabled={
            points.length === 3 || [x, y].some((n) => !n.trim() || !Number.isFinite(+n) || +n < 0 || +n > 100)
          }
          onClick={() => add({ x: (+x * sheet.width) / 100, y: (+y * sheet.height) / 100 })}
        >
          Placer le repère
        </Button>
        <Button size="sm" variant="ghost" disabled={!points.length} onClick={() => set(points.slice(0, -1))}>
          Annuler le dernier repère
        </Button>
      </div>
    </section>
  );
}

function AssemblyCanvas({
  sheets,
  assembly,
  projectId,
  canManage,
}: {
  sheets: Loaded[];
  assembly: ReturnType<typeof assembleSheets>;
  projectId: string;
  canManage: boolean;
}) {
  const [path, setPath] = useState<ImagePoint[]>([]),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scale = Math.min(3, 2400 / Math.max(assembly.width, assembly.height));
  const length = assemblyLength(path, assembly.denominator);
  const [x, setX] = useState(""),
    [y, setY] = useState("");
  useEffect(() => {
    const target = canvas.current,
      ctx = target?.getContext("2d");
    if (!target || !ctx) return;
    target.width = Math.max(1, Math.ceil(assembly.width * scale));
    target.height = Math.max(1, Math.ceil(assembly.height * scale));
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, target.width, target.height);
    ctx.globalCompositeOperation = "multiply";
    sheets.forEach((s, i) => {
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.transform(...assembly.matrices[i]);
      ctx.drawImage(s.canvas, 0, 0, s.width, s.height);
    });
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.lineWidth = 3 / scale;
    ctx.strokeStyle = DESIGN_TOKENS.brandBlue;
    ctx.beginPath();
    path.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
  }, [sheets, assembly, scale, path]);
  async function save(dossier: boolean) {
    if (!canvas.current || path.length < 2) return;
    setBusy(true);
    setMessage("");
    try {
      const { PDFDocument } = await import("pdf-lib"),
        doc = await PDFDocument.create();
      if (Math.max(assembly.width, assembly.height) > 14400)
        throw new Error("La feuille assemblée dépasse le format PDF pris en charge.");
      const page = doc.addPage([assembly.width, assembly.height]);
      const image = await doc.embedPng(canvas.current.toDataURL("image/png"));
      page.drawImage(image, { x: 0, y: 0, width: assembly.width, height: assembly.height });
      const ledger = {
        version: 1,
        sheets: sheets.map(({ id, page, name }) => ({ id, page, name })),
        matrices: assembly.matrices,
        denominator: assembly.denominator,
        residuals_m: assembly.residuals,
        points_pt: path,
        length_m: length,
      };
      await doc.attach(new TextEncoder().encode(JSON.stringify(ledger)), "mergeone-reseau.json", {
        mimeType: "application/json",
      });
      doc.setTitle("Réseau assemblé");
      const data = await doc.save();
      const file = new File(
        [data as Uint8Array<ArrayBuffer>],
        "Reseau-assemble-" + sheets[0].name.replace(/\.pdf$/i, "") + ".pdf",
        { type: "application/pdf" },
      );
      if (dossier) {
        const result = await addFileToDossier(projectId, file);
        if (!result.ok) throw new Error(result.message);
        setMessage("Réseau et repères ajoutés au dossier.");
      } else downloadBlob(file, file.name);
    } catch (e) {
      setMessage(userErrorMessage(e, "Enregistrement impossible."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-2" aria-label="Réseau assemblé">
      <p>
        Raccords vérifiés · écarts {assembly.residuals.map((v) => formatDecimal(v, 3) + " m").join(", ")}. Cliquez
        pour tracer le réseau.
      </p>
      <PlanViewport label="Feuilles assemblées">
        <canvas
          ref={canvas}
          className="block h-auto w-full"
          aria-label="Tracer sur les feuilles assemblées"
          onClick={(e) => setPath([...path, pointOn(e, assembly.width, assembly.height)])}
        />
      </PlanViewport>
      <p role="status">
        Longueur du réseau · {QUANTITY_FORMAT.format(length)} m
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label>
          X (%)
          <Input size="sm" type="number" value={x} onChange={(e) => setX(e.target.value)} />
        </label>
        <label>
          Y (%)
          <Input size="sm" type="number" value={y} onChange={(e) => setY(e.target.value)} />
        </label>
        <Button
          size="sm"
          variant="outline"
          disabled={[x, y].some((v) => !v.trim() || !Number.isFinite(+v) || +v < 0 || +v > 100)}
          onClick={() =>
            setPath([...path, { x: (+x * assembly.width) / 100, y: (+y * assembly.height) / 100 }])
          }
        >
          Ajouter un sommet
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!path.length || busy}
          onClick={() => setPath(path.slice(0, -1))}
        >
          Annuler le sommet
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={path.length < 2 || busy}
          onClick={() => void save(false)}
        >
          Télécharger le réseau
        </Button>
        {canManage && (
          <Button size="sm" disabled={path.length < 2 || busy} onClick={() => void save(true)}>
            Verser le réseau au dossier
          </Button>
        )}
      </div>
      {message && <p role="status">{message}</p>}
    </section>
  );
}

export function PlanSheetAssembly({
  projectId,
  documents,
  canManage,
}: {
  projectId: string;
  documents: SourcePdf[];
  canManage: boolean;
}) {
  const [sources, setSources] = useState<Source[]>(() => [
    { id: documents[0].documentId, page: 1 },
    { id: (documents[1] ?? documents[0]).documentId, page: documents.length > 1 ? 1 : 2 },
  ]);
  const [sheets, setSheets] = useState<Loaded[]>([]),
    [joins, setJoins] = useState<SheetJoin[]>([]),
    [which, setWhich] = useState(0);
  const [base, setBase] = useState(""),
    [tolerance, setTolerance] = useState("0.05"),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const [assembly, setAssembly] = useState<ReturnType<typeof assembleSheets> | null>(null);
  function change(list: Source[]) {
    setSources(list);
    setSheets([]);
    setAssembly(null);
    setMessage("");
  }
  async function load() {
    setBusy(true);
    setMessage("");
    setSheets([]);
    setAssembly(null);
    try {
      if (new Set(sources.map((s) => s.id + "/" + s.page)).size !== sources.length)
        throw new Error("Chaque feuille doit être distincte.");
      const loaded: Loaded[] = [];
      for (const source of sources) {
        const task = await openPlanPdf(affaireIntakeFileUrl(projectId, source.id, "preview"));
        try {
          const doc = await task.promise,
            page = await doc.getPage(source.page),
            info = await inspectPlanPage(page, task);
          if (info.multiple)
            throw new Error("Isolez la vue d’une feuille à plusieurs échelles avant son assemblage.");
          const canvas = document.createElement("canvas"),
            viewport = page.getViewport({ scale: Math.min(3, 1800 / Math.max(info.width, info.height)) });
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          await page.render({ canvas, viewport }).promise;
          loaded.push({
            ...source,
            canvas,
            denominator: info.denominator,
            width: info.width,
            height: info.height,
            multiple: info.multiple,
            name: documents.find((d) => d.documentId === source.id)!.fileName,
          });
        } finally {
          await task.destroy();
        }
      }
      setSheets(loaded);
      setJoins(loaded.slice(1).map(emptyJoin));
      setWhich(0);
      setBase(formatSheetScaleDenominator(loaded[0].denominator));
    } catch (e) {
      setMessage(userErrorMessage(e, "Lecture impossible."));
    } finally {
      setBusy(false);
    }
  }
  function fit() {
    try {
      // « 100 » or « 1/100 »: any other text is refused with what to type; left empty, assembleSheets asks for it.
      const denominator = sheetScaleDenominator(base);
      if (base.trim() && denominator === null) throw new Error("Échelle invalide : " + SHEET_SCALE_INPUT_HINT);
      setAssembly(assembleSheets(sheets, joins, denominator ?? Number.NaN, Number(tolerance)));
      setMessage("");
    } catch (e) {
      setMessage(userErrorMessage(e, "Raccord impossible."));
    }
  }
  return (
    <div className="space-y-4">
      {sources.map((s, i) => (
        <div className="flex items-end gap-2" key={i}>
          <label>
            Feuille {i + 1}
            <NativeSelect
              value={s.id}
              disabled={busy}
              onChange={(e) => change(sources.map((p, j) => (j === i ? { id: e.target.value, page: 1 } : p)))}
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
              size="sm"
              type="number"
              min={1}
              value={s.page}
              disabled={busy}
              onChange={(e) =>
                change(sources.map((p, j) => (j === i ? { ...p, page: e.target.valueAsNumber } : p)))
              }
            />
          </label>
          {sources.length > 2 && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => change(sources.filter((_, j) => i !== j))}
            >
              Retirer la feuille {i + 1}
            </Button>
          )}
        </div>
      ))}
      <div className="flex gap-2">
        {sources.length < 4 && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => change([...sources, { ...sources.at(-1)!, page: sources.at(-1)!.page + 1 }])}
          >
            Ajouter une feuille
          </Button>
        )}
        <Button
          size="sm"
          disabled={busy || sources.some((s) => !Number.isInteger(s.page) || s.page < 1)}
          onClick={() => void load()}
        >
          Charger les feuilles
        </Button>
      </div>
      {sheets.length > 0 && (
        <>
          <label>
            Raccord
            <NativeSelect value={which} onChange={(e) => setWhich(+e.target.value)}>
              {joins.map((_, i) => (
                <option key={i} value={i}>
                  Feuilles {i + 1} et {i + 2}
                </option>
              ))}
            </NativeSelect>
          </label>
          <p>
            Placez deux repères communs dans le même ordre, puis un troisième repère pour vérifier la
            continuité.
          </p>
          <div className="grid gap-4 md:grid-cols-2">
            {(["before", "after"] as const).map((side, i) => (
              <PointPicker
                key={side}
                sheet={sheets[which + i]}
                points={joins[which][side]}
                set={(points) => {
                  setAssembly(null);
                  setJoins(joins.map((j, k) => (k === which ? { ...j, [side]: points } : j)));
                }}
              />
            ))}
          </div>
          <div className="flex items-end gap-2">
            <label>
              Échelle de la première feuille · 1 /
              <Input
                inputMode="decimal"
                value={base}
                onChange={(e) => {
                  setBase(e.target.value);
                  setAssembly(null);
                }}
              />
            </label>
            <label>
              Tolérance du raccord (m)
              <Input
                type="number"
                value={tolerance}
                step="0.01"
                min={0.001}
                onChange={(e) => {
                  setTolerance(e.target.value);
                  setAssembly(null);
                }}
              />
            </label>
            <Button size="sm" onClick={fit}>
              Vérifier et assembler
            </Button>
          </div>
        </>
      )}
      {message && <p role="alert">{message}</p>}
      {assembly && (
        <AssemblyCanvas sheets={sheets} assembly={assembly} projectId={projectId} canManage={canManage} />
      )}
    </div>
  );
}
