"use client";

import { useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES, AFFAIRE_INTAKE_MAX_FILE_SIZE_LABEL } from "@/lib/affaires/intake";
import { matchDaluxFiles, readDaluxFileList, type DaluxFileListRow } from "@/lib/affaires/dalux-file-list";
import { applyPlanFolderChoices, groupPlanRepresentations, inspectPlanExport, planExportFolder, reconcilePlanSelection, type PlanExportFile } from "@/lib/affaires/plan-export-inventory";
import { PLAN_EXPORT_SOURCES, type PlanExportOrigin, type PlanExportSource } from "@/lib/affaires/plan-export-origin";
import { userErrorMessage } from "@/lib/http/user-error-message";

type Props = {
  disabled: boolean;
  onImport: (files: File[], origins: ReadonlyMap<File, PlanExportOrigin>) => Promise<boolean>;
};
const inputClass = "block max-w-full rounded-control border border-border bg-surface px-2 py-1 text-sm";
const message = (error: unknown) => userErrorMessage(error, "Impossible de lire la sélection.");
const rowLabel = (row: DaluxFileListRow) => [row.folder, row.name, row.sheetNumber,
  row.daluxVersion && `Version Dalux ${row.daluxVersion}`, row.declaredRevision && `Indice ${row.declaredRevision}`].filter(Boolean).join(" · ");

function DaluxRowChoice({ path, options, value, onChange }: {
  path: string; options: DaluxFileListRow[]; value?: string; onChange: (choice: string) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const pageSize = 25;
  const found = useMemo(() => options.map((row, i) => ({ index: String(i), label: rowLabel(row) }))
    .filter(row => row.label.toLowerCase().includes(query.trim().toLowerCase())), [options, query]);
  const visible = found.slice(page * pageSize, (page + 1) * pageSize);
  return <div className="ml-4 space-y-1">
    {options.length > pageSize && <>
      <label htmlFor={id + "-search"}>Rechercher un chemin ou une version</label>
      <Input id={id + "-search"} type="search" size="sm" value={query} onChange={event => { setQuery(event.target.value); setPage(0); }} />
    </>}
    <label className="block" htmlFor={id}>Ligne de la liste à associer à {path}</label>
    <NativeSelect id={id} size="sm" value={value ?? ""} onChange={event => onChange(event.target.value)}>
      <option value="" disabled>Vérifier la correspondance</option>
      <option value="skip">Importer sans ces métadonnées</option>
      {value && value !== "skip" && !visible.some(row => row.index === value) && <option value={value}>{rowLabel(options[Number(value)])}</option>}
      {visible.map(row => <option key={row.index} value={row.index}>{row.label}</option>)}
    </NativeSelect>
    {found.length > pageSize && <div className="flex items-center gap-2">
      <Button type="button" variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Précédent</Button>
      <span>{page + 1} / {Math.ceil(found.length / pageSize)}</span>
      <Button type="button" variant="outline" size="sm" disabled={(page + 1) * pageSize >= found.length} onClick={() => setPage(page + 1)}>Suivant</Button>
    </div>}
  </div>;
}

export function PlanExportImport({ disabled, onImport }: Props) {
  const id = useId();
  const [source, setSource] = useState<PlanExportSource | "">("");
  const [inventory, setInventory] = useState<Awaited<ReturnType<typeof inspectPlanExport>> | null>(null);
  const [rows, setRows] = useState<DaluxFileListRow[]>([]);
  const [registerName, setRegisterName] = useState("");
  const [registerError, setRegisterError] = useState("");
  const [rowChoices, setRowChoices] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<string[]>([]);
  const [distinctPaths, setDistinctPaths] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [importId, setImportId] = useState("");
  const isDalux = source.startsWith("dalux_");
  const matches = useMemo(() => matchDaluxFiles(rows, inventory?.drawings.map(d => d.path) ?? []), [rows, inventory]);
  const metadata = useMemo(() => {
    const records = new Map<string, DaluxFileListRow>();
    for (const [path, match] of matches) {
      const choice = rowChoices[path];
      const row = match.automatic ? match.options[0] : choice && choice !== "skip" ? match.options[Number(choice)] : null;
      if (row) records.set(path, row);
    }
    return records;
  }, [matches, rowChoices]);
  const candidates = useMemo(() => groupPlanRepresentations(inventory?.drawings ?? [], metadata), [inventory, metadata]);
  const groups = useMemo(() => applyPlanFolderChoices(candidates, distinctPaths), [candidates, distinctPaths]);
  const missingChoice = selected.some(path => {
    const match = matches.get(path);
    return match && match.options.length > 0 && !match.automatic && rowChoices[path] === undefined;
  });

  function clearRegister() {
    setRegisterName("");
    setRows([]);
    setRegisterError("");
    setRowChoices({});
    setSelected([]);
    setDistinctPaths(new Set());
  }
  async function inspect(files: File[]) {
    if (!files.length) return;
    clearRegister();
    setInventory(null);
    setBusy(true);
    setError("");
    try {
      setInventory(await inspectPlanExport(files));
      setImportId(crypto.randomUUID());
    } catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }
  async function loadRegister(name: string, read: () => Promise<File>) {
    clearRegister();
    setBusy(true);
    setRegisterName(name);
    try { setRows(await readDaluxFileList(await read())); }
    catch (cause) { setRegisterError(message(cause)); }
    finally { setBusy(false); }
  }
  function choose(file: PlanExportFile, group: PlanExportFile[]) {
    setError("");
    setSelected(previous => {
      const others = previous.filter(path => !group.some(entry => entry.path === path));
      return group.length === 1 && previous.includes(file.path) ? others : [...others, file.path];
    });
  }
  function associate(path: string, choice: string) {
    setRowChoices({ ...rowChoices, [path]: choice });
    const updated = new Map(metadata);
    const row = matches.get(path)?.options[Number(choice)];
    if (row) updated.set(path, row); else updated.delete(path);
    const updatedGroups = groupPlanRepresentations(inventory?.drawings ?? [], updated);
    setDistinctPaths(new Set());
    const remaining = reconcilePlanSelection(updatedGroups, selected);
    setSelected(remaining);
    if (remaining.length < selected.length) setError("Des fichiers sélectionnés décrivent maintenant la même feuille. Choisissez la représentation à importer.");
  }
  function chooseDistinctFolders(group: PlanExportFile[], separate: boolean) {
    const next = new Set(distinctPaths);
    for (const file of group) {
      if (separate) next.add(file.path); else next.delete(file.path);
    }
    setDistinctPaths(next);
    setSelected(current => reconcilePlanSelection(applyPlanFolderChoices(candidates, next), current));
  }
  async function submit() {
    if (!source || !inventory || !selected.length || missingChoice || registerError) return;
    const valid = reconcilePlanSelection(groups, selected);
    if (valid.length !== selected.length) {
      setSelected(valid);
      setError("Choisissez une représentation pour chaque feuille ambiguë.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const origins = new Map<File, PlanExportOrigin>();
      for (const entry of inventory.drawings.filter(entry => selected.includes(entry.path))) {
        const row = metadata.get(entry.path);
        const file = await entry.file();
        origins.set(file, { source, importId, relativePath: entry.path, ...(distinctPaths.has(entry.path) && { distinctByFolder: true }),
          ...(row?.daluxVersion && { daluxVersion: row.daluxVersion }),
          ...(row?.declaredRevision && { declaredRevision: row.declaredRevision }), ...(row?.sheetNumber && { sheetNumber: row.sheetNumber }) });
      }
      if (await onImport([...origins.keys()], origins)) {
        clearRegister();
        setInventory(null);
      }
    } catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }

  return (
    <details className="my-4 rounded-control border border-border bg-surface px-4 py-2">
      <summary className="cursor-pointer text-sm font-medium">Importer des plans CAO ou Dalux</summary>
      <fieldset disabled={disabled || busy} className="mt-4 space-y-4">
        <legend className="sr-only">Import de plans</legend>
        <div>
          <label htmlFor={id + "-source"} className="block text-sm font-medium">Origine des plans</label>
          <NativeSelect id={id + "-source"} size="sm" value={source} onChange={event => {
            setSource(event.target.value as PlanExportSource | ""); setInventory(null); setError(""); clearRegister();
          }}>
            <option value="">Choisir l’origine</option>
            {Object.entries(PLAN_EXPORT_SOURCES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </NativeSelect>
        </div>
        {source && <>
          <p className="text-sm text-muted-foreground">Sélectionnez les plans PDF, DWG ou DXF à ajouter au dossier. Chaque original peut peser jusqu’à {AFFAIRE_INTAKE_MAX_FILE_SIZE_LABEL}.</p>
          <div className="flex flex-wrap gap-4">
            {[false, true].map(folder => {
              const inputId = id + (folder ? "-folder" : "-files");
              return <div key={inputId}>
                <label htmlFor={inputId} className="block text-sm">{folder ? "Dossier décompressé" : "Fichiers ou archive ZIP"}</label>
                <input id={inputId} className={inputClass} type="file" multiple webkitdirectory={folder || undefined}
                  accept={folder ? undefined : ".pdf,.dwg,.dxf,.zip,.xlsx"} onChange={event => {
                    const files = Array.from(event.target.files ?? []); event.target.value = ""; void inspect(files);
                  }} />
              </div>;
            })}
          </div>
        </>}
        {inventory && isDalux && <div className="space-y-1">
          <label htmlFor={id + "-register"} className="block text-sm font-medium">Liste Excel des fichiers Dalux (facultative)</label>
          <input id={id + "-register"} type="file" accept=".xlsx" className={inputClass} onChange={event => {
            const file = event.target.files?.[0]; event.target.value = ""; if (file) void loadRegister(file.name, async () => file);
          }} />
          {inventory.registers.map(entry => <Button key={entry.path} type="button" variant="link" size="sm"
            onClick={() => void loadRegister(entry.path, entry.file)}>Utiliser {entry.path}</Button>)}
          {registerName && <p className="break-all text-sm">{registerName} · <Button type="button" variant="link" size="sm" onClick={clearRegister}>Continuer sans liste</Button></p>}
          {registerError && <p role="alert" className="text-sm text-danger">{registerError}</p>}
        </div>}
        {groups.length > 0 && <>
          <p className="text-sm font-medium">Plans à importer</p>
          {candidates.filter(group => new Set(group.map(file => planExportFolder(file.path))).size > 1).map((group, i) =>
            <div key={group[0].path} className="text-sm">
              <input id={id + "-distinct-" + i} type="checkbox" checked={group.every(file => distinctPaths.has(file.path))}
                onChange={event => chooseDistinctFolders(group, event.target.checked)} />
              <label htmlFor={id + "-distinct-" + i} className="ml-2">
                Les dossiers correspondent à des feuilles distinctes pour {metadata.get(group[0].path)?.sheetNumber || group[0].path}
              </label>
            </div>)}
          <div className="max-h-80 space-y-2 overflow-auto">
            {groups.map((group, groupIndex) => <fieldset key={group[0].path} className="space-y-1">
              <legend className={group.length > 1 ? "text-sm text-muted-foreground" : "sr-only"}>
                {group.length > 1 ? "Choisissez une représentation de cette feuille" : "Plan"}
              </legend>
              {group.map((entry, entryIndex) => {
                const fileId = `${id}-${groupIndex}-${entryIndex}`;
                const match = matches.get(entry.path);
                const row = metadata.get(entry.path);
                const available = entry.size > 0 && entry.size <= AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES;
                return <div key={entry.path} className="space-y-1 text-sm">
                  <input id={fileId} type={group.length > 1 ? "radio" : "checkbox"} name={id + "-group-" + groupIndex}
                    checked={selected.includes(entry.path)} disabled={!available} onChange={() => choose(entry, group)} />
                  <label htmlFor={fileId} className="ml-2 break-all">{entry.path}{!available && (entry.size ? " (plus de 50 Mo)" : " (fichier vide)")}</label>
                  {selected.includes(entry.path) && match && match.options.length > 0 && !match.automatic &&
                    <DaluxRowChoice path={entry.path} options={match.options} value={rowChoices[entry.path]} onChange={choice => associate(entry.path, choice)} />}
                  {row && <p className="ml-4 break-all text-muted-foreground">{rowLabel(row)}</p>}
                </div>;
              })}
              {group.length > 1 && group.some(entry => selected.includes(entry.path)) && <Button type="button" variant="link" size="sm"
                onClick={() => setSelected(selected.filter(path => !group.some(entry => entry.path === path)))}>Ignorer cette feuille</Button>}
            </fieldset>)}
          </div>
          <Button type="button" disabled={!selected.length || missingChoice || Boolean(registerError)}
            onClick={() => void submit()}>Importer {selected.length || "les"} plan{selected.length === 1 ? "" : "s"}</Button>
        </>}
      </fieldset>
      {busy && <p role="status" className="text-sm">Lecture de la sélection en cours…</p>}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </details>
  );
}
