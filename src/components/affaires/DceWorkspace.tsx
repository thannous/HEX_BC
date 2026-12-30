"use client";

import { useCallback, useImperativeHandle, type ReactNode, type Ref, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { FolderOpen, FolderUp, FileArchive, LoaderCircle, Plus } from "lucide-react";
import { refreshProgress, useDceTracker } from "@/components/dashboard/DceRefreshProvider";
import { Button } from "@/components/ui/button";
import { InfoPopover } from "@/components/ui/info-popover";
import { RegisterCard } from "@/components/ui/register-card";
import {
  applyDce,
  sameSelection,
  openDce,
  previewDce,
  refreshDce,
  transfer,
  type Dossier,
  type Selection,
} from "@/lib/affaires/dce-client";
import { dropped, fromFile, zipSources, type Source } from "@/lib/affaires/dce-input";
import { sources as depositsOf, splitSelection, workingFolder, type WorkFolder } from "@/lib/affaires/dce-workspace";
import { CONNECTION_LOST_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";
import { plural } from "@/lib/text/plural";
import { DceBasis } from "./DceBasis";
import { DceSelection } from "./DceSelection";
import { useAffairePieceSources } from "./useAffairePieceSources";

export type DceNavigation = {
  version?: {id: string; number: number};
  view: "overview" | "dossier";
  navigate: (view: "overview" | "dossier") => void;
};
export type DceInput = { open: () => void; drop: (data: DataTransfer) => void; openReferences: () => void };
type Props = DceNavigation & {
  inputRef?: Ref<DceInput>;
  integrated?: boolean;
  emptyStep?: ReactNode;
  deferPreview?: boolean;
  projectId: string;
  projectName?: string;
  onReload: () => Promise<unknown>;
  /** The desk of the pieces below offers the deposit and the references: this one only shows what they open. */
  quiet?: boolean;
  /** The draft whose references the desk may offer, null when it may not. */
  onReferences?: (version: number | null) => void;
};
type Progress = { label: string; value: number; total: number };

function RefreshStatus({ tracker, project }: { tracker: ReturnType<typeof useDceTracker>; project: string }) {
  // Subscribe to every increment here, outside the expensive document list.
  const job = useSyncExternalStore(tracker.subscribe, () => tracker.get(project), () => undefined);
  if (!job) return null;
  if (job.state === "running") return (
    <RegisterCard className="mb-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <LoaderCircle aria-hidden="true" size={16} className="text-primary motion-safe:animate-spin" />
        <span role="status" className="font-medium">Actualisation des pièces en cours</span>
        <span className="ml-auto tabular-nums">{refreshProgress(job)}</span>
      </div>
      <progress className="my-1 block h-1 w-full accent-primary" aria-label="Actualisation des pièces" max={job.total} value={job.value} />
      <p className="text-xs text-muted-foreground">Gardez cet onglet ouvert.</p>
    </RegisterCard>
  );
  return (
    <div className="mb-4 flex items-center justify-between gap-2">
      {job.state === "failed"
        ? <p role="alert" className="text-danger">Actualisation interrompue. {job.error}</p>
        : <p role="status" className="text-success">Analyse des pièces terminée.</p>}
      <Button type="button" size="sm" variant="ghost" onClick={() => tracker.dismiss(project)}>Fermer</Button>
    </div>
  );
}

export function DceWorkspace(props: Props) {
  const tracker = useDceTracker();
  return <ScopedWorkspace key={tracker.scope + "/" + props.projectId} {...props} tracker={tracker} />;
}

function ScopedWorkspace({ tracker, version, projectId, projectName = "Dossier de l'affaire", onReload, view, navigate, inputRef, integrated, emptyStep, deferPreview, quiet = false, onReferences }: Props & { tracker: ReturnType<typeof useDceTracker> }) {
  const phase = useSyncExternalStore(tracker.subscribe, () => tracker.get(projectId)?.state, () => undefined);
  const generation = useSyncExternalStore(tracker.subscribe, () => tracker.version(projectId), () => 0);
  const refreshing = phase === "running";
  const [loaded, setLoaded] = useState(-1);
  const checking = loaded !== generation;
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
  const basis = useRef<{ open: () => void }>(null);
  const report = (label: string, value: number, total: number) => setProgress({ label, value, total });

  function refresh() {
    if (!current || running.current || saving || checking || refreshing) return;
    const targets = depositsOf(current).filter(d => d.legacy)
      .map(d => ({ id: d.id, count: d.files.length, reader: d.reader ?? d.marks?.reader }));
    if (!targets.length) return;
    setError("");
    setNotice("");
    void tracker.start(projectId, projectName, targets.reduce((n, d) => n + d.count, 0),
      (signal, report) => refreshDce(projectId, targets, signal, report));
  }

  async function run(task: () => Promise<void>) {
    if (running.current || saving || refreshing) return;
    preview.current?.abort();
    setLoaded(generation);
    running.current = true;
    setError("");
    setNotice("");
    report("Préparation du dossier", 0, 0);
    try {
      await task();
    } catch (e) {
      setError(userErrorMessage(e, CONNECTION_LOST_MESSAGE));
    } finally {
      running.current = false;
      setProgress(null);
    }
  }

  const mountedIds = useEffectEvent(() => current ? new Set(depositsOf(current).map(d => d.id)) : undefined);
  const loadFolder = useCallback(async function loadFolder(keys: string[], signal?: AbortSignal, resume?: Set<string>, mounted?: Set<string>) {
    const ready: Dossier[] = [];
    const unavailable: string[] = [];
    // Read cached pages sequentially. Only a deliberate resume can extract originals.
    for (const id of keys) {
      signal?.throwIfAborted();
      if (mounted && !mounted.has(id)) {
        unavailable.push(id);
        continue;
      }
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
    if (mounted) for (const id of mounted) if (!keys.includes(id)) unavailable.push(id);
    setIds([...new Set([...keys, ...unavailable])]);
    setMissing(unavailable);
    setCurrent(previous => {
      if (!previous || !signal) return workingFolder(ready);
      // Preserve in-flight edits, filters, and reading marks. Refresh only
      // analysis results for the same immutable originals.
      const prior = depositsOf(previous);
      const byId = new Map(ready.map(d => [d.id, d]));
      if (prior.some(d => {
        const fresh = byId.get(d.id);
        const reader = fresh?.reader ?? fresh?.marks?.reader;
        const previousReader = d.reader ?? d.marks?.reader;
        return reader && previousReader && reader !== previousReader;
      }))
        return workingFolder(ready);
      return workingFolder(prior.map(d => {
        const fresh = byId.get(d.id);
        return fresh ? { ...d, signals: fresh.signals, legacy: fresh.legacy } : d;
      }));
    });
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
        if (data.ids.length) await loadFolder(data.ids, signal, undefined, mountedIds());
        else if (generation) {
          setMissing([...(mountedIds() ?? [])]);
          setError("Dossier indisponible. Rechargez la page pour afficher les résultats.");
        }
      })
      .catch(() => {
        // An incomplete transfer is still available through the explicit resume action.
        if (!signal.aborted) {
          if (generation) setMissing([...(mountedIds() ?? [])]);
          setError("Dépôt indisponible. Ouvrez le panneau pour réessayer ou reprendre le transfert.");
        }
      })
      .finally(() => { if (!signal.aborted) setLoaded(generation); });
    return () => controller.abort();
  }, [projectId, deferPreview, loadFolder, generation]);

  function togglePanel() {
    setExpanded(!expanded);
    if (expanded || running.current || saving || checking || refreshing) return;
    preview.current?.abort();
    const request = new AbortController();
    preview.current = request;
    setError("");
    void previewDce<{ ids: string[] }>(projectId, { preview: "list" }, request.signal).then(
      (data) => {
        if (!request.signal.aborted) {
          // A directory listing cannot confirm that a failed read recovered.
          const listed = [...new Set([...data.ids, ...missing])];
          setIds(listed);
          setMissing(listed.filter(id => missing.includes(id) || !current || !depositsOf(current).some(d => d.id === id)));
        }
      },
      () => {
        if (!request.signal.aborted)
          setError("Impossible de lister les dépôts. Fermez puis rouvrez le panneau.");
      },
    );
  }

  function submit(selection: Selection, lotsByDeposit?: string[][]) {
    if (!current || missing.length || checking || refreshing) return;
    void run(async () => {
      try {
        let n = 0;
        for (const [i, {deposit, local}] of splitSelection(current, selection).entries()) {
          local.lots = lotsByDeposit?.[i] ?? local.lots;
          if (deposit.choice?.finished && sameSelection(local, deposit.choice)) continue;
          if (local.decisions.includes("keep"))
            n += await applyDce(projectId, deposit, {lots: local.lots, decisions: local.decisions}, report);
        }
        // The count includes pieces that were already in the affaire: none of them is said to be new.
        setNotice(`${plural(n, "pièce prête", "pièces prêtes")} dans le dossier.`);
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
    if (running.current || saving || refreshing) return;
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
    openReferences: () => basis.current?.open(),
  }));
  const offersReferences = Boolean(version) && view === "dossier" && !deferPreview && !current && !ids.length && !checking && !progress && !error;
  const deskReferences = quiet && offersReferences ? version!.number : null;
  useEffect(() => { onReferences?.(deskReferences); }, [deskReferences, onReferences]);
  // Keep the streamed first step through hydration. Only the inventory read waits for the URL.
  if (deferPreview) return emptyStep;
  // Originals can already be in triage while the working dossier is still empty.
  const supplement = integrated && view === "dossier" && Boolean(current || ids.length);
  const initial = !supplement && !progress ? emptyStep : null;
  const standalone = version && offersReferences &&
    <DceBasis key={version.id} project={projectId} version={version} onBusy={setSaving} openRef={quiet ? basis : undefined} />;
  // Nothing deposited, nothing under way: the desk below holds both actions.
  const idle = quiet && !current && !ids.length && !expanded && !error;
  if (integrated && !current && !supplement && !expanded && !error && !progress && !notice && !phase && (!checking || initial)) {
    return standalone ? <>{initial}{standalone}</> : initial;
  }
  const panel = (
    <section
      id="dce-workspace"
      aria-label="Dossier complet"
      className="mb-4 min-w-0 text-sm empty:mb-0"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        acceptDrop(e.dataTransfer);
      }}
    >
      <RefreshStatus tracker={tracker} project={projectId} />
      {checking && view === "dossier" && !refreshing && !progress && !idle && (
        <p role="status" className="mb-4 flex items-center gap-2 text-muted-foreground">
          <LoaderCircle size={16} aria-hidden="true" className="motion-safe:animate-spin" />
          {current ? "Mise à jour des résultats…" : "Chargement du dossier de travail…"}
        </p>
      )}
      {!!missing.length && <p className="mb-2 text-warning" role="status">
        Dossier partiel - {missing.length} {missing.length === 1 ? "import" : "imports"} à reprendre dans « Gérer les dépôts ». Les références du devis restent inchangées.
      </p>}
      {current?.legacy && view === "dossier" && !refreshing && !checking && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" disabled={!!progress || saving}
            onClick={refresh}>
            Actualiser l&apos;analyse des pièces
          </Button>
          <span className="text-xs text-muted-foreground">
            Relit cartouches et indices des anciens imports. Vos choix sont conservés.
          </span>
        </div>
      )}
      {current && (
        <DceSelection
          key={depositsOf(current).map(d => [d.id, d.choice?.receipt, d.draft?.revision, d.marks?.reader, d.marks?.revision].join(":")).join("/")}
          partial={!!missing.length || refreshing || checking}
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
      {/* The overview offers the current gesture only, and keeps this row while the deposit is open or has failed. */}
      {quiet && standalone}
      {!idle && (view === "dossier" || (!current && (expanded || !!error))) && (
        <div className="flex flex-wrap items-center gap-2" {...(supplement && !progress ? sources.dropTarget : {})}>
          {supplement && <>
            <Button type="button" variant="outline" className="h-auto min-h-9 max-w-full whitespace-normal" disabled={!!progress} onClick={sources.openFilePicker}>
              <Plus aria-hidden="true" />Ajouter des pièces complémentaires
            </Button>
            <Button type="button" variant="outline" disabled={!!progress} onClick={sources.openDrive}>
              Choisir dans Drive
            </Button>
          </>}
          <Button type="button" variant="outline" aria-expanded={expanded} disabled={refreshing} onClick={togglePanel}>
            <FolderOpen aria-hidden="true" />
            {current || supplement ? "Gérer les dépôts" : expanded ? "Fermer le dépôt" : "Dossier ou ZIP"}
          </Button>
          <span className="text-xs text-muted-foreground">
            {supplement && sources.dragActive ? "Relâchez pour importer les pièces" : "ou glissez-les ici"}
          </span>
          {!quiet && standalone && <div className="ml-auto">{standalone}</div>}
        </div>
      )}
      {expanded && (!current || view === "dossier") && (
        <RegisterCard className="mt-4"><fieldset disabled={refreshing || checking} className="min-w-0 space-y-4">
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
            <Button type="button" variant="outline" disabled={!!progress || saving} onClick={() => folder.current?.click()}>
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
            {ids.filter(id => missing.includes(id) || !current || !depositsOf(current).some(d => d.id === id)).map((id) => (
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
                Reprendre le dépôt {ids.indexOf(id) + 1}
              </Button>
            ))}
          </div>
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            4 000 fichiers et 2 Gio au maximum.
            <InfoPopover size="sm" label="Dépôt du dossier" title="Dépôt du dossier">
              Les originaux restent accessibles, même écartés. En cas de coupure, sélectionnez à nouveau le même dossier.
            </InfoPopover>
          </p>
        </fieldset></RegisterCard>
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
