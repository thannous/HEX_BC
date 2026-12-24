"use client";

import { FileSpreadsheet } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { downloadBlob } from "@/lib/browser-download";
import { QUANTITY_FORMAT } from "@/lib/format/fr";
import { MODEL_CSV_MAX_BYTES, ModelCsvError, readModelCsv, type ModelCsv, type ModelRow } from "@/lib/takeoff/model-check/model-csv";
import { REGISTERED_AXES_HEADINGS, readRegisteredAxes, registeredAxisLengths, type RegisteredModelAxis, type RegisteredModelSheet } from "@/lib/takeoff/model-check/registered-axes";
import type { SafeTakeoffActionResult } from "@/lib/takeoff/action-result";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import { handMeasureOf } from "@/lib/takeoff/plan-traces/hand-measures";
import {
  buildModelCheck,
  DEFAULT_MODEL_CHECK_THRESHOLD,
  defaultExcludedNetworks,
  MODEL_CHECK_STATUS_LABELS,
  modelCheckCsv,
  modelCheckTsv,
  reviseModelThreshold,
  type ModelCheckStatus,
} from "@/lib/takeoff/model-check/model-comparison";
import { loadRetainedQuantities, type RetainedRead } from "@/lib/takeoff/model-check/retained-by-level";
import { decodeTextFile } from "@/lib/text/delimited";

import { isFlaggedModelRow } from "./model-check-format";
import { ModelCheckLinks } from "./ModelCheckLinks";
import { ModelCheckTable } from "./ModelCheckTable";

type ComparisonAreas = { confirmed: boolean; areas: TakeoffPlanArea[]; sheets: RegisteredModelSheet[] };
type Retained = { state: "idle" } | { state: "loading" } | { state: "ready"; read: RetainedRead; scope: ComparisonAreas } | { state: "failed"; message: string };
type Links = Record<string, string | null>;

const SUMMARY: ModelCheckStatus[] = ["gap", "model_partial", "absent_takeoff", "absent_model", "unmatched", "unit_mismatch", "ok"];

const linkedCount = (count: number) => `${count} poste${count > 1 ? "s" : ""} rapproché${count > 1 ? "s" : ""}`;

/** Set one link, or (undefined) go back to the automatic one. */
function relink(links: Links, key: string, choice: string | null | undefined): Links {
  const next = { ...links };
  if (choice === undefined) delete next[key];
  else next[key] = choice;
  return next;
}

/**
 * « Comparer à la maquette »: the estimator loads the CSV export of the BIM model once the takeoff is measured, and compares,
 * level by level and per network and diameter, what was retained in MergeOne with what the model counts. The file is read
 * in this browser only: never sent, never stored, never given to a WebMCP tool or the assistant (the dialog is hidden from
 * the UI agent's snapshot), and a reload of the page forgets it, its settings and its corrections.
 */
export function ModelCheckButton({ projectId, loadComparisonAreas }: { projectId: string;
  loadComparisonAreas?: (projectId: string) => Promise<SafeTakeoffActionResult<ComparisonAreas>> }) {
  const [open, setOpen] = useState(false);
  const [model, setModel] = useState<{ fileName: string; csv: ModelCsv; axes: RegisteredModelAxis[] | null } | null>(null);
  const [sameScope, setSameScope] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [retained, setRetained] = useState<Retained>({ state: "idle" });
  const [threshold, setThreshold] = useState(String(DEFAULT_MODEL_CHECK_THRESHOLD));
  const [byLevel, setByLevel] = useState(true);
  const [includeOutOfScope, setIncludeOutOfScope] = useState(false);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [levelLinks, setLevelLinks] = useState<Links>({});
  const [posteLinks, setPosteLinks] = useState<Links>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const reading = useRef<AbortController | null>(null);
  const fileRead = useRef(0);

  useEffect(() => () => reading.current?.abort(), []);

  const readTakeoff = () => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    setRetained({ state: "loading" });
    setSameScope(false);
    Promise.all([loadRetainedQuantities(projectId, controller.signal),
      loadComparisonAreas ? loadComparisonAreas(projectId).then(unwrapTakeoffActionResult) : { confirmed: true, areas: [], sheets: [] },
    ]).then(
      ([read, scope]) => { if (!controller.signal.aborted) setRetained({ state: "ready", read, scope }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setRetained({ state: "failed", message: error instanceof Error ? error.message : "Impossible de lire les postes du métré." });
      },
    );
  };

  const chooseFile = async (file: File | undefined) => {
    if (!file) return;
    const request = ++fileRead.current;
    setFileError(null);
    if (file.size > MODEL_CSV_MAX_BYTES) {
      setFileError("Le fichier dépasse 5 Mo : exportez la maquette par niveau ou par réseau.");
      return;
    }
    try {
      const { text } = decodeTextFile(await file.arrayBuffer());
      if (request !== fileRead.current) return;
      const axes = readRegisteredAxes(text);
      const csv = axes ? { rows: registeredAxisLengths(axes, []), layout: "tranche" as const, issues: [], skipped: 0 } : readModelCsv(text);
      setModel({ fileName: file.name, csv, axes });
      setExcluded(defaultExcludedNetworks(csv.rows));
      // A correspondence chosen names a line or a level of the file replaced: the new file is matched afresh.
      setLevelLinks({});
      setPosteLinks({});
      setCopied(null);
      readTakeoff();
    } catch (error) {
      if (request !== fileRead.current) return;
      setFileError(error instanceof ModelCsvError ? error.message : "Le fichier n’a pas pu être lu comme un CSV.");
    }
  };

  const thresholdValue = Number(threshold.replace(",", "."));
  const thresholdValid = threshold.trim() !== "" && Number.isFinite(thresholdValue) && thresholdValue >= 0 && thresholdValue <= 1000;
  const scope = retained.state === "ready" ? retained.scope : null;
  const registered = useMemo(() => {
    if (!model?.axes || !scope?.confirmed) return null;
    try { return { rows: registeredAxisLengths(model.axes, scope.areas, scope.sheets) }; }
    catch (error) { return { message: error instanceof ModelCsvError ? error.message : "Le recalage est illisible." }; }
  }, [model, scope]);
  const scoped = Boolean(model?.axes || scope?.areas.length || scope?.confirmed === false);
  const hasRetainedLengths = retained.state === "ready" && retained.read.quantities.some((quantity) => handMeasureOf(quantity.unit) === "length");
  const comparableRows = scoped ? (sameScope && hasRetainedLengths ? registered?.rows : null) : model?.csv.rows;
  const comparison = useMemo(() => comparableRows && retained.state === "ready" ? buildModelCheck(comparableRows,
    scoped ? retained.read.quantities.filter((quantity) => handMeasureOf(quantity.unit) === "length") : retained.read.quantities, {
    threshold: DEFAULT_MODEL_CHECK_THRESHOLD, excludedNetworks: excluded, includeOutOfScope, byLevel,
    levelLinks, posteLinks, modelZeroIsMeasurement: scoped,
  }) : null, [comparableRows, retained, scoped, excluded, includeOutOfScope, byLevel, levelLinks, posteLinks]);
  const appliedThreshold = thresholdValid ? thresholdValue : DEFAULT_MODEL_CHECK_THRESHOLD;
  const check = useMemo(() => comparison && appliedThreshold !== DEFAULT_MODEL_CHECK_THRESHOLD
    ? reviseModelThreshold(comparison, appliedThreshold) : comparison, [comparison, appliedThreshold]);
  const rows = useMemo(() => {
    if (!check) return [];
    return onlyFlagged ? check.rows.filter((row) => isFlaggedModelRow(row.status)) : check.rows;
  }, [check, onlyFlagged]);
  const counts = useMemo(() => {
    const totals = new Map<ModelCheckStatus, number>();
    for (const row of check?.rows ?? []) totals.set(row.status, (totals.get(row.status) ?? 0) + 1);
    return totals;
  }, [check]);
  const changeLevel = useCallback((key: string, choice: string | null | undefined) => {
    setLevelLinks((current) => relink(current, key, choice));
  }, []);
  const changePoste = useCallback((key: string, choice: string | null | undefined) => {
    setPosteLinks((current) => relink(current, key, choice));
  }, []);

  const exportCsv = () => {
    downloadBlob(new Blob([modelCheckCsv(rows, notes)], { type: "text/csv;charset=utf-8" }),
      `comparaison-maquette-${new Date().toISOString().slice(0, 10)}.csv`);
  };
  const copyTable = async () => {
    try {
      await navigator.clipboard.writeText(modelCheckTsv(rows, notes));
      setCopied(`${rows.length} ligne${rows.length > 1 ? "s" : ""} copiée${rows.length > 1 ? "s" : ""} : collez-les dans le tableur.`);
    } catch {
      setCopied("Le navigateur a refusé la copie : utilisez l’export CSV.");
    }
  };

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <FileSpreadsheet aria-hidden="true" /> Comparer à la maquette
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        {/* Out of the UI agent's reach: the model's quantities never go to a WebMCP tool or to the assistant. */}
        <DialogContent size="full" data-agent-hidden="" data-agent-secret="">
          <DialogHeader>
            <DialogTitle>Comparer à la maquette</DialogTitle>
            <DialogDescription>
              Comparez le métré retenu dans MergeOne avec l’export CSV de la maquette, par niveau, réseau et diamètre. Le fichier
              est lu dans ce navigateur seulement : il n’est ni envoyé ni enregistré, et un rechargement de la page l’oublie. Ses
              quantités servent à comparer, jamais à retenir ni à envoyer au devis.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap items-center gap-2">
            {/* Read here, in the browser: no form holds it, nothing uploads it. */}
            <input ref={fileInput} type="file" accept=".csv,text/csv" hidden aria-hidden="true" tabIndex={-1}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                void chooseFile(file);
              }} />
            <Button variant={model ? "outline" : "primary"} size="sm" onClick={() => fileInput.current?.click()}>
              {model ? "Charger un autre fichier" : "Choisir l’export CSV de la maquette"}
            </Button>
            {model && (
              <p className="text-sm text-muted-foreground">
                <span className="font-medium text-foreground">{model.fileName}</span> · {model.csv.rows.length} ligne
                {model.csv.rows.length > 1 ? "s" : ""} lue{model.csv.rows.length > 1 ? "s" : ""}
                {model.csv.skipped > 0 && ` · ${model.csv.skipped} ignorée${model.csv.skipped > 1 ? "s" : ""}`}
              </p>
            )}
            {model && (
              <Button variant="ghost" size="sm" disabled={retained.state === "loading"} onClick={readTakeoff}>
                Relire le métré
              </Button>
            )}
          </div>
          {fileError && <p role="alert" className="text-sm text-danger">{fileError}</p>}
          <Disclosure label="Format des axes recalés">
            <p className="text-sm">Un segment droit par ligne, avec un identifiant unique, l’empreinte SHA-256 du PDF et le numéro de sa page d’origine. Les coordonnées se lisent depuis le coin supérieur gauche du PDF, de 0 à 1. Renseignez la longueur réelle en mètres de chaque segment sur le niveau indiqué.</p>
            <code className="block overflow-auto text-xs">{REGISTERED_AXES_HEADINGS}</code>
          </Disclosure>
          {model && model.csv.issues.length > 0 && (
            <Disclosure label="Lignes du fichier non lues" count={model.csv.skipped}>
              <ul className="space-y-1 text-sm text-muted-foreground">
                {model.csv.issues.map((issue) => <li key={issue.line}>Ligne {issue.line} : {issue.message}</li>)}
              </ul>
            </Disclosure>
          )}
          {retained.state === "loading" && <p role="status" className="text-sm text-muted-foreground">Lecture des postes du métré…</p>}
          {retained.state === "failed" && <p role="alert" className="text-sm text-danger">{retained.message}</p>}
          {retained.state === "ready" && !retained.read.listed && (
            <p className="text-sm text-muted-foreground">L’affaire n’a pas encore de liste de postes : seule la maquette est affichée.</p>
          )}
          {retained.state === "ready" && retained.read.unretained > 0 && (
            <p className="text-sm text-muted-foreground">
              {retained.read.unretained} poste{retained.read.unretained > 1 ? "s" : ""} mesuré{retained.read.unretained > 1 ? "s" : ""} sans
              quantité retenue (à accepter dans la revue) : non comparé{retained.read.unretained > 1 ? "s" : ""}.
            </p>
          )}

          {model && scope && scoped && <div className="space-y-2">
            {!scope.confirmed ? <p className="text-sm">Confirmez le cadrage du métré pour utiliser ses contours dans la comparaison.</p>
              : registered?.message ? <p role="alert" className="text-sm">{registered.message}</p>
                : !model.axes ? <p className="text-sm">Longueurs brutes de l’export. Importez des axes recalés sur le PDF pour appliquer les contours et comparer les écarts.</p>
                  : !hasRetainedLengths ? <p className="text-sm">Retenez des longueurs dans la revue du métré pour afficher la comparaison.</p>
                    : <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={sameScope} onChange={(event) => setSameScope(event.target.checked)} />
                      J’ai vérifié le recalage et le périmètre commun aux longueurs retenues et aux axes importés.
                    </label>}
            {hasRetainedLengths && scope.confirmed && <ModelScopeLengths rows={model.csv.rows} net={sameScope ? registered?.rows : undefined} />}
          </div>}

          {check && (
            <>
              <div className="flex flex-wrap items-end gap-4">
                <label className="flex flex-col gap-1 text-sm">
                  <span className="font-medium">Seuil d’écart (%)</span>
                  <Input size="sm" inputMode="decimal" className="w-24" value={threshold} aria-invalid={!thresholdValid || undefined}
                    onValueChange={setThreshold} />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  <span className="font-medium">Regroupement</span>
                  <NativeSelect size="sm" value={byLevel ? "level" : "all"} onChange={(event) => setByLevel(event.target.value === "level")}>
                    <option value="level">Par niveau</option>
                    <option value="all">Tous niveaux confondus</option>
                  </NativeSelect>
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={onlyFlagged} onChange={(event) => setOnlyFlagged(event.target.checked)} />
                  Seulement les lignes à vérifier
                </label>
                {(check.outOfScopeRows > 0 || includeOutOfScope) && (
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={includeOutOfScope} onChange={(event) => setIncludeOutOfScope(event.target.checked)} />
                    Inclure les lignes hors périmètre de la maquette{check.outOfScopeRows > 0 && ` (${check.outOfScopeRows})`}
                  </label>
                )}
              </div>
              {!thresholdValid && <p className="text-sm text-danger">Seuil illisible : {DEFAULT_MODEL_CHECK_THRESHOLD} % appliqué.</p>}

              {check.networks.length > 0 && (
                <fieldset className="space-y-1">
                  <legend className="text-sm font-medium">Réseaux exclus de la comparaison</legend>
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {check.networks.map((network) => (
                      <label key={network.key} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={excluded.has(network.key)} onChange={(event) => setExcluded((current) => {
                          const next = new Set(current);
                          if (event.target.checked) next.add(network.key);
                          else next.delete(network.key);
                          return next;
                        })} />
                        {network.label}
                        <span className="text-xs text-muted-foreground">
                          ({network.modelRows} maquette · {network.postes} poste{network.postes > 1 ? "s" : ""})
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="model-check-table-title" className="text-sm font-semibold">
                  {SUMMARY.filter((status) => counts.get(status)).map((status) =>
                    `${counts.get(status)} ${MODEL_CHECK_STATUS_LABELS[status].toLowerCase()}`).join(" · ") || "Aucune ligne à comparer"}
                </h3>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" disabled={!rows.length} onClick={exportCsv}>Exporter en CSV</Button>
                  <Button variant="outline" size="sm" disabled={!rows.length} onClick={() => void copyTable()}>Copier pour tableur</Button>
                </div>
              </div>
              {copied && <p role="status" className="text-sm text-muted-foreground">{copied}</p>}
              {rows.length > 0 && (
                <ModelCheckTable rows={rows} notes={notes} onNoteChange={(key, note) => setNotes((current) => ({ ...current, [key]: note }))} />
              )}

              <Disclosure label="Correspondances" count={linkedCount(check.postes.filter(({ chosen }) => chosen).length)}>
                <ModelCheckLinks keys={check.keys} levels={check.levels} locations={check.locations} postes={check.postes}
                  levelLinks={levelLinks} posteLinks={posteLinks}
                  onLevelLink={changeLevel} onPosteLink={changePoste} />
              </Disclosure>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

const ModelScopeLengths = memo(function ModelScopeLengths({ rows, net }: { rows: readonly ModelRow[]; net?: readonly ModelRow[] }) {
  const totals = new Map<string, { level: string; label: string; diameter: number | null; gross: number; net: number }>();
  for (const [index, row] of rows.entries()) {
    if (row.length === null || row.inScope === false) continue;
    const key = JSON.stringify([row.level, row.label, row.diameter]);
    const group = totals.get(key) ?? { level: row.level, label: row.label, diameter: row.diameter, gross: 0, net: 0 };
    group.gross += row.length;
    group.net += net?.[index]?.length ?? 0;
    totals.set(key, group);
  }
  if (!totals.size) return null;
  return <Disclosure label={net ? "Longueurs maquette avant et après découpe" : "Longueurs brutes de la maquette"}>
    <div className="overflow-auto">
      <table className="w-full text-left text-sm">
        <thead><tr><th scope="col">Niveau</th><th scope="col">Réseau</th><th scope="col">Diamètre (mm)</th><th scope="col">Brut (m)</th>
          {net && <><th scope="col">Écarté (m)</th><th scope="col">Net (m)</th></>}</tr></thead>
        <tbody>{Array.from(totals, ([key, row]) => <tr key={key} className="border-t border-border">
          <td>{row.level}</td><td>{row.label}</td><td>{row.diameter ?? "—"}</td><td>{QUANTITY_FORMAT.format(row.gross)}</td>
          {net && <><td>{QUANTITY_FORMAT.format(Math.max(0, row.gross - row.net))}</td><td>{QUANTITY_FORMAT.format(row.net)}</td></>}
        </tr>)}</tbody>
      </table>
    </div>
  </Disclosure>;
});
