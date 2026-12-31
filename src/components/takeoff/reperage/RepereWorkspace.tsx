"use client";
import { useEffect, useState } from "react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { inspectReperageSheet } from "@/app/dashboard/affaires/_actions/takeoff-reperage";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { twoMarks, type Size, type Point } from "@/lib/takeoff/reperage/frame";
import {
  calageOf,
  candidates,
  crosses,
  identity,
  pageKey,
  proposalResult,
  sheetReadings,
  type Reading,
  type SheetReadings,
  referenceOf,
  stamp,
  type Calage,
  type Level,
  type Plan,
  type Proposal,
  type Reperage,
} from "@/lib/takeoff/reperage/model";
import type { Json } from "@/types/database";
import { RepereViewer } from "./RepereViewer";

import type { DetectionOverlay } from "./DetectedPassages";

type Props = {
  detected: DetectionOverlay[];
  detectionPanel: React.ReactNode;
  project: string;
  data: Reperage;
  level: Level;
  plan: Plan;
  selected: string;
  busy: boolean;
  select: (id: string) => void;
  run: (action: () => Promise<void>) => void;
  write: (kind: "marks" | "calages", ops: Json[]) => Promise<void>;
  reload: () => Promise<void>;
  notice: (text: string) => void;
};
const unknownScale = (size: Size): Reading => ({ ...size, denominator: null, scale_source: null, seal: null });
const label = (l: Level, p: Plan) => [l.level, p.zone, p.document_name, "p. " + p.page].filter(Boolean).join(" - ");
const stateLabel = (c?: Calage) =>
  !c
    ? "Non calé"
    : c.role === "reference"
      ? "Référence"
      : c.status === "presumed"
        ? "Calage présumé - à valider"
        : "Calé";
export { stateLabel };
export function RepereWorkspace({
  detected,
  detectionPanel,
  project,
  data,
  level,
  plan,
  selected,
  select,
  busy,
  run,
  write,
  reload,
  notice,
}: Props) {
  const [sheetReady, setSheetReady] = useState<Size | null>(null);
  const [chosenSupport, setSupport] = useState(""),
    [manual, setManual] = useState(false);
  const [points, setPoints] = useState<Point[]>([]),
    [supportPoints, setSupportPoints] = useState<Point[]>([]);
  const [confirmation, setConfirmation] = useState<"propose" | "remove" | null>(null);
  const [readings, setReadings] = useState<[Reading, Reading] | null>(null);
  const [overlay, setOverlay] = useState(true),
    [under, setUnder] = useState(""),
    [opacity, setOpacity] = useState(35);
  const pref = "reperage/" + project + "/" + level.id;
  useEffect(() => {
    try {
      const value = JSON.parse(localStorage.getItem(pref) ?? "{}");
      if (typeof value.under === "string") setUnder(value.under);
      if (Number.isFinite(value.opacity)) setOpacity(Math.min(100, Math.max(0, value.opacity)));
    } catch {}
  }, [pref]);
  function preference(value: string, n: number) {
    setUnder(value);
    setOpacity(n);
    try {
      localStorage.setItem(pref, JSON.stringify({ under: value, opacity: n }));
    } catch {}
  }
  const current = calageOf(data, level, plan),
    ref = referenceOf(data, level.building);
  const levels = data.levels.filter((l) => l.building === level.building);
  const sheets = levels.flatMap((l) =>
    l.plans.flatMap((p) => {
      const c = calageOf(data, l, p);
      return c ? [{ l, p, c, key: l.id + "/" + pageKey(p), label: label(l, p) }] : [];
    }),
  );
  const supports = sheets.filter((s) => s.c.status === "validated" && pageKey(s.p) !== pageKey(plan));
  const support =
    supports.find((s) => s.key === chosenSupport) ?? supports.find((s) => s.l.rank === level.rank - 1) ?? supports[0];
  const others = sheets.filter((s) => s.l.id !== level.id),
    below = others.filter((s) => s.l.rank === level.rank - 1);
  const ghost = others.find((s) => s.key === under) ?? (!under && below.length === 1 ? below[0] : undefined);
  const marks = data.marks.filter((m) => m.level_id === level.id);
  const suggestions = current ? candidates(data, level, current) : [],
    batch = suggestions.filter((s) => !s.ambiguous);
  const vertical = data.verticals.find((v) => v.id === selected),
    placed = marks.find((m) => m.vertical_id === selected);
  const allowed = data.can_write && !busy,
    positionable = allowed && current?.status === "validated";
  const op = { page: identity(plan), expect: current ? stamp(current) : null };
  async function getReading(p: Plan, size: Size) {
    const result = await inspectReperageSheet(project, level.building, identity(p));
    if (!result.ok && result.error.code === "VECTOR_UNAVAILABLE") return unknownScale(size);
    const reading = unwrapTakeoffActionResult(result);
    return checkDimensions(reading, size);
  }
  function checkDimensions(reading: Reading, size: Size) {
    if (Math.abs(reading.width - size.width) > 0.001 || Math.abs(reading.height - size.height) > 0.001)
      throw Error("Les dimensions lues ne correspondent plus à la feuille affichée.");
    return reading;
  }
  async function beginManual(previous?: SheetReadings) {
    if (!support || !sheetReady) return;
    setPoints([]);
    setSupportPoints([]);
    setReadings(null);
    setManual(true);
    const supportSize = { width: support.c.page_width_pt, height: support.c.page_height_pt };
    setReadings(
      previous
        ? [
            checkDimensions(previous.page ?? unknownScale(sheetReady), sheetReady),
            checkDimensions(previous.reference ?? unknownScale(supportSize), supportSize),
          ]
        : await Promise.all([getReading(plan, sheetReady), getReading(support.p, supportSize)]),
    );
  }
  async function propose() {
    if (!support) return;
    const response = await fetch("/api/affaires/" + project + "/takeoff/reperage/propose-calage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        building: level.building,
        ...op,
        reference: identity(support.p),
        support: stamp(support.c),
        stack_revision: data.stack_revision,
      }),
    });
    const result = await response.json();
    if (!response.ok) {
      if (["TIMEOUT", "VECTOR_UNAVAILABLE"].includes(result.error?.code)) {
        notice(result.error.message);
        const details = sheetReadings.safeParse(result.error?.details?.readings);
        await beginManual(details.success ? details.data : { page: null, reference: null });
        return;
      }
      if (result.error?.code === "REPERAGE_CONFLICT") {
        await reload();
        setManual(false);
      }
      throw Error(result.error?.message ?? "La proposition est indisponible.");
    }
    const answer = proposalResult.parse(result.data);
    if (answer.status === "presumed") {
      await reload();
      notice("Calage présumé - à valider.");
    } else {
      notice(answer.reason);
      await beginManual(answer.readings);
    }
  }
  const preview =
    readings && support
      ? twoMarks(
          points,
          readings[0],
          supportPoints,
          readings[1],
          support.c,
          readings[0].denominator,
          readings[1].denominator,
        )
      : null;
  const markOp = (id: string) => ({
    vertical_id: id,
    level_id: level.id,
    page: identity(plan),
    calage: current ? stamp(current) : null,
  });
  const confirm = (items: Proposal[], batch = false) =>
    run(() =>
      write(
        "marks",
        items.map((s) => ({
          ...markOp(s.vertical.id),
          op: "confirm",
          batch,
          source: stamp(s.source),
          expect: null,
        })),
      ),
    );
  return (
    <div className="min-w-0 space-y-4">
      <h2 className="text-lg font-semibold">
        {level.level} - {stateLabel(current)}
      </h2>
      {ref && !ref.linked && (
        <p>
          Référence historique - page {ref.page}.{" "}
          {supports.length
            ? "Choisissez une feuille d'appui validée."
            : "Si aucun appui ne subsiste, recommencez le calage du bâtiment."}
        </p>
      )}
      {current?.review && <p>Calage à revoir - la feuille d&apos;appui a changé.</p>}
      {current?.method === "registration" && (
        <p>
          Calé par translation - {current.evidence.lines} traits du bâti concordants - {current.evidence.texts} textes
          communs - écart {((current.evidence.residual_m ?? 0) * 100).toLocaleString("fr-FR")} cm
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {!ref && (
          <Button
            disabled={!allowed || !sheetReady}
            onClick={() =>
              run(async () => {
                if (!sheetReady) return;
                const reading = await getReading(plan, sheetReady);
                await write("calages", [{ ...op, op: "choose_reference", ...reading }]);
              })
            }
          >
            Choisir comme référence
          </Button>
        )}
        {ref && current?.role !== "reference" && supports.length > 0 && (
          <>
            <label>
              Feuille d&apos;appui{" "}
              <NativeSelect value={support.key} disabled={busy || manual} onChange={(e) => setSupport(e.target.value)}>
                {supports.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <Button
              disabled={!allowed || !sheetReady || manual}
              onClick={() => (current?.status === "validated" ? setConfirmation("propose") : run(propose))}
            >
              Proposer le calage
            </Button>
            <Button variant="outline" disabled={!allowed || !sheetReady || manual} onClick={() => run(beginManual)}>
              {current ? "Corriger" : "Caler avec deux points"}
            </Button>
          </>
        )}
        {current?.status === "presumed" && (
          <Button
            disabled={!allowed || !sheetReady || current.review}
            onClick={() => run(() => write("calages", [{ ...op, op: "validate", support: current.evidence.support! }]))}
          >
            Valider le calage présumé
          </Button>
        )}
        {current?.role === "aligned" && (
          <Button variant="outline" disabled={!allowed} onClick={() => setConfirmation("remove")}>
            Retirer ce calage
          </Button>
        )}
      </div>
      <AlertDialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
      >
        {confirmation && current && (
          <AlertDialogContent>
            <AlertDialogTitle>
              {confirmation === "remove" ? "Retirer le calage de cette feuille ?" : "Remplacer le calage validé ?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmation === "remove"
                ? "Le calage de cette feuille sera supprimé."
                : "Si une translation est trouvée, elle remplacera le calage validé par un calage présumé."}{" "}
              La pose de repères demandera une nouvelle validation.
            </AlertDialogDescription>
            <p>
              Repères à revoir - {data.marks.filter((m) => m.placed_on?.calage?.id === current.id).length}
              {" - "}Feuilles calées sur cet appui à revoir -{" "}
              {data.calages.filter((c) => c.evidence.support?.id === current.id).length}
            </p>
            <AlertDialogFooter>
              <AlertDialogCancel>Annuler</AlertDialogCancel>
              <AlertDialogAction
                disabled={busy}
                onClick={() => {
                  setConfirmation(null);
                  run(confirmation === "remove" ? () => write("calages", [{ ...op, op: "remove" }]) : propose);
                }}
              >
                {confirmation === "remove" ? "Confirmer le retrait" : "Remplacer le calage"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
      {manual && support ? (
        <section className="space-y-2 rounded-card border p-4" aria-label="Calage par deux points">
          <p>Pointez A puis B sur chaque feuille. Placez C à distance de la droite AB pour contrôler le calage.</p>
          <div className="grid gap-4 lg:grid-cols-2">
            {([false, true] as const).map((other) => {
              const pts = other ? supportPoints : points,
                set = other ? setSupportPoints : setPoints;
              return (
                <div key={String(other)}>
                  <p>
                    {other ? "Appui" : "Feuille à caler"} -{" "}
                    {pts.length < 3 ? "Pointez " + ["A", "B", "C"][pts.length] : "Trois points posés"}
                  </p>
                  <RepereViewer
                    project={project}
                    building={level.building}
                    plan={other ? support.p : plan}
                    data={data}
                    marks={[]}
                    proposals={[]}
                    opacity={0}
                    disabled={busy || pts.length === 3}
                    manual={pts}
                    onPick={({ point }) => set([...pts, point])}
                  />
                </div>
              );
            })}
          </div>
          {preview && (
            <p>
              Écart de contrôle -{" "}
              {preview.centimetres !== null
                ? preview.centimetres.toLocaleString("fr-FR") + " cm"
                : preview.residual.toLocaleString("fr-FR") + " pt - échelle inconnue"}
              . Échelle impliquée {preview.implied ? "1/" + preview.implied.toLocaleString("fr-FR") : "inconnue"} -
              échelle de la page {readings?.[0].denominator ? "1/" + readings[0].denominator : "inconnue"}.
              {preview.scaleWarning && " Attention, l'écart d'échelle dépasse 2 %."}
            </p>
          )}
          {!preview && points.length === 3 && supportPoints.length === 3 && (
            <p>
              Vérifiez les points A, B et C sur les deux feuilles. Une vue miroir ou des points alignés empêchent le
              calage.
            </p>
          )}
          <Button
            disabled={!allowed || !preview || !readings}
            onClick={() =>
              run(async () => {
                await write("calages", [
                  {
                    ...op,
                    op: "validate_two_marks",
                    support: stamp(support.c),
                    ...readings![0],
                    points: { page: points, support: supportPoints },
                  },
                ]);
                setManual(false);
              })
            }
          >
            Valider le calage
          </Button>{" "}
          <Button
            variant="outline"
            onClick={() => {
              setPoints([]);
              setSupportPoints([]);
            }}
          >
            Reprendre les points
          </Button>{" "}
          <Button variant="outline" onClick={() => setManual(false)}>
            Fermer le pointage
          </Button>
        </section>
      ) : (
        <>
          {current && others.length > 0 && (
            <div className="flex flex-wrap items-center gap-4">
              <label>
                <input type="checkbox" checked={overlay} onChange={(e) => setOverlay(e.target.checked)} /> Niveau du
                dessous en transparence
              </label>
              {overlay && (
                <>
                  <label>
                    Feuille en transparence{" "}
                    <NativeSelect value={ghost?.key ?? ""} onChange={(e) => preference(e.target.value, opacity)}>
                      <option value="">Choisir le niveau et la zone</option>
                      {others.map((s) => (
                        <option key={s.key} value={s.key}>
                          {s.label}
                        </option>
                      ))}
                    </NativeSelect>
                  </label>
                  <label>
                    Opacité{" "}
                    <input
                      type="range"
                      min="0"
                      max="100"
                      value={opacity}
                      onChange={(e) => preference(under, Number(e.target.value))}
                    />{" "}
                    {opacity} %
                  </label>
                </>
              )}
            </div>
          )}
          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(15rem,32%)]">
            <RepereViewer
              project={project}
              building={level.building}
              plan={plan}
              calage={current}
              data={data}
              marks={marks}
              proposals={suggestions}
              detected={detected}
              ghost={overlay && ghost ? { plan: ghost.p, calage: ghost.c, label: ghost.label } : undefined}
              opacity={opacity}
              onReady={setSheetReady}
              onSelect={select}
              disabled={!positionable}
              onPick={({ point, vertical: dragged }) => {
                const id = dragged ?? selected;
                if (!id || data.verticals.find((v) => v.id === id)?.buildings.some((b) => b !== level.building)) return;
                const existing = marks.find((m) => m.vertical_id === id);
                select(id);
                run(() =>
                  write("marks", [
                    {
                      ...markOp(id),
                      op: "place",
                      point,
                      expect: existing ? stamp(existing) : null,
                    },
                  ]),
                );
              }}
            />
            <section aria-label="Repères des verticales" className="space-y-2">
              {detectionPanel}
              <h3 className="font-semibold">Repères des verticales</h3>
              <table className="register-table" data-register="atelier">
                <caption className="sr-only">Verticales à poser sur {level.level}</caption>
                {[...new Set(data.verticals.map((v) => v.shaft))].map((shaft) => (
                  <tbody key={shaft ?? "none"}>
                    <tr>
                      <th scope="rowgroup" className="text-left">
                        {shaft ? "GT " + shaft : "Hors gaine"}
                      </th>
                    </tr>
                    {data.verticals
                      .filter((v) => v.shaft === shaft)
                      .map((v) => {
                        const mark = marks.find((m) => m.vertical_id === v.id);
                        return (
                          <tr key={v.id}>
                            <td>
                              <Button
                                size="sm"
                                variant={v.id === selected ? "outline" : "ghost"}
                                aria-pressed={v.id === selected}
                                disabled={busy || v.buildings.some((b) => b !== level.building)}
                                onClick={() => select(v.id)}
                              >
                                {v.name}
                              </Button>
                              {!crosses(v, level) && (
                                <small className="block text-muted-foreground">hors de ses niveaux</small>
                              )}
                              {mark && (
                                <small className="block">
                                  {mark.replace ? "À replacer" : mark.review ? "À revoir" : "Confirmé"}
                                </small>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                ))}
              </table>
              {vertical && (
                <p>
                  {placed
                    ? vertical.name +
                      (placed.replace ? " - à replacer" : placed.review ? " - à revoir" : " - repère confirmé")
                    : vertical.name + " - cliquez sur la feuille calée pour placer le repère."}
                </p>
              )}
              {placed && (
                <Button
                  variant="outline"
                  disabled={!allowed}
                  onClick={() =>
                    run(() =>
                      write("marks", [
                        {
                          op: "remove",
                          vertical_id: placed.vertical_id,
                          level_id: level.id,
                          expect: stamp(placed),
                        },
                      ]),
                    )
                  }
                >
                  Retirer le repère de ce niveau
                </Button>
              )}
              {suggestions.map((s) => (
                <div key={s.source.id} className="flex items-center gap-2">
                  {s.vertical.name} - {data.levels.find((l) => l.id === s.source.level_id)?.level}
                  {s.ambiguous ? " - positions divergentes" : ""}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!positionable || !sheetReady}
                    onClick={() => confirm([s])}
                  >
                    Confirmer ici
                  </Button>
                </div>
              ))}
              {batch.length > 0 && (
                <Button disabled={!positionable || !sheetReady} onClick={() => confirm(batch, true)}>
                  {batch.length === 1
                    ? "Confirmer le repère proposé"
                    : `Confirmer les ${batch.length} repères proposés`}
                </Button>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
