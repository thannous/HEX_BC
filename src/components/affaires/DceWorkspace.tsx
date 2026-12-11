"use client";

import { useEffect, useRef, useState } from "react";
import { FolderOpen, FolderUp, FileArchive } from "lucide-react";
import { Button } from "@/components/ui/button";
import { applyDce, callDce, openDce, transfer, type Dossier, type Selection } from "@/lib/affaires/dce-client";
import { dropped, fromFile, zipSources, type Source } from "@/lib/affaires/dce-input";
import { DceSelection } from "./DceSelection";

type Props = { projectId: string; onReload: () => Promise<unknown> };
type Progress = { label: string; value: number; total: number };

export function DceWorkspace({ projectId, onReload }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [ids, setIds] = useState<string[]>([]);
  const [current, setCurrent] = useState<Dossier | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [progress, setProgress] = useState<Progress | null>(null);
  const folder = useRef<HTMLInputElement>(null),
    zip = useRef<HTMLInputElement>(null);
  const running = useRef(false);
  const report = (label: string, value: number, total: number) => setProgress({ label, value, total });

  async function run(task: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setError("");
    setNotice("");
    report("Préparation du dossier", 0, 0);
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error && !(e instanceof TypeError) ? e.message : "Connexion interrompue. Réessayez.");
    } finally {
      running.current = false;
      setProgress(null);
    }
  }

  async function open(id: string) {
    setCurrent(null);
    const dossier = await openDce(projectId, id, report);
    setCurrent(dossier);
  }
  function receive(sources: Promise<Source[]>) {
    setExpanded(true);
    void run(async () => {
      const id = await transfer(projectId, await sources, report);
      setIds((prev) => [id, ...prev.filter((key) => key !== id)]);
      await open(id);
    });
  }
  useEffect(() => {
    if (!expanded) return;
    let active = true;
    void callDce<{ ids: string[] }>(projectId, { action: "list" })
      .then((data) => {
        if (active) setIds((prev) => [...new Set([...prev, ...data.ids])]);
      })
      .catch(() => {
        if (active) setError("Impossible de lister les dépôts. Fermez puis rouvrez le panneau.");
      });
    return () => {
      active = false;
    };
  }, [expanded, projectId]);

  function submit(selection: Selection) {
    if (!current) return;
    void run(async () => {
      try {
        const n = await applyDce(projectId, current, selection, report);
        setNotice(
          n +
            " contenu(s) traité(s), y compris les pièces déjà présentes. Poursuivez avec « Classer les pièces » puis « Préparer le brief ».",
        );
        setCurrent(null);
      } catch (e) {
        setCurrent(await openDce(projectId, current.id, report));
        throw e;
      } finally {
        await onReload();
      }
    });
  }

  return (
    <section
      id="dce-workspace"
      aria-label="Dossier complet"
      className="mb-4 min-w-0 text-sm"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (running.current) return;
        const sources = dropped(e.dataTransfer);
        const files = Array.from(e.dataTransfer.files);
        if (sources) receive(sources);
        else if (files.length === 1 && /\.zip$/i.test(files[0].name)) receive(zipSources(files[0]));
        else if (files.length) receive(Promise.resolve(files.map((f) => fromFile(f))));
      }}
    >
      <div className="flex flex-wrap items-center gap-4">
        <Button type="button" variant="outline" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <FolderOpen aria-hidden="true" />
          Dossier complet · 2 Gio
        </Button>
        <span className="text-xs text-muted-foreground">
          Glissez ici un dossier ou un ZIP pour identifier les lots.
        </span>
      </div>
      {(expanded || current) && (
        <div hidden={!expanded} className="mt-4 space-y-4 rounded-card border border-border bg-surface p-4">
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
            <Button type="button" disabled={!!progress} onClick={() => folder.current?.click()}>
              <FolderUp aria-hidden="true" />
              Choisir un dossier
            </Button>
            <Button type="button" variant="outline" disabled={!!progress} onClick={() => zip.current?.click()}>
              <FileArchive aria-hidden="true" />
              Choisir un ZIP
            </Button>
            {ids.map((id) => (
              <Button
                type="button"
                variant="outline"
                key={id}
                disabled={!!progress || current?.id === id}
                onClick={() => void run(() => open(id))}
              >
                Ouvrir le dépôt {id.slice(0, 8)}
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Jusqu’à 4 000 fichiers et 2 Gio décompressés. Les originaux restent accessibles dans l’affaire, même
            écartés. En cas de coupure, sélectionnez à nouveau le même dossier.
          </p>
          {current && (
            <DceSelection
              key={current.id}
              project={projectId}
              dossier={current}
              disabled={!!progress}
              submit={submit}
            />
          )}
        </div>
      )}
      {progress && (
        <div className="mt-2 space-y-1">
          <p role="status">
            {progress.label} {progress.total > 0 ? Math.floor((100 * progress.value) / progress.total) + " %" : "…"}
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
}
