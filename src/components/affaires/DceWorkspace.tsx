"use client";

import { useCallback, useImperativeHandle, type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import { FolderOpen, FolderUp, FileArchive, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  applyDce,
  sameSelection,
  openDce,
  previewDce,
  transfer,
  type Dossier,
  type Selection,
} from "@/lib/affaires/dce-client";
import { dropped, fromFile, zipSources, type Source } from "@/lib/affaires/dce-input";
import { sources as depositsOf, splitSelection, workingFolder, type WorkFolder } from "@/lib/affaires/dce-workspace";
import { DceSelection } from "./DceSelection";
import { useAffairePieceSources } from "./useAffairePieceSources";

export type DceNavigation = {
  version?: {id: string; number: number};
  view: "overview" | "dossier";
  navigate: (view: "overview" | "dossier") => void;
};
export type DceInput = { open: () => void; drop: (data: DataTransfer) => void };
type Props = DceNavigation & {
  inputRef?: Ref<DceInput>;
  integrated?: boolean;
  emptyStep?: ReactNode;
  deferPreview?: boolean;
  projectId: string;
  onReload: () => Promise<unknown>;
};
type Progress = { label: string; value: number; total: number };

export function DceWorkspace({ version, projectId, onReload, view, navigate, inputRef, integrated, emptyStep, deferPreview }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [ids, setIds] = useState<string[]>([]);
  const sources = useAffairePieceSources(projectId);
  const [current, setCurrent] = useState<WorkFolder | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [progress, setProgress] = useState<Progress | null>(null);
  const folder = useRef<HTMLInputElement>(null),
    zip = useRef<HTMLInputElement>(null);
  const running = useRef(false);
  const preview = useRef<AbortController | null>(null);
  const report = (label: string, value: number, total: number) => setProgress({ label, value, total });

  async function run(task: () => Promise<void>) {
    if (running.current || saving) return;
    preview.current?.abort();
    running.current = true;
    setError("");
    setNotice("");
    report("Préparation du dossier", 0, 0);
    try {
      await task();
    } catch (e) {
      setError(
        e instanceof Error && !(e instanceof TypeError) ? e.message : "Connexion interrompue. Réessayez.",
      );
    } finally {
      running.current = false;
      setProgress(null);
    }
  }

  const loadFolder = useCallback(async function loadFolder(keys: string[], signal?: AbortSignal, resume?: Set<string>) {
    const ready: Dossier[] = [];
    const unavailable: string[] = [];
    // Read cached pages sequentially. Only a deliberate resume can extract originals.
    for (const id of keys) {
      signal?.throwIfAborted();
      try {
        const part = resume?.has(id) ? await openDce(projectId, id, report) : await openDce(projectId, id, undefined, signal);
        if (part && part.id === id) ready.push(part);
        else unavailable.push(id);
      } catch (e) {
        if (resume?.has(id) || signal?.aborted) throw e;
        unavailable.push(id);
      }
    }
    signal?.throwIfAborted();
    setIds(keys);
    setMissing(unavailable);
    setCurrent(workingFolder(ready));
  }, [projectId]);
  async function open(id: string) {
    const listing = await previewDce<{ids: string[]}>(projectId, {preview:"list"});
    await loadFolder([...new Set([...listing.ids, id])].sort(), undefined, new Set([id]));
    setExpanded(false);
  }
  async function reloadTriage() {
    if (!current || running.current) return;
    const refreshed: Dossier[] = [];
    for (const part of depositsOf(current)) {
      const { choice, draft, marks } = await previewDce<Pick<Dossier, "choice" | "draft" | "marks">>(
        projectId, { preview: "open", id: part.id },
      );
      refreshed.push({...part, choice, draft, marks});
    }
    setCurrent(prev => prev === current ? workingFolder(refreshed) : prev);
  }
  function receive(sources: Promise<Source[]>) {
    if (view === "overview") navigate("dossier");
    setExpanded(true);
    void run(async () => {
      const id = await transfer(projectId, await sources, report);
      setIds((prev) => [id, ...prev.filter((key) => key !== id)]);
      await open(id);
    });
  }
  useEffect(() => {
    if (deferPreview) return;
    const controller = new AbortController();
    preview.current = controller;
    const { signal } = controller;
    void previewDce<{ ids: string[] }>(projectId, { preview: "list" }, signal)
      .then(async (data) => {
        if (signal.aborted) return;
        setIds(data.ids);
        if (data.ids.length) await loadFolder(data.ids, signal);
      })
      .catch(() => {
        // An incomplete transfer is still available through the explicit resume action.
        if (!signal.aborted)
          setError("Dépôt indisponible. Ouvrez le panneau pour réessayer ou reprendre le transfert.");
      });
    return () => preview.current?.abort();
  }, [projectId, deferPreview, loadFolder]);

  function togglePanel() {
    setExpanded(!expanded);
    if (expanded || running.current || saving) return;
    preview.current?.abort();
    const request = new AbortController();
    preview.current = request;
    setError("");
    void previewDce<{ ids: string[] }>(projectId, { preview: "list" }, request.signal).then(
      (data) => {
        if (!request.signal.aborted) {
          setIds(data.ids);
          setMissing(data.ids.filter(id => !current || !depositsOf(current).some(d => d.id === id)));
        }
      },
      () => {
        if (!request.signal.aborted)
          setError("Impossible de lister les dépôts. Fermez puis rouvrez le panneau.");
      },
    );
  }

  function submit(selection: Selection, lotsByDeposit?: string[][]) {
    if (!current || missing.length) return;
    void run(async () => {
      try {
        let n = 0;
        for (const [i, {deposit, local}] of splitSelection(current, selection).entries()) {
          local.lots = lotsByDeposit?.[i] ?? local.lots;
          if (deposit.choice?.finished && sameSelection(local, deposit.choice)) continue;
          if (local.decisions.includes("keep"))
            n += await applyDce(projectId, deposit, {lots: local.lots, decisions: local.decisions}, report);
        }
        setNotice(
          n +
            " contenu(s) traité(s), y compris les pièces déjà présentes. Poursuivez avec « Classer les pièces » puis « Préparer le brief ».",
        );
        await loadFolder(ids);
        setExpanded(false);
      } catch (e) {
        await loadFolder(ids);
        throw e;
      } finally {
        await onReload();
      }
    });
  }

  function acceptDrop(data: DataTransfer) {
    if (running.current || saving) return;
    const sources = dropped(data);
    const files = Array.from(data.files);
    if (sources) receive(sources);
    else if (files.length === 1 && /\.zip$/i.test(files[0].name)) receive(zipSources(files[0]));
    else if (files.length) receive(Promise.resolve(files.map((file) => fromFile(file))));
  }
  useImperativeHandle(inputRef, () => ({
    open() {
      if (!expanded) togglePanel();
      requestAnimationFrame(() => document.getElementById("dce-workspace")?.scrollIntoView?.({ block: "nearest" }));
    },
    drop: acceptDrop,
  }));
  // Keep the streamed first step through hydration. Only the inventory read waits for the URL.
  if (deferPreview) return emptyStep;
  // Originals can already be in triage while the working dossier is still empty.
  const supplement = integrated && view === "dossier" && Boolean(current || ids.length);
  const initial = !supplement && !progress ? emptyStep : null;
  if (integrated && !current && !supplement && !expanded && !error && !progress && !notice) {
    return initial;
  }
  const panel = (
    <section
      id="dce-workspace"
      aria-label="Dossier complet"
      className="mb-4 min-w-0 text-sm"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        acceptDrop(e.dataTransfer);
      }}
    >
      {!!missing.length && <p className="mb-2 text-warning" role="status">
        Dossier partiel · {missing.length} {missing.length === 1 ? "import" : "imports"} à reprendre dans « Gérer les dépôts ». Les références du devis restent inchangées.
      </p>}
      {current?.legacy && view === "dossier" && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" disabled={!!progress || saving}
            onClick={() => void run(() => loadFolder(ids, undefined,
              new Set(depositsOf(current).filter(d => d.legacy).map(d => d.id))))}>
            Actualiser l’analyse des pièces
          </Button>
          <span className="text-xs text-muted-foreground">
            Lire les cartouches et en-têtes des anciens imports. Vos choix manuels sont conservés.
          </span>
        </div>
      )}
      {current && (
        <DceSelection
          key={depositsOf(current).map(d => [d.id, d.choice?.receipt, d.draft?.revision, d.marks?.reader, d.marks?.revision].join(":")).join("/")}
          partial={!!missing.length}
          version={!missing.length ? version : undefined}
          onBusy={setSaving}
          project={projectId}
          dossier={current}
          reloadTriage={reloadTriage}
          disabled={!!progress || saving}
          submit={submit}
          view={view}
          navigate={navigate}
        />
      )}
      {(!current || view === "dossier") && (
        <div className="flex flex-wrap items-center gap-2" {...(supplement && !progress ? sources.dropTarget : {})}>
          {supplement && <>
            <Button type="button" variant="outline" className="h-auto min-h-9 max-w-full whitespace-normal" disabled={!!progress} onClick={sources.openFilePicker}>
              <Plus aria-hidden="true" />Ajouter des pièces complémentaires
            </Button>
            <Button type="button" variant="outline" disabled={!!progress} onClick={sources.openDrive}>
              Choisir dans Drive
            </Button>
          </>}
          <Button type="button" variant="outline" aria-expanded={expanded} onClick={togglePanel}>
            <FolderOpen aria-hidden="true" />
            {current || supplement ? "Gérer les dépôts" : expanded ? "Fermer le dépôt" : "Dossier ou ZIP · 2 Gio"}
          </Button>
          <span className="text-xs text-muted-foreground">
            {supplement
              ? sources.dragActive ? "Relâchez pour importer les pièces" : "Glissez ici des fichiers, un dossier ou un ZIP."
              : "Glissez ici un dossier ou un ZIP pour identifier les lots."}
          </span>
        </div>
      )}
      {expanded && (!current || view === "dossier") && (
        <div className="mt-4 space-y-4 rounded-card border border-border bg-surface p-4">
          <div className="flex flex-wrap items-center gap-2">
            <input
              hidden
              ref={(input) => {
                // React drops the boolean attribute. Set the directory picker on the DOM input.
                if (input) input.webkitdirectory = true;
                folder.current = input;
              }}
              type="file"
              multiple
              aria-label="Dossier de consultation complet"
              onChange={(e) => {
                const files = Array.from(e.currentTarget.files ?? []);
                e.currentTarget.value = "";
                if (files.length) receive(Promise.resolve(files.map((f) => fromFile(f))));
              }}
            />
            <input
              hidden
              ref={zip}
              type="file"
              accept=".zip"
              aria-label="Archive du dossier"
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (file) receive(zipSources(file));
              }}
            />
            <Button type="button" disabled={!!progress || saving} onClick={() => folder.current?.click()}>
              <FolderUp aria-hidden="true" />
              Choisir un dossier
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!!progress || saving}
              onClick={() => zip.current?.click()}
            >
              <FileArchive aria-hidden="true" />
              Choisir un ZIP
            </Button>
            {ids.filter(id => !current || !depositsOf(current).some(d => d.id === id && !d.legacy)).map((id) => (
              <Button
                type="button"
                variant="outline"
                key={id}
                disabled={!!progress || saving}
                onClick={() => {
                  if (view === "overview") navigate("dossier");
                  void run(() => open(id));
                }}
              >
                Ouvrir le dépôt {id.slice(0, 8)}
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Jusqu’à 4 000 fichiers et 2 Gio décompressés. Les originaux restent accessibles dans l’affaire,
            même écartés. En cas de coupure, sélectionnez à nouveau le même dossier.
          </p>
        </div>
      )}
      {progress && (
        <div className="mt-2 space-y-1">
          <p role="status">
            {progress.label}{" "}
            {progress.total > 0 ? Math.floor((100 * progress.value) / progress.total) + " %" : "…"}
          </p>
          <progress
            className="w-full accent-primary"
            aria-label={progress.label}
            max={progress.total || 1}
            value={progress.total ? progress.value : undefined}
          />
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-danger">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-2 text-success">
          {notice}
        </p>
      )}
    </section>
  );
  return <>{panel}{initial}</>;
}
