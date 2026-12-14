"use client";

import { useProfileKeyCeiling } from "@/components/ai/useProfileKeyCeiling";
import { PlanViewport } from "@/components/plan-traces/PlanNavigation";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Download, FileSpreadsheet, Maximize2, Paperclip, RotateCcw, RotateCw, Scissors, Sparkles, Trash2 } from "lucide-react";

import { loadPhotoAnalysisModelOptions } from "@/app/dashboard/_actions/chatgpt";
import { readMaterialRequestTextAiAvailability, suggestMaterialRequestText } from "@/app/dashboard/_actions/material-request-source-text";
import { AssistantAiFeatureSettings, effectiveAiChoice, useAssistantAiSettings } from "@/components/ai/AssistantAiSettings";
import { aiCeiling, formatAiCeiling } from "@/lib/ai/request-ceilings";
import type { ChatGptPreferences } from "@/lib/ai/chatgpt-model-preferences";
import { useToast } from "@/components/feedback/toast-provider";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  analyzeMaterialRequestPhoto,
  fetchMaterialRequestFileBlob,
  isPhotoAnalysisNotFound,
  isPhotoAnalysisSkippable,
  isPhotoAnalysisUnavailable,
  materialRequestErrorMessage,
  materialRequestFileUrl,
} from "@/lib/material-requests/client";
import {
  isMaterialRequestPdf,
  isMaterialRequestWorkbook,
  MATERIAL_REQUEST_PICKER_ACCEPT,
  MATERIAL_REQUEST_MAX_FILES,
  MATERIAL_REQUEST_MAX_LINES,
  MATERIAL_REQUEST_SOURCE_TEXT_MAX,
  type MaterialRequestFile,
  type MaterialRequestFileRotation,
  type MaterialRequestLineInput,
} from "@/lib/material-requests/contracts";
import {
  MATERIAL_REQUEST_PHOTO_ANALYSIS_MAX_BYTES,
} from "@/lib/material-requests/photo-analysis";

import { ConfirmButton } from "./cells";
import { checkOriginalSelection } from "./format";
import { MaterialRequestPastePreview } from "./MaterialRequestPastePreview";
import { createOriginalPdfSource, MaterialRequestPdfViewer } from "./MaterialRequestPdfViewer";
import { MaterialRequestWorkbookImport } from "./MaterialRequestWorkbookImport";
import { photoUploadStepLabel, type PhotoUploadStep } from "./photo-upload";
import type { MaterialRequestEditorApi } from "./useMaterialRequestEditor";
import { plural } from "@/lib/text/plural";
import { splitSourceText } from "@/lib/material-requests/source-text";

function quarterTurn(rotation: MaterialRequestFileRotation, direction: 1 | -1): MaterialRequestFileRotation {
  return ((rotation + (direction === 1 ? 90 : 270)) % 360) as MaterialRequestFileRotation;
}

type PhotoResource = { fileId: string; url: string | null; error: string | null };

function usePhotoUrl(projectId: string, requestId: string, fileId: string | null) {
  const [resource, setResource] = useState<PhotoResource | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (fileId === null) return;
    const abort = new AbortController();
    let objectUrl: string | undefined;
    fetchMaterialRequestFileBlob(projectId, requestId, fileId, abort.signal)
      .then((blob) => {
        if (abort.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setResource({ fileId, url: objectUrl, error: null });
      })
      .catch((cause: unknown) => {
        if (abort.signal.aborted) return;
        setResource({
          fileId,
          url: null,
          error: cause instanceof Error ? cause.message : "Impossible d’ouvrir cette photo.",
        });
      });
    return () => {
      abort.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [projectId, requestId, fileId, attempt]);

  const current = resource?.fileId === fileId ? resource : null;
  return { url: current?.url ?? null, error: current?.error ?? null, retry: () => setAttempt((value) => value + 1) };
}

/**
 * The photo in a square frame: a picture that fits a square still fits it after a quarter turn, so
 * turning never crops the sheet. The stored bytes are not touched; only the angle is saved.
 */
function PhotoFrame({
  url,
  alt,
  rotation,
  className,
}: Readonly<{ url: string; alt: string; rotation: MaterialRequestFileRotation; className?: string }>) {
  return (
    <div className={`relative aspect-square overflow-hidden rounded-control border border-border bg-surface-subtle ${className ?? "w-full"}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- private bytes behind an object URL */}
      <img
        src={url}
        draggable={false}
        alt={alt}
        className="absolute inset-0 m-auto size-full object-contain transition-transform duration-150 motion-reduce:transition-none"
        style={{ transform: `rotate(${rotation}deg)` }}
      />
    </div>
  );
}

function OriginalFiles({ editor, onWorkbookImported }: Readonly<{ editor: MaterialRequestEditorApi; onWorkbookImported: () => void }>) {
  const { data, canWrite } = editor;
  const files = data.files;
  const [index, setIndex] = useState(0);
  const [enlarged, setEnlarged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<PhotoUploadStep | null>(null);
  const sending = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const shownIndex = Math.min(index, Math.max(files.length - 1, 0));
  const file: MaterialRequestFile | undefined = files[shownIndex];
  const hasDocument = files.some((entry) => isMaterialRequestPdf(entry) || isMaterialRequestWorkbook(entry));

  const add = async (selection: File[]) => {
    // One batch at a time: a second choice made while photos travel is ignored, not queued.
    if (selection.length === 0 || sending.current) return;
    const refusal = checkOriginalSelection(selection, files.length);
    if (refusal) {
      setError(refusal);
      return;
    }
    sending.current = true;
    setError(null);
    setProgress({ step: "preparing", total: selection.length });
    const result = await editor.addFiles(selection, setProgress);
    sending.current = false;
    setProgress(null);
    setError(result.ok ? null : result.message);
    if (result.ok) setIndex(files.length);
  };

  return (
    <div className="space-y-2">
      {file ? (
        <OriginalFile
          key={file.id}
          editor={editor}
          file={file}
          position={shownIndex + 1}
          count={files.length}
          enlarged={enlarged}
          onEnlargedChange={setEnlarged}
          onError={setError}
          onWorkbookImported={onWorkbookImported}
        />
      ) : (
        <p className="rounded-control border border-dashed border-border bg-surface-subtle px-4 py-6 text-center text-sm text-muted-foreground">
          Aucune pièce jointe.
        </p>
      )}
      {files.length > 1 ? (
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={hasDocument ? "Original précédent" : "Photo précédente"}
            disabled={shownIndex === 0}
            onClick={() => setIndex(shownIndex - 1)}
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {hasDocument ? "Original" : "Photo"} {shownIndex + 1} sur {files.length}
          </p>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={hasDocument ? "Original suivant" : "Photo suivante"}
            disabled={shownIndex >= files.length - 1}
            onClick={() => setIndex(shownIndex + 1)}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
      ) : null}
      {canWrite ? (
        <>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            accept={MATERIAL_REQUEST_PICKER_ACCEPT}
            aria-label="Fichiers à ajouter"
            disabled={progress !== null}
            onChange={(event) => {
              const selection = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              void add(selection);
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={progress !== null}
            disabled={files.length >= MATERIAL_REQUEST_MAX_FILES}
            onClick={() => picker.current?.click()}
          >
            <Paperclip aria-hidden="true" />
            Joindre des fichiers
          </Button>
          <p className="text-xs text-muted-foreground">Photos, PDF ou Excel (.xlsx), jusqu’à 20 Mo par fichier.</p>
          <p role="status" className="text-sm text-muted-foreground">
            {progress ? photoUploadStepLabel(progress) : null}
          </p>
          <PhotoAnalysis key={editor.requestId} editor={editor} />
        </>
      ) : null}
      {error ? (
        <Alert variant="danger">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

type PhotoAnalysisRun = { step: "reading"; position: number; total: number; isPdf: boolean } | { step: "writing" };

const PROFILE_HREF = "/dashboard/profile";
const MAX_ANALYSIS_MB = MATERIAL_REQUEST_PHOTO_ANALYSIS_MAX_BYTES / (1024 * 1024);

function formatSkippedOriginals(skipped: ReadonlyArray<{ name: string; reason: string }>): string {
  if (skipped.length === 0) return "";
  const list = skipped.map((entry) => `« ${entry.name} » (${entry.reason})`).join(", ");
  return skipped.length === 1
    ? `Original ignoré : ${list}. À reprendre à la main.`
    : `Originaux ignorés : ${list}. À reprendre à la main.`;
}

function formatRemovedOriginals(names: readonly string[]): string {
  if (names.length === 0) return "";
  const list = names.map((name) => `« ${name} »`).join(", ");
  return names.length === 1
    ? `${list} a été retiré pendant la lecture et n’a pas été repris.`
    : `${list} ont été retirés pendant la lecture et n’ont pas été repris.`;
}

function formatAddedOriginals(files: readonly MaterialRequestFile[]): string {
  if (files.length === 0) return "";
  const list = files.map((entry) => `« ${entry.file_name} »`).join(", ");
  return files.length === 1
    ? `1 original ajouté pendant la lecture (${list}) n’a pas été lu : relancez l’analyse pour l’inclure.`
    : `${files.length} originaux ajoutés pendant la lecture (${list}) n’ont pas été lus : relancez l’analyse pour les inclure.`;
}

/**
 * Each original (photo or PDF) is read in turn with the member’s chosen AI source. The reading becomes draft lines,
 * as the splitting of the pasted message does. It decides nothing: the office reads every line against the original.
 * An original that exceeds 15 MB or cannot be read on its own is skipped so the remaining originals are still read,
 * and named in the notice; an original removed during the reading is excluded; a global failure (quota, disconnected
 * plan, network) stops the batch without creating lines and keeps already-read originals cached.
 */
function PhotoAnalysis({ editor }: Readonly<{ editor: MaterialRequestEditorApi }>) {
  const hintId = useId();
  const { data, projectId, requestId } = editor;
  const availability = data.photoAnalysis ?? null;
  const files = useMemo(() => data.files.filter((file) => !isMaterialRequestWorkbook(file)), [data.files]);
  const lines = data.lines;
  const [run, setRun] = useState<PhotoAnalysisRun | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState<{ message: string; profile: boolean } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const common = useAssistantAiSettings();
  const [settings, setSettings] = useState<Awaited<ReturnType<typeof loadPhotoAnalysisModelOptions>> | null>(null);
  const [settingsError, setSettingsError] = useState(false);
  const [settingsAttempt, setSettingsAttempt] = useState(0);
  const ready = availability?.status === "available";
  const canConfigure = ready && files.length > 0;
  useEffect(() => {
    if (!canConfigure) return;
    let active = true;
    void loadPhotoAnalysisModelOptions().then((result) => {
      if (active) setSettings(result);
    }).catch(() => {
      if (active) setSettingsError(true);
    });
    return () => { active = false; };
  }, [canConfigure, settingsAttempt]);
  /** What each original gave at its angle and reading settings, until lines are created from it. */
  const read = useRef(new Map<string, { fileId: string; lines: MaterialRequestLineInput[] }>());
  const reading = useRef<AbortController | null>(null);
  /** Live list of originals, so a reading that takes minutes sees files added or removed meanwhile. */
  const currentFiles = useRef(files);
  useEffect(() => {
    currentFiles.current = files;
    const liveIds = new Set(files.map((entry) => entry.id));
    for (const [key, entry] of read.current.entries()) {
      if (!liveIds.has(entry.fileId)) read.current.delete(key);
    }
  }, [files]);
  /** How many lines the screen shows now, for the room left under the cap: a reading takes minutes. */
  const shown = useRef(lines.length);
  useEffect(() => {
    shown.current = lines.length;
  }, [lines.length]);
  useEffect(() => () => reading.current?.abort(), []);
  /** The control that held the focus is gone (the choice, « Arrêter »): the focus goes back to the reading's button. */
  const trigger = useRef<HTMLButtonElement>(null);
  const [refocus, setRefocus] = useState(false);
  useEffect(() => {
    if (!refocus) return;
    setRefocus(false);
    trigger.current?.focus();
  }, [refocus]);

  // Nothing is offered where no reading can ever run (an instance without AI), nor without an original to read.
  if (!availability || availability.status === "disabled" || files.length === 0) return null;

  const kept = lines.filter((line) => line.status !== "draft" || line.price_quote_id !== null).length;
  const replaceable = lines.length > 0 && kept === 0;
  const several = files.length > 1;
  const hasPdf = files.some(isMaterialRequestPdf);
  const allPdf = files.every(isMaterialRequestPdf);
  const heavyFiles = files.filter((entry) => entry.byte_size > MATERIAL_REQUEST_PHOTO_ANALYSIS_MAX_BYTES);
  const readableCount = files.length - heavyFiles.length;
  const analyzeLabel = several
    ? allPdf
      ? "Analyser les PDF avec l’IA"
      : hasPdf
        ? "Analyser les originaux avec l’IA"
        : "Analyser les photos avec l’IA"
    : allPdf
      ? "Analyser le PDF avec l’IA"
      : "Analyser la photo avec l’IA";
  const sources = settings ? { [settings.billingSource]: {
    available: true, models: settings.models, preferences: settings.preferences,
    message: settings.billingSource === "chatgpt_plan" ? "Abonnement ChatGPT" : "Clé API OpenAI",
  } } : {};
  const aiSelection = settings ? effectiveAiChoice(common?.choice,
    { source: settings.billingSource, preferences: settings.preferences }, sources, true) : undefined;
  const preferences = aiSelection?.preferences ?? null;

  const changePreferences = (next: ChatGptPreferences) => {
    if (!settings || run || choosing) return;
    const reread = read.current.size > 0;
    read.current.clear();
    setSettings({ ...settings, preferences: next });
    setError(null);
    setNotice(reread ? (hasPdf ? "Les originaux seront relus avec les nouveaux réglages." : "Les photos seront relues avec les nouveaux réglages.") : null);
  };

  const start = async (mode: "add" | "replace") => {
    if (!ready || !settings || !preferences || run) return;
    // What the office saw when it chose: the drafts, and everything typed on them.
    const expected = lines.map((line) => line.id);
    const seen = JSON.stringify(lines);
    const initialFiles = files;
    const initialIds = new Set(initialFiles.map((entry) => entry.id));
    const initialHasPdf = initialFiles.some(isMaterialRequestPdf);
    const initialSeveral = initialFiles.length > 1;
    const keptText = initialHasPdf ? "Les originaux déjà lus ne seront pas relus." : "Les photos déjà lues ne seront pas relues.";
    const analysisSettings = { preferences, billingSource: settings.billingSource, connectionId: settings.connectionId ?? undefined };
    const settingsKey = JSON.stringify(analysisSettings);
    const controller = new AbortController();
    reading.current = controller;
    setChoosing(false);
    setError(null);
    setNotice(null);

    const readResults: Array<{ file: MaterialRequestFile; position: number; lines: MaterialRequestLineInput[] }> = [];
    const skipped: Array<{ name: string; reason: string }> = [];
    const removed: string[] = [];
    const rememberRemoved = (name: string) => {
      if (!removed.includes(name)) removed.push(name);
    };

    let position = 0;
    try {
      for (const file of initialFiles) {
        if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
        position += 1;
        // Withdrawn before we reached it: skip without spending a provider call; use live rotation if rotated meanwhile.
        const live = currentFiles.current.find((entry) => entry.id === file.id);
        if (!live) {
          rememberRemoved(file.file_name);
          continue;
        }
        if (live.byte_size > MATERIAL_REQUEST_PHOTO_ANALYSIS_MAX_BYTES) {
          skipped.push({ name: live.file_name, reason: `dépasse ${MAX_ANALYSIS_MB} Mo` });
          continue;
        }
        const isPdf = isMaterialRequestPdf(live);
        const key = `${settingsKey}:${live.id}:${isPdf ? 0 : live.rotation}`;
        let found = read.current.get(key)?.lines;
        if (!found) {
          setRun({ step: "reading", position, total: initialFiles.length, isPdf });
          try {
            found = (await analyzeMaterialRequestPhoto(projectId, requestId, live.id, controller.signal, analysisSettings)).lines;
            read.current.set(key, { fileId: live.id, lines: found });
          } catch (cause) {
            if (controller.signal.aborted) throw cause;
            if (isPhotoAnalysisNotFound(cause)) {
              rememberRemoved(live.file_name);
              continue;
            }
            if (isPhotoAnalysisSkippable(cause)) {
              const fallback = isPdf ? "PDF illisible par l’IA" : "photo illisible par l’IA";
              skipped.push({ name: live.file_name, reason: materialRequestErrorMessage(cause, fallback).replace(/\.$/, "") });
              continue;
            }
            throw cause;
          }
        }
        readResults.push({ file: live, position, lines: found });
      }
      if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
    } catch (cause) {
      setRun(null);
      if (controller.signal.aborted) {
        setNotice(`Lecture arrêtée : aucune ligne n’a été créée. ${keptText}`);
        setRefocus(true);
        return;
      }
      const message = materialRequestErrorMessage(cause, initialHasPdf ? "L’original n’a pas pu être lu par l’IA." : "La photo n’a pas pu être lue par l’IA.");
      const labelPrefix = initialSeveral
        ? `${initialHasPdf ? "Original" : "Photo"} ${position} sur ${initialFiles.length} : `
        : "";
      setError({
        message: `${labelPrefix}${message} Aucune ligne n’a été créée.${readResults.length > 0 ? ` ${keptText}` : ""}`,
        profile: isPhotoAnalysisUnavailable(cause),
      });
      return;
    }

    // Reconcile against live originals: drop lines from any original withdrawn after it was read, and report additions.
    const liveFiles = currentFiles.current;
    const liveIds = new Set(liveFiles.map((entry) => entry.id));
    const survivingReads = readResults.filter((entry) => {
      if (liveIds.has(entry.file.id)) return true;
      rememberRemoved(entry.file.file_name);
      return false;
    });
    const addedDuringRead = liveFiles.filter((entry) => !initialIds.has(entry.id));

    const drafts: MaterialRequestLineInput[] = [];
    const empty: number[] = [];
    for (const entry of survivingReads) {
      if (entry.lines.length === 0) empty.push(entry.position);
      drafts.push(...entry.lines);
    }

    const sideNotes = [
      formatSkippedOriginals(skipped),
      formatRemovedOriginals(removed),
      formatAddedOriginals(addedDuringRead),
    ].filter(Boolean);

    if (survivingReads.length === 0) {
      setRun(null);
      read.current.clear();
      const message = [...sideNotes, "Aucune ligne n’a été créée."].join(" ");
      if (skipped.length > 0) setError({ message, profile: false });
      else setNotice(message);
      return;
    }

    if (drafts.length === 0) {
      setRun(null);
      read.current.clear();
      const target = initialSeveral
        ? (initialHasPdf ? "les originaux lus" : "les photos")
        : (initialHasPdf ? "ce document" : "la photo");
      const message = [`Aucun article lu sur ${target} : saisissez les lignes à la main.`, ...sideNotes].join(" ");
      if (skipped.length > 0) setError({ message, profile: false });
      else setNotice(message);
      return;
    }

    const room = mode === "replace" ? MATERIAL_REQUEST_MAX_LINES : MATERIAL_REQUEST_MAX_LINES - shown.current;
    const created = drafts.slice(0, Math.max(room, 0));
    if (created.length === 0) {
      setRun(null);
      setError({ message: `La demande compte déjà ${MATERIAL_REQUEST_MAX_LINES} lignes, le plus qu’elle accepte : aucune ligne lue n’a été ajoutée. ${keptText}`, profile: false });
      return;
    }
    setRun({ step: "writing" });
    // A replacement holds for the drafts as the office saw them when it chose: a line added, removed, corrected or
    // linked during the reading, or a correction not saved, refuses it (the editor checks at the write's own turn,
    // the server the ids), and nothing the office did meanwhile is thrown away.
    const result = mode === "replace"
      ? await editor.replaceLines(created, { ids: expected, content: seen })
      : await editor.addLines(created);
    setRun(null);
    if (!result.ok) {
      setError({ message: `${result.message} ${keptText}`, profile: false });
      return;
    }
    read.current.clear();
    const doubtful = created.filter((line) => line.quantity_doubtful).length;
    const summary = mode === "replace"
      ? `${plural(created.length, "ligne", "lignes")} en brouillon, à la place ${expected.length > 1 ? `des ${expected.length} précédentes` : "de la précédente"}.`
      : `${plural(created.length, "ligne créée", "lignes créées")} en brouillon.`;
    const remarks = [summary, `Relisez chaque ligne face à ${initialHasPdf ? "l’original" : "la photo"} avant de valider.`];
    if (doubtful > 0) {
      remarks.push(`${plural(doubtful, "quantité est", "quantités sont")} à vérifier sur l’original.`);
    }
    if (drafts.length > created.length) {
      remarks.push(`${drafts.length} lignes lues sur les ${initialHasPdf ? "originaux" : "photos"}, ${created.length} créées : une demande en compte ${MATERIAL_REQUEST_MAX_LINES} au plus. Les suivantes sont à reprendre à la main.`);
    }
    if (empty.length > 0) {
      const noun = initialHasPdf ? "l’original" : "la photo";
      const pluralNoun = initialHasPdf ? "les originaux" : "les photos";
      remarks.push(empty.length > 1 ? `Aucun article lu sur ${pluralNoun} ${empty.join(", ")}.` : `Aucun article lu sur ${noun} ${empty[0]}.`);
    }
    remarks.push(...sideNotes);
    setNotice(remarks.join(" "));
  };

  return (
    <div className="space-y-2 border-t border-border pt-4">
      {ready ? (
        settingsError ? (
          <div className="flex flex-wrap items-center gap-2">
            <p role="status" className="text-sm text-muted-foreground">Impossible de charger les modèles disponibles.</p>
            <Button type="button" size="sm" variant="outline" onClick={() => {
              setSettingsError(false);
              setSettingsAttempt((attempt) => attempt + 1);
            }}>Réessayer</Button>
          </div>
        ) : !settings ? (
          <p role="status" className="text-sm text-muted-foreground">Chargement des modèles d’IA…</p>
        ) : preferences || common ? (
          <AssistantAiFeatureSettings fixedSource id={hintId} defaultSource={settings.billingSource}
            sources={sources}
            value={aiSelection}
            locked={run !== null || choosing} onChange={(value) => { if (value.preferences) changePreferences(value.preferences); }}
            modelLabel="Modèle d’analyse" fieldsClassName="grid gap-4 sm:grid-cols-2" effortFallback="automatic"
            keyCeiling={{
              nanoUsd: aiCeiling("generationOrDocument", settings), multiplier: Math.max(readableCount, 1),
              message: (ceiling) => `Clé API OpenAI · jusqu’à ${ceiling} pour cette lecture (${formatAiCeiling(aiCeiling("generationOrDocument", settings))} par original).`,
            }} />
        ) : (
          <p role="status" className="text-sm text-muted-foreground">Aucun modèle disponible pour cette source.</p>
        )
      ) : null}
      {!choosing ? (
        // Kept while the originals are read, so that the focus has somewhere to stay.
        <Button
          ref={trigger}
          type="button"
          variant="outline"
          size="sm"
          loading={run !== null}
          disabled={!ready || !preferences}
          aria-describedby={run === null ? hintId : undefined}
          onClick={() => {
            // Adding is never a loss; replacing drafts is the office's choice.
            if (replaceable) setChoosing(true);
            else void start("add");
          }}
        >
          <Sparkles aria-hidden="true" />
          {analyzeLabel}
        </Button>
      ) : null}
      {run !== null ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm text-foreground">
            {run.step === "writing"
              ? "Création des lignes…"
              : run.total > 1
                ? `Lecture ${run.isPdf ? "du PDF" : "de la photo"} ${run.position} sur ${run.total}… Un original demande jusqu’à trois minutes.`
                : run.isPdf
                  ? "Lecture du PDF… Elle demande jusqu’à trois minutes."
                  : "Lecture de la photo… Elle demande jusqu’à trois minutes."}
          </p>
          {run.step === "reading" ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => reading.current?.abort()}>
              Arrêter
            </Button>
          ) : null}
        </div>
      ) : null}
      {run === null && !choosing ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {ready ? (
            <>
              {`L’IA lit ${several ? (hasPdf ? "chaque original" : "chaque photo") : (allPdf ? "le PDF" : "la photo")} et propose des lignes en brouillon${lines.length > 0 && !replaceable ? ", ajoutées à la suite des lignes existantes" : ""}. Elle ne valide rien : chaque ligne se relit face à l’original.`}
              {heavyFiles.length > 0
                ? ` ${plural(heavyFiles.length, "original dépasse", "originaux dépassent")} ${MAX_ANALYSIS_MB} Mo et ${heavyFiles.length > 1 ? "seront ignorés" : "sera ignoré"}.`
                : ""}
            </>
          ) : (
            <>
              {availability.message}{" "}
              <Link href={PROFILE_HREF} className="underline underline-offset-2">
                Ouvrir Mon profil
              </Link>
            </>
          )}
        </p>
      ) : null}
      {choosing ? (
        <Alert variant="warning">
          <AlertDescription>
            <p>
              {lines.length > 1
                ? `La demande compte ${lines.length} lignes en brouillon. Les lignes lues sur ${several ? (hasPdf ? "les originaux" : "les photos") : (allPdf ? "le PDF" : "la photo")} peuvent s’ajouter à la suite, ou les remplacer avec ce qui y a été saisi : articles, fournisseurs, corrections.`
                : `La demande compte une ligne en brouillon. Les lignes lues sur ${several ? (hasPdf ? "les originaux" : "les photos") : (allPdf ? "le PDF" : "la photo")} peuvent s’ajouter à la suite, ou la remplacer avec ce qui y a été saisi : article, fournisseur, corrections.`}
            </p>
            {heavyFiles.length > 0 ? (
              <p className="mt-1">
                {`${plural(heavyFiles.length, "original dépasse", "originaux dépassent")} ${MAX_ANALYSIS_MB} Mo et ${heavyFiles.length > 1 ? "seront ignorés" : "sera ignoré"} pendant cette lecture.`}
              </p>
            ) : null}
            <div className="mt-2 flex flex-wrap gap-2">
              <Button type="button" size="sm" autoFocus onClick={() => void start("add")}>
                Ajouter à la suite
              </Button>
              {/* A change still on its way, or refused, would be refused again after the whole reading. */}
              <Button type="button" variant="danger" size="sm" disabled={editor.lineChanges.size > 0} onClick={() => void start("replace")}>
                {lines.length > 1 ? `Remplacer les ${lines.length} lignes` : "Remplacer la ligne"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setChoosing(false);
                  setRefocus(true);
                }}
              >
                Annuler
              </Button>
            </div>
            {editor.lineChanges.size > 0 ? (
              <p className="mt-2">
                Une modification de ligne n’est pas enregistrée : le remplacement attend qu’elle le soit, ou qu’elle soit
                abandonnée.
              </p>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
      {notice ? (
        <p role="status" className="text-sm text-foreground">
          {notice}
        </p>
      ) : null}
      {error ? (
        <Alert variant="danger">
          <AlertDescription>
            <p>{error.message}</p>
            {error.profile ? (
              <Link href={PROFILE_HREF} className="mt-1 inline-block underline underline-offset-2">
                Ouvrir Mon profil
              </Link>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

function OriginalFile({
  editor,
  file,
  position,
  count,
  enlarged,
  onEnlargedChange,
  onError,
  onWorkbookImported,
}: Readonly<{
  editor: MaterialRequestEditorApi;
  file: MaterialRequestFile;
  position: number;
  count: number;
  enlarged: boolean;
  onEnlargedChange: (open: boolean) => void;
  onError: (message: string | null) => void;
  onWorkbookImported: () => void;
}>) {
  const { canWrite, projectId, requestId } = editor;
  const isPdf = isMaterialRequestPdf(file);
  const isWorkbook = isMaterialRequestWorkbook(file);
  const isImage = !isPdf && !isWorkbook;
  const photo = usePhotoUrl(projectId, requestId, isWorkbook ? null : file.id);
  const pdfSource = useMemo(
    () => isPdf && photo.url ? createOriginalPdfSource(photo.url) : null,
    [isPdf, photo.url],
  );
  const downloadUrl = materialRequestFileUrl(projectId, requestId, file.id);
  const alt = `${isPdf ? "PDF" : "Photo"} ${position} de la demande : ${file.file_name}`;

  const rotate = async (direction: 1 | -1) => {
    const result = await editor.rotateFile(file.id, quarterTurn(file.rotation, direction));
    onError(result.ok ? null : result.message);
  };

  return (
    <div className="space-y-2">
      {isWorkbook ? (
        <div className="flex items-center gap-4 rounded-control border border-border bg-surface-subtle p-4">
          <FileSpreadsheet aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
          <p className="min-w-0 break-words text-sm font-medium">{file.file_name}</p>
        </div>
      ) : photo.url ? (
        pdfSource ? (
          <MaterialRequestPdfViewer acquire={pdfSource} name={file.file_name} downloadUrl={downloadUrl} />
        ) : (
          <PhotoFrame url={photo.url} alt={alt} rotation={file.rotation} />
        )
      ) : photo.error ? (
        <div role="alert" className="rounded-control border border-danger-border bg-danger-subtle px-4 py-6 text-center text-sm text-danger">
          <p>{photo.error}</p>
          <Button type="button" variant="outline" size="sm" className="mt-2" onClick={photo.retry}>
            Réessayer
          </Button>
        </div>
      ) : (
        <p role="status" className="aspect-square w-full rounded-control border border-border bg-surface-subtle p-4 text-sm text-muted-foreground">
          {isPdf ? `Ouverture du PDF ${count > 1 ? `${position} ` : ""}…` : `Ouverture de la photo ${count > 1 ? `${position} ` : ""}…`}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {canWrite && isWorkbook && (
          <MaterialRequestWorkbookImport editor={editor} file={file} onImported={onWorkbookImported} />
        )}
        {canWrite && isImage ? (
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => void rotate(-1)}>
              <RotateCcw aria-hidden="true" />
              Tourner à gauche
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => void rotate(1)}>
              <RotateCw aria-hidden="true" />
              Tourner à droite
            </Button>
          </>
        ) : null}
        {isWorkbook ? null : (
          <Button type="button" variant="outline" size="sm" disabled={!photo.url} onClick={() => onEnlargedChange(true)}>
            <Maximize2 aria-hidden="true" />
            Agrandir
          </Button>
        )}
        {!isImage ? (
          <a
            href={downloadUrl}
            download={file.file_name}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <Download aria-hidden="true" />
            Télécharger
          </a>
        ) : null}
        {canWrite ? (
          <ConfirmButton
            label={isImage ? "Retirer la photo" : "Retirer le document"}
            confirmLabel={isImage ? "Confirmer le retrait de la photo" : "Confirmer le retrait du document"}
            confirmText="Retirer ?"
            onConfirm={async () => {
              const result = await editor.removeFile(file.id);
              onError(result.ok ? null : result.message);
            }}
          >
            <Trash2 aria-hidden="true" />
            Retirer
          </ConfirmButton>
        ) : null}
      </div>
      {isWorkbook ? null : <Dialog open={enlarged && Boolean(photo.url)} onOpenChange={onEnlargedChange}>
        <DialogContent size="full" className="items-center">
          <DialogHeader className="self-stretch">
            <DialogTitle>{file.file_name}</DialogTitle>
            <DialogDescription>
              {isPdf ? `PDF ${position} sur ${count}, tel que reçu.` : `Photo ${position} sur ${count}, telle que reçue.`}
            </DialogDescription>
          </DialogHeader>
          {photo.url ? (
            pdfSource ? (
              <MaterialRequestPdfViewer acquire={pdfSource} name={file.file_name} downloadUrl={downloadUrl} className="h-[78dvh] w-full" />
            ) : (
              <div className="w-[min(65dvh,100%)]">
                <PlanViewport label={alt}>
                  <PhotoFrame url={photo.url} alt={alt} rotation={file.rotation} />
                </PlanViewport>
              </div>
            )
          ) : null}
        </DialogContent>
      </Dialog>}
    </div>
  );
}

/** The source and its local proposals are kept together until the operator explicitly submits. */
function SourceText({ editor }: Readonly<{ editor: MaterialRequestEditorApi }>) {
  const toast = useToast();
  const textId = useId();
  const { data, canWrite } = editor;
  const sourceText = data.request.source_text;
  const lines = data.lines;
  const [draft, setDraft] = useState<string | null>(null);
  const [dismissedText, setDismissedText] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [savedDraft, setSavedDraft] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [writeUnconfirmed, setWriteUnconfirmed] = useState(false);
  const [canSuggest, setCanSuggest] = useState(false);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [overflow, setOverflow] = useState<{ count: number; created: number } | null>(null);
  const [savedOverLines, setSavedOverLines] = useState(false);
  const [refocus, setRefocus] = useState(false);
  const splitButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!refocus) return;
    setRefocus(false);
    splitButton.current?.focus();
  }, [refocus]);

  const kept = lines.filter((line) => line.status !== "draft" || line.price_quote_id !== null).length;
  const replaceable = lines.length > 0 && kept === 0;
  const appendCapacity = MATERIAL_REQUEST_MAX_LINES - lines.length;
  const previewText = canWrite ? (draft !== null && draft !== dismissedText ? draft : preview) : null;

  const checkAi = Boolean(previewText) && data.photoAnalysis?.status === "available";
  const offer = useProfileKeyCeiling("shortQuestion", checkAi);
  useEffect(() => {
    if (!checkAi) return;
    let active = true;
    void readMaterialRequestTextAiAvailability(editor.projectId).then((available) => {
      if (active) setCanSuggest(available);
    }).catch(() => {
      if (active) setCanSuggest(false);
    });
    return () => { active = false; };
  }, [checkAi, editor.projectId]);

  async function submit(rows?: MaterialRequestLineInput[], omitted = 0, replace = false) {
    if (!canWrite || writing.current || (rows && writeUnconfirmed) || (replace && !replaceable)) return;
    writing.current = true;
    setBusy(true);
    setError(null);
    try {
      if (draft !== null && draft !== savedDraft) {
        const saved = await editor.updateRequest({ source_text: draft.trim() ? draft : null });
        if (!saved.ok) {
          setError(saved.message);
          return;
        }
        setSavedDraft(draft);
        setSavedOverLines(lines.length > 0 && Boolean(draft.trim()));
      }
      if (!rows) {
        setDraft(null);
        return;
      }
      const result = replace ? await editor.replaceLines(rows) : await editor.addLines(rows);
      if (replace) {
        setReplacing(false);
        setRefocus(true);
      }
      if (!result.ok) {
        setWriteUnconfirmed(Boolean(result.writeUnconfirmed));
        setError(result.writeUnconfirmed
          ? "L’ajout n’a pas pu être confirmé. Vérifiez les lignes de la demande avant un nouvel envoi."
          : result.message);
        return;
      }
      setDraft(null);
      setPreview(null);
      setSavedOverLines(false);
      setOverflow(omitted > 0 ? { count: omitted, created: rows.length } : null);
      const doubtful = rows.filter((line) => line.quantity_doubtful).length;
      toast.success({
        title: plural(rows.length, "ligne créée", "lignes créées") + " en brouillon",
        description: doubtful > 0
          ? "Relisez les quantités signalées sur l’original."
          : "Relisez chaque ligne avant de valider.",
      });
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="min-w-0 space-y-4">
      <h3 className="text-sm font-semibold text-foreground">Message reçu</h3>
      {draft !== null ? (
        <>
          <label htmlFor={textId} className="sr-only">Message reçu, tel quel</label>
          <Textarea id={textId} className="min-h-32 px-4 py-2 text-sm" value={draft}
            maxLength={MATERIAL_REQUEST_SOURCE_TEXT_MAX} disabled={busy}
            placeholder="Collez ici le SMS ou le message du technicien, sans le corriger."
            onChange={(event) => setDraft(event.currentTarget.value)} />
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" loading={busy} onClick={() => void submit()}>
              Enregistrer le message
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
              Annuler
            </Button>
          </div>
        </>
      ) : sourceText ? (
        <p tabIndex={0} role="group" aria-label="Texte du message reçu"
          className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-control border border-border bg-surface-subtle px-4 py-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          {sourceText}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">Pas de message collé.</p>
      )}
      {canWrite && draft === null ? (
        <div className="flex flex-wrap gap-2">
          {sourceText && lines.length === 0 && !preview ? (
            <Button ref={splitButton} type="button" size="sm" disabled={busy}
              onClick={() => { setError(null); setPreview(sourceText); }}>
              <Scissors aria-hidden="true" />
              Découper le texte en lignes
            </Button>
          ) : null}
          {sourceText && replaceable && !preview && !replacing ? (
            <Button ref={splitButton} type="button" variant="outline" size="sm" disabled={busy}
              onClick={() => {
                setError(null);
                setReplacing(true);
              }}>
              <Scissors aria-hidden="true" />
              Redécouper le message
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => {
            setPreview(null);
            setReplacing(false);
            setSavedDraft(null);
            setSavedOverLines(false);
            setDismissedText(null);
            setError(null);
            setDraft(sourceText ?? "");
          }}>
            {sourceText ? "Modifier le message" : "Coller un message"}
          </Button>
        </div>
      ) : null}
      {draft !== null && draft.trim() && draft === dismissedText ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setDismissedText(null)}>Revoir les lignes proposées</Button>
      ) : null}
      {replacing && sourceText ? (
        <Alert variant="warning">
          <AlertDescription>
            <p>Les lignes en brouillon seront remplacées avec leurs articles, fournisseurs et corrections.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="danger" loading={busy} disabled={!replaceable || writeUnconfirmed}
                onClick={() => {
                  const parsed = splitSourceText(sourceText);
                  if (parsed.length) void submit(parsed.slice(0, MATERIAL_REQUEST_MAX_LINES),
                    Math.max(0, parsed.length - MATERIAL_REQUEST_MAX_LINES), true);
                }}>
                {lines.length > 1 ? "Remplacer les " + lines.length + " lignes" : "Remplacer la ligne"}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy}
                onClick={() => { setReplacing(false); setRefocus(true); }}>Annuler</Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}
      {previewText?.trim() ? (
        <MaterialRequestPastePreview
          text={previewText}
          limit={appendCapacity}
          busy={busy}
          canConfirm={!writeUnconfirmed}
          confirmLabel={draft !== null && draft !== savedDraft ? "Enregistrer le message et ajouter les lignes" : "Ajouter les lignes"}
          onConfirm={(rows, omitted) => void submit(rows, omitted)}
          onCancel={() => {
            if (draft !== null) setDismissedText(draft);
            else { setPreview(null); setRefocus(true); }
          }}
          suggestionNotice={offer?.notice}
          suggest={checkAi && canSuggest
            ? (texts) => suggestMaterialRequestText({ projectId: editor.projectId, texts, ...(offer && { offerId: offer.offerId }) })
            : undefined}
        />
      ) : null}
      {canWrite && draft === null && savedOverLines && !preview && !replacing ? (
        <p role="status" className="text-sm text-foreground">
          {replaceable
            ? "Message enregistré. Les lignes ne suivent pas d’elles-mêmes : redécoupez le message pour les remplacer."
            : "Message enregistré. Les lignes existantes sont conservées dans le tableau."}
        </p>
      ) : null}
      {overflow ? (
        <Alert variant="warning">
          <AlertDescription>
            <p>
              {overflow.count + overflow.created} lignes lues dans ce message, {overflow.created} créées en brouillon : une demande en
              compte {MATERIAL_REQUEST_MAX_LINES} au plus.{" "}
              {overflow.count > 1 ? "Les " + overflow.count + " dernières sont à reprendre à la main" : "La dernière est à reprendre à la main"}
              , à partir du message qui reste affiché ci-dessus.
            </p>
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => setOverflow(null)}>Compris</Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {error ? <Alert variant="danger"><AlertDescription>{error}</AlertDescription></Alert> : null}
    </div>
  );
}

export function MaterialRequestOriginalDialog({ editor }: Readonly<{ editor: MaterialRequestEditorApi }>) {
  // Keep the first view and any ongoing edits across closes, without fetching a private file before the first open.
  const [open, setOpen] = useState<boolean>();
  return (
    <Dialog open={open === true} onOpenChange={setOpen}>
      <DialogTrigger render={<Button type="button" variant="ghost" size="sm" />}>
        Voir l’original
      </DialogTrigger>
      <DialogContent size="xl" keepMounted>
        <DialogHeader>
          <DialogTitle>Original de la demande</DialogTitle>
          <DialogDescription className="sr-only">Message et fichiers reçus du technicien.</DialogDescription>
        </DialogHeader>
        <div className={editor.data.files.length ? "grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]" : "grid gap-6"}>
          {open ? <SourceText editor={editor} /> : null}
          {open !== undefined ? <OriginalFiles editor={editor} onWorkbookImported={() => setOpen(false)} /> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
