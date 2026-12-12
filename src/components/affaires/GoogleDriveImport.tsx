"use client";
import Link from "next/link";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { openGooglePicker } from "./google-picker";

import { useEffect, useRef, useState } from "react";
import { ArrowLeftIcon, ArrowRightIcon, ExternalLinkIcon, FileTextIcon, FolderIcon, FolderOpenIcon, HardDriveIcon, Link2Icon, RefreshCwIcon, SearchIcon, ShieldCheckIcon, UsersIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { DRIVE_FOLDER_MIME, DRIVE_MAX_FILES, DRIVE_OAUTH_OUTCOMES, DRIVE_OAUTH_START_PATH, driveFilePreviewMime, driveFileReadRejection, driveFileRejection, isDrivePdfExport,
  type DriveFile, type DriveLinkResult, type DriveListing, type DriveLocation, type DriveOAuthOutcome, type DriveState } from "@/lib/affaires/google-drive/contracts";

import { downloadBlob } from "@/lib/browser-download";
import { DriveRequestError, fetchGoogleDriveFile, GoogleDriveFilePreview } from "./GoogleDriveFilePreview";

import { plural } from "@/lib/text/plural";
import { formatFileSize } from "@/lib/file-validation";
import { driveReceipt, mergeChoices, rememberDriveSelection, takeDriveSelection, type DriveReceiptRow, type DriveChoice as Choice } from "./drive-selection";
import { DriveLinkReceipt } from "./DriveLinkReceipt";

async function responseData<T>(response: Response): Promise<T> {
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.ok) throw new DriveRequestError(payload?.error?.message ?? "Google Drive est indisponible. Réessayez.", response.status);
  return payload.data as T;
}
const OPEN_EVENT = "affaire-open-google-drive-import";
const LAST_ACCOUNT_KEY = "mergeone.google-drive.last-connection";
const ROOT: DriveLocation = { kind: "folder", folderId: "root" };
// Per-viewer convenience only: the accounts themselves are kept on the server.
function rememberedConnection() { try { return window.localStorage.getItem(LAST_ACCOUNT_KEY); } catch { return null; } }
function rememberConnection(id: string) { try { window.localStorage.setItem(LAST_ACCOUNT_KEY, id); } catch { /* storage unavailable */ } }
function folderTarget(file: DriveFile) {
  if (file.mimeType === DRIVE_FOLDER_MIME) return file.id;
  return file.shortcutDetails?.targetMimeType === DRIVE_FOLDER_MIME ? file.shortcutDetails.targetId : null;
}
function locationTitle(listing: DriveListing) {
  return listing.location.kind === "shared_with_me" ? "Partagés avec moi" : listing.location.kind === "shared_drives" ? "Drives partagés"
    : listing.location.folderId === "root" ? "Mon Drive" : listing.folder?.name ?? "Dossier";
}
async function fetchDriveState(endpoint: string, signal?: AbortSignal) {
  return responseData<DriveState>(await fetch(endpoint, { signal, cache: "no-store" }));
}
async function listDrive(endpoint: string, account: string, location: DriveLocation, pageToken?: string, signal?: AbortSignal) {
  return (await responseData<{ listing: DriveListing }>(await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
    signal, body: JSON.stringify({ action: "list", connectionId: account, location, ...(pageToken ? { pageToken } : {}) }) }))).listing;
}
type OpenRequest = { projectId: string; host?: string };
/**
 * Opens the affaire's mounted Drive dialog from another surface, which may unmount once links arrive. An affaire can
 * mount two (its dossier and its documents drawer): `host` names the one to open; without it, the first one opens.
 */
export function openGoogleDriveImport(projectId: string, host?: string) {
  document.dispatchEvent(new CustomEvent<OpenRequest>(OPEN_EVENT, { detail: { projectId, host }, cancelable: true }));
}
export function GoogleDriveImport({ projectId, onUploadComplete, onRefresh, showTrigger = true, fallbackFocus, host, onPickerOpenChange, onViewDocuments }: {
  onPickerOpenChange?: (open: boolean) => void;
  onViewDocuments?: () => void;
  projectId: string; onUploadComplete: (uploadId: string) => void; onRefresh?: () => void; showTrigger?: boolean;
  /** The name `openGoogleDriveImport` opens this dialog by, when the affaire mounts another one. */
  host?: string;
  /** Receives focus on close when the control that opened the dialog left the page meanwhile. */
  fallbackFocus?: React.RefObject<HTMLElement | null>;
}) {
  const endpoint = `/api/affaires/${projectId}/intake/google-drive`;
  const [open, setOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerButton = useRef<HTMLButtonElement>(null);
  const focusPicker = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  const selectionHeading = useRef<HTMLElement>(null);
  const [excluded, setExcluded] = useState<string[]>([]);
  useEffect(() => {
    if (!pickerOpen || !onPickerOpenChange) return;
    onPickerOpenChange(true);
    return () => onPickerOpenChange(false);
  }, [pickerOpen, onPickerOpenChange]);
  const [preview, setPreview] = useState<{ file: DriveFile; endpoint: string }>();
  const opener = useRef<HTMLElement | null>(null);
  function openDialog() { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setOpen(true); }
  useEffect(() => {
    const openFor = (event: Event) => {
      const request = (event as CustomEvent<OpenRequest>).detail;
      // One dialog per request: the one it names, else the first to hear it.
      if (event.defaultPrevented || request?.projectId !== projectId || (request.host !== undefined && request.host !== host)) return;
      event.preventDefault();
      openDialog();
    };
    document.addEventListener(OPEN_EVENT, openFor);
    return () => document.removeEventListener(OPEN_EVENT, openFor);
  }, [projectId, host]);
  const [state, setState] = useState<DriveState>();
  const [connectionId, setConnectionId] = useState<string>();
  const [listing, setListing] = useState<DriveListing>();
  const [trail, setTrail] = useState<DriveFile[]>([]);
  const [selected, setSelected] = useState<Choice[]>([]);
  const [folderSelections, setFolderSelections] = useState<Record<string, { ids: string[]; complete: boolean }>>({});
  const [manualIds, setManualIds] = useState<string[]>([]);
  const [results, setResults] = useState<DriveReceiptRow[]>([]);
  const [search, setSearch] = useState("");
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (busy || pickerOpen || !focusPicker.current) return;
    focusPicker.current = false;
    pickerButton.current?.focus();
  }, [busy, pickerOpen]);
  const [loadingFolder, setLoadingFolder] = useState(false);
  const folderHeading = useRef<HTMLHeadingElement>(null);
  const controller = useRef<AbortController | undefined>(undefined);
  const generation = useRef(0);
  const runs = useRef(0);
  const mounted = useRef(true);
  const returned = useRef<{ outcome: DriveOAuthOutcome; connectionId: string | null } | null>(null);
  const completedUploads = useRef(new Set<string>());
  const linksChanged = useRef(false);
  useEffect(() => {
    mounted.current = true;
    // Back from Google: reopen on the account just added, then clean the address bar.
    const parameters = new URLSearchParams(window.location.search);
    const outcome = parameters.get("drive");
    if (outcome && Object.hasOwn(DRIVE_OAUTH_OUTCOMES, outcome)) {
      returned.current = { outcome: outcome as DriveOAuthOutcome, connectionId: parameters.get("driveConnection") };
      parameters.delete("drive"); parameters.delete("driveConnection");
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${parameters.toString() ? `?${parameters}` : ""}${window.location.hash}`);
      openDialog();
    }
    return () => { mounted.current = false; controller.current?.abort(); };
  }, []);
  useEffect(() => { folderHeading.current?.focus(); }, [listing?.folder?.id, listing?.location.kind]);
  const connectUrl = () => {
    const view = new URLSearchParams(window.location.search).get("view");
    const suffix = view && ["dossier", "documents", "overview"].includes(view) ? `?view=${view}` : "";
    return `${DRIVE_OAUTH_START_PATH}?returnTo=${encodeURIComponent(window.location.pathname + suffix)}`;
  };
  const loadState = (signal?: AbortSignal) => fetchDriveState(endpoint, signal);
  const list = (account: string, location: DriveLocation, pageToken?: string, signal?: AbortSignal) =>
    listDrive(endpoint, account, location, pageToken, signal);
  async function loadLocation(location: DriveLocation, append = false, account = connectionId) {
    if (!account) return;
    const actionGeneration = generation.current;
    const abort = controller.current;
    setLoadingFolder(true);
    try {
      const data = await list(account, location, append ? listing?.nextPageToken : undefined, abort?.signal);
      if (!mounted.current || abort?.signal.aborted || actionGeneration !== generation.current) return;
      setListing((prior) => append && prior ? { ...data, files: [...prior.files, ...data.files] } : data);
      if (!append) {
        setSearch("");
        const folder = data.folder;
        setTrail((prior) => {
          if (!folder || location.kind !== "folder" || location.folderId === "root") return [];
          const index = prior.findIndex((item) => item.id === folder.id);
          return index >= 0 ? prior.slice(0, index + 1) : [...prior, folder];
        });
      }
    } finally { if (mounted.current && actionGeneration === generation.current) setLoadingFolder(false); }
  }
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    controller.current = abort;
    const back = returned.current;
    returned.current = null;
    if (back) (back.outcome === "connected" ? setNotice : setMessage)(DRIVE_OAUTH_OUTCOMES[back.outcome]);
    // Closing the dialog supersedes the first listing.
    const initial = generation.current;
    const current = () => !abort.signal.aborted && initial === generation.current;
    void fetchDriveState(endpoint, abort.signal).then(async (data) => {
      if (!current()) return;
      setState(data);
      if (back) {
        const restored = takeDriveSelection(projectId, data, back.outcome === "connected" ? back.connectionId : null);
        if (restored.length) {
          setSelected(restored);
          setManualIds(restored.map(entry => entry.file.id));
          setNotice("Sélection retrouvée. Vérifiez les fichiers puis confirmez la liaison.");
        }
      }
      const ids = data.connections.map((connection) => connection.id);
      const linkedAccount = data.folder?.connectionId && ids.includes(data.folder.connectionId) ? data.folder.connectionId : null;
      const account = [back?.connectionId, linkedAccount, rememberedConnection(), ids[0]].find((id): id is string => Boolean(id && ids.includes(id)));
      if (!data.enabled || !account) return;
      setConnectionId(account); rememberConnection(account);
      if (data.pickerRead || data.connections.find(c => c.id === account)?.status !== "active") return;
      // Straight back to the affaire's Drive folder; My Drive when it is not reachable from this account.
      const start: DriveLocation = data.folder && !back?.connectionId ? { kind: "folder", folderId: data.folder.folderId } : ROOT;
      setLoadingFolder(true);
      try {
        const first = await listDrive(endpoint, account, start, undefined, abort.signal).catch(async (error: Error) => {
          if (start === ROOT || !current() || (error instanceof DriveRequestError && error.status === 401)) throw error;
          setMessage(`Dossier de l'affaire inaccessible avec ce compte : ${error.message}`);
          return listDrive(endpoint, account, ROOT, undefined, abort.signal);
        });
        if (current()) setListing(first);
      } finally { if (current()) setLoadingFolder(false); }
    }).catch(async (error: Error) => {
      if (!current()) return;
      setMessage(error.message);
      if (error instanceof DriveRequestError && error.status === 401) {
        const latest = await fetchDriveState(endpoint, abort.signal).catch(() => null);
        if (current() && latest) setState(latest);
      }
    });
    return () => abort.abort();
  }, [endpoint, open, projectId]);
  function close() {
    if (busy || pickerOpen) return;
    generation.current++;
    controller.current?.abort();
    setState(undefined); setConnectionId(undefined); setExcluded([]); setSearch(""); setLoadingFolder(false);
    setOpen(false); setPreview(undefined); setListing(undefined); setSelected([]); setFolderSelections({}); setManualIds([]); setResults([]); setTrail([]); setMessage(""); setNotice("");
    const uploadId = [...completedUploads.current].at(-1);
    const changed = linksChanged.current || Boolean(uploadId);
    completedUploads.current.clear();
    linksChanged.current = false;
    if (changed) wakeAnalysisProgress();
    if (uploadId) onUploadComplete(uploadId);
    else if (changed) onRefresh?.();
  }
  async function run(action: () => Promise<void>) {
    // Ignore errors from a superseded request.
    const current = ++runs.current;
    setBusy(true); setMessage(""); setNotice(""); controller.current = new AbortController();
    try { await action(); }
    catch (error) {
      if (!mounted.current || current !== runs.current) return;
      setMessage(error instanceof DriveRequestError ? error.message : error instanceof TypeError ? "Connexion interrompue. Réessayez." : error instanceof Error ? error.message : "Action interrompue.");
      if (error instanceof DriveRequestError && error.status === 401) await refreshState().catch(() => undefined);
    }
    finally { if (mounted.current && current === runs.current) setBusy(false); }
  }
  function openFile(file: DriveFile) {
    if (!connectionId) return;
    const fileEndpoint = `${endpoint}/files/${encodeURIComponent(file.id)}?connectionId=${encodeURIComponent(connectionId)}`;
    if (driveFilePreviewMime(file)) {
      setPreview({ file, endpoint: fileEndpoint });
      return;
    }
    void run(async () => {
      const signal = controller.current?.signal;
      const { blob, name } = await fetchGoogleDriveFile(fileEndpoint, signal);
      if (mounted.current && !signal?.aborted) downloadBlob(blob, name);
    });
  }
  async function post<T>(body: Record<string, unknown>) {
    return responseData<T>(await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
      signal: controller.current?.signal, body: JSON.stringify(body) }));
  }
  async function refreshState() {
    const data = await loadState(controller.current?.signal);
    if (mounted.current) setState(data);
    return data;
  }
  async function pickFiles() {
    if (!connectionId) return;
    const signal = controller.current?.signal;
    const setup = await post<{ accessToken: string; apiKey: string; projectNumber: string }>({ action: "picker_read", connectionId });
    // Google inserts its own dialog in the page and needs to receive focus. Ours is in the top layer, above anything
    // the page holds: it leaves the page usable and steps out of sight until Google's closes.
    setPickerOpen(true);
    const files = await openGooglePicker({ ...setup, signal }).finally(() => {
      if (mounted.current) {
        setPickerOpen(false);
        focusPicker.current = true;
      }
    });
    if (!mounted.current || signal?.aborted || files.length === 0) return;
    const skipped: string[] = [];
    const choices: Choice[] = [];
    for (const file of files) {
      if (linkedIds.has(file.id)) continue;
      if (file.mimeType?.startsWith("application/vnd.google-apps.")) {
        const reason = driveFileRejection({ ...file, mimeType: file.mimeType });
        skipped.push(`${file.name} · ${reason}`);
      } else choices.push({ file: { id: file.id, name: file.name } });
    }
    setExcluded(skipped);
    const merged = mergeChoices(selected, choices);
    if (!choices.length && !skipped.length) setNotice("Les fichiers choisis sont déjà liés à cette affaire.");
    else if (merged.length === selected.length && !skipped.length) setNotice("Ces fichiers sont déjà dans la sélection.");
    setSelected(merged);
  }
  async function linkFolder() {
    if (!connectionId || listing?.location.kind !== "folder" || !listing.folder) return;
    await post({ action: "link_folder", connectionId, folderId: listing.folder.id });
    await refreshState();
    setNotice(`« ${listing.folder.name} » s’ouvrira à votre retour. Sélectionnez les fichiers à lier à l’affaire.`);
  }
  async function unlinkFolder() {
    await post({ action: "unlink_folder" });
    await refreshState();
    setNotice("Dossier Drive délié. Les fichiers déjà liés restent dans l'affaire.");
  }
  async function linkSelection() {
    const files = selected;
    if (!connectionId || !selectionValid || account?.status !== "active") return;
    const abort = controller.current;
    const current = generation.current;
    let fresh: DriveLinkResult[] = [];
    try {
      const data = await post<{ results: DriveLinkResult[]; uploads: string[] }>({ action: "link_files", connectionId,
        files: files.map(({ file, folder }) => ({ id: file.id, ...(folder ? { folderId: folder.id } : {}) })) });
      fresh = data.results;
      data.uploads.forEach((uploadId) => completedUploads.current.add(uploadId));
      if (fresh.some((result) => result.status === "linked")) linksChanged.current = true;
    } catch (error) {
      if (abort?.signal.aborted || current !== generation.current) return;
      // A server or transport interruption is inconclusive until the dossier is read again.
      if (error instanceof DriveRequestError && error.status >= 400 && error.status < 500) {
        fresh = files.map(({ file }) => ({ fileId: file.id, name: file.name, status: "failed",
          retryable: [401, 408, 429].includes(error.status), message: error.message }));
      }
    }
    const latest = await refreshState().catch(() => undefined);
    if (!mounted.current || abort?.signal.aborted || current !== generation.current) return;
    const receipt = driveReceipt(results, files, fresh, latest);
    if (receipt.some(result => result.status !== "failed")) linksChanged.current = true;
    setResults(receipt);
    content.current?.scrollTo?.(0, 0);
    setSelected(files.filter(({ file }) => receipt.some(result =>
      result.fileId === file.id && result.status === "failed" && result.retryable !== false)));
    setFolderSelections({}); setManualIds([]);
  }
  const account = state?.connections.find((connection) => connection.id === connectionId);
  const linkedIds = new Set(state?.links.filter((link) => link.source.connectionAvailable).map((link) => link.source.fileId));
  // Links whose Google account was removed: choosing them again attaches them to this account.
  const orphanIds = new Set(state?.links.filter((link) => !link.source.connectionAvailable).map((link) => link.source.fileId));
  const selectionValid = selected.length > 0 && selected.length <= DRIVE_MAX_FILES;
  const filter = search.trim().toLocaleLowerCase("fr");
  const visible = listing?.files.filter(file => file.name.toLocaleLowerCase("fr").includes(filter)) ?? [];
  const folderCount = visible.filter(file => folderTarget(file)).length;
  const fileCount = visible.length - folderCount;
  const visibleChoices = visible.filter(file => !folderTarget(file) && !driveFileRejection(file) && !linkedIds.has(file.id));
  const hasLinks = results.some(result => result.status === "linked" || result.status === "already_linked");
  const currentFolder = listing?.location.kind === "folder" && listing.location.folderId !== "root" ? listing.folder : undefined;
  const isAffaireFolder = Boolean(currentFolder && state?.folder?.folderId === currentFolder.id);
  function selectVisible() {
    const entries = visibleChoices.map(file => ({ file, folder: currentFolder && { id: currentFolder.id, name: currentFolder.name } }));
    const merged = mergeChoices(selected, entries);
    setSelected(merged);
    setManualIds([...new Set([...manualIds, ...entries.map(entry => entry.file.id)])]);
    updateGroups(merged);
    setNotice(`${plural(merged.length - selected.length, "fichier ajouté", "fichiers ajoutés")} parmi les fichiers affichés. Les sous-dossiers sont exclus.`);
  }
  function updateGroups(next: Choice[]) {
    const ids = new Set(next.map(item => item.file.id));
    setFolderSelections(prior => Object.fromEntries(Object.entries(prior).map(([id, group]) =>
      [id, { ...group, complete: group.ids.every(fileId => ids.has(fileId)) }])));
  }
  function removeChoice(id: string) {
    const next = selected.filter(item => item.file.id !== id);
    setSelected(next);
    setManualIds(prior => prior.filter(fileId => fileId !== id));
    updateGroups(next);
  }
  function toggle(file: DriveFile) {
    if (selected.some(item => item.file.id === file.id)) return removeChoice(file.id);
    const next = [...selected, { file, folder: currentFolder && { id: currentFolder.id, name: currentFolder.name } }];
    setSelected(next);
    setManualIds(prior => [...prior, file.id]);
    updateGroups(next);
  }
  async function selectFolder(folderId: string, name: string) {
    if (!connectionId || filter) return;
    const previous = folderSelections[folderId];
    if (previous?.complete) {
      const retained = new Set([...manualIds, ...Object.entries(folderSelections).filter(([id]) => id !== folderId).flatMap(([, group]) => group.ids)]);
      const next = selected.filter(({ file }) => !previous.ids.includes(file.id) || retained.has(file.id));
      setSelected(next);
      const ids = new Set(next.map((item) => item.file.id));
      setFolderSelections((prior) => Object.fromEntries(Object.entries(prior).filter(([id]) => id !== folderId)
        .map(([id, group]) => [id, { ...group, complete: group.ids.every((fileId) => ids.has(fileId)) }])));
      setExcluded([]);
      setNotice(`Sélection du dossier « ${name} » retirée.`);
      return;
    }
    const pending = [folderId];
    const visited = new Set<string>();
    const found = new Map<string, Choice>();
    const skipped: string[] = [];
    let pages = 0;
    while (pending.length) {
      const id = pending.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      let pageToken: string | undefined;
      const tokens = new Set<string>();
      do {
        if (++pages > 1000) throw new Error("Ce dossier est trop volumineux pour être parcouru en une fois. Sélectionnez ses sous-dossiers séparément.");
        const page = await list(connectionId, { kind: "folder", folderId: id }, pageToken, controller.current?.signal);
        for (const file of page.files) {
          const target = folderTarget(file);
          if (target) pending.push(target);
          else if (driveFileRejection(file)) skipped.push(`${file.name} · ${driveFileRejection(file)}`);
          else if (!linkedIds.has(file.id)) found.set(file.id, { file, folder: page.folder ? { id: page.folder.id, name: page.folder.name } : undefined });
        }
        pageToken = page.nextPageToken;
        if (pageToken && tokens.has(pageToken)) throw new Error("La pagination Drive a été interrompue. Réessayez.");
        if (pageToken) tokens.add(pageToken);
      } while (pageToken);
    }
    const merged = mergeChoices(selected, [...found.values()]);
    setSelected(merged);
    updateGroups(merged);
    if (found.size) setFolderSelections(prior => ({ ...prior, [folderId]: { ids: [...found.keys()], complete: true } }));
    setExcluded(skipped);
    const ignored = skipped.length;
    setNotice(`Dossier « ${name} » parcouru, sous-dossiers compris. ${plural(found.size, "fichier disponible", "fichiers disponibles")}.${ignored ? ` ${plural(ignored, "fichier ignoré", "fichiers ignorés")}.` : ""}`);
  }
  const navigation = (label: string, location: DriveLocation, icon: React.ReactNode, active: boolean) => <button type="button" className={`mt-1 flex w-full items-center gap-2 rounded-control px-4 py-2 text-left text-xs ${active ? "bg-primary/10 font-semibold text-primary" : "text-muted-foreground hover:bg-muted"}`} disabled={busy} onClick={() => void run(() => loadLocation(location))}>{icon}<span className="truncate">{label}</span></button>;
  return <>
    {showTrigger && <Button type="button" size="lg" className="mt-4 gap-2" onClick={openDialog}><HardDriveIcon size={16} aria-hidden="true" />Ajouter depuis Google Drive</Button>}
    <Dialog open={open} modal={!pickerOpen} onOpenChange={(value) => { if (!value) close(); }}>
      <DialogContent size="xl" showCloseButton={!busy} className="gap-0 overflow-hidden p-0 sm:p-0"
        style={pickerOpen ? { visibility: "hidden" } : undefined} overlayProps={{ style: pickerOpen ? { visibility: "hidden" } : undefined }} finalFocus={() => opener.current?.isConnected ? opener.current : fallbackFocus?.current ?? true}>
        <DialogHeader className="p-6 sm:p-6"><DialogTitle className="flex items-center gap-4"><HardDriveIcon className="text-primary" aria-hidden="true" />Ajouter depuis Google Drive</DialogTitle><DialogDescription>Choisissez les pièces à ajouter. Les originaux restent dans Drive.</DialogDescription></DialogHeader>
        <div ref={content} className="min-h-0 overflow-y-auto">
          {state && <p className="border-b border-border bg-surface-subtle px-6 py-4 text-xs text-muted-foreground">Destination : <strong className="text-foreground">{state.projectName}</strong></p>}
          {!state && !message && <p className="p-6">Chargement…</p>}
          {state && !state.enabled && <p role="status" className="p-6">Google Drive est indisponible sur cet environnement. Vous pouvez ajouter des fichiers depuis votre ordinateur.</p>}
          {state?.enabled && state.connections.length === 0 && (
            <div className="space-y-4 p-6">
              <p className="text-sm text-muted-foreground">
                {state.pickerRead
                  ? "Connectez un compte Google pour choisir les fichiers à lier à cette affaire. Google limitera son autorisation aux fichiers ouverts avec MergeOne."
                  : "Ajoutez un compte Google pour parcourir son Drive. Il reste enregistré pour vos prochaines visites. Google demandera la lecture seule de Drive."}
              </p>
              <a className={buttonVariants({ variant: "primary", size: "lg" })} href={connectUrl()}>
                Ajouter un compte Google
              </a>
            </div>
          )}
          {state?.enabled && state.connections.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-6 py-2 text-xs text-muted-foreground">
            <span className="break-all">Compte Google : {account?.email}</span>
            <Link className="text-primary underline" href="/dashboard/profile">Gérer mon compte Google</Link>
          </div>}
          {account?.status === "reconnect_required" && <div role="alert" className="mx-6 mt-4 rounded-control border border-warning/30 bg-warning-subtle p-4 text-sm">
            <p>L’accès Google de {account.email} a expiré ou a été révoqué.</p>
            <a className="font-medium text-primary underline" href={busy ? undefined : connectUrl()}
              onClick={() => rememberDriveSelection(projectId, account.id, Boolean(state?.pickerRead), selected)}>Reconnecter ce compte</a>
          </div>}
          {state?.folder && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-6 py-2 text-xs"><span className="flex items-center gap-2 text-muted-foreground"><Link2Icon size={14} aria-hidden="true" />Dossier Drive de l’affaire : <a href={state.folder.url} target="_blank" rel="noreferrer" className="font-medium text-primary underline">{state.folder.folderName}<ExternalLinkIcon className="ml-1 inline" size={12} aria-hidden="true" /></a></span>{state.enabled && <button type="button" className="text-primary underline" disabled={busy} onClick={() => void run(unlinkFolder)}>Oublier ce dossier</button>}</div>}
          {state?.pickerRead && account?.status === "active" && results.length === 0 && (
            <section aria-label="Sélection dans Google Drive" className="space-y-4 px-6 py-4">
              <Button ref={pickerButton} type="button" className="h-auto min-h-10 whitespace-normal py-2" variant="outline" disabled={busy} onClick={() => void run(pickFiles)}>
                <FolderOpenIcon size={16} aria-hidden="true" /> Choisir les fichiers dans Google Drive
              </Button>
              <p className="text-xs text-muted-foreground">Vous pouvez ajouter des fichiers en plusieurs fois. Pour un DPGF Google Sheets, exportez-le d’abord au format Excel (.xlsx).</p>
            </section>
          )}
          {listing && account?.status === "active" && results.length === 0 && <>
            <div className="grid sm:grid-cols-[200px_minmax(0,1fr)]">
              <aside className="border-b border-border bg-surface-subtle p-4 sm:border-r sm:border-b-0"><p className="mb-4 px-2 text-micro font-semibold uppercase tracking-wide text-muted-foreground">Google Drive</p>
                {state?.folder && navigation("Dossier de l’affaire", { kind: "folder", folderId: state.folder.folderId }, <Link2Icon size={15} aria-hidden="true" />, isAffaireFolder)}
                {navigation("Mon Drive", ROOT, <HardDriveIcon size={15} aria-hidden="true" />, listing.location.kind === "folder" && listing.location.folderId === "root")}
                {navigation("Partagés avec moi", { kind: "shared_with_me" }, <UsersIcon size={15} aria-hidden="true" />, listing.location.kind === "shared_with_me")}
                {navigation("Drives partagés", { kind: "shared_drives" }, <FolderIcon size={15} aria-hidden="true" />, listing.location.kind === "shared_drives")}
                {trail.map((folder) => <button key={folder.id} type="button" className={`mt-1 flex w-full items-center gap-2 rounded-control px-4 py-2 pl-6 text-left text-xs ${folder.id === listing.folder?.id ? "bg-primary/10 font-semibold text-primary" : "text-muted-foreground hover:bg-muted"}`} disabled={busy} onClick={() => void run(() => loadLocation({ kind: "folder", folderId: folder.id }))}><FolderOpenIcon size={15} aria-hidden="true" /><span className="truncate">{folder.name}</span></button>)}
              </aside>
              <div className="min-w-0 p-4"><div className="mb-4 flex flex-wrap items-center justify-between gap-2"><h3 ref={folderHeading} tabIndex={-1} className="text-sm font-semibold outline-none">Dossier ouvert : {locationTitle(listing)}</h3><div className="flex flex-wrap gap-2">{currentFolder?.parents?.[0] && <button type="button" className="inline-flex items-center gap-1 text-xs text-primary" disabled={busy} onClick={() => void run(() => loadLocation({ kind: "folder", folderId: currentFolder.parents![0] }))}><ArrowLeftIcon size={14} aria-hidden="true" />Retour au dossier parent</button>}<button type="button" className="inline-flex items-center gap-1 text-xs text-primary" disabled={busy} onClick={() => void run(() => loadLocation(listing.location))}><RefreshCwIcon size={14} aria-hidden="true" />Actualiser</button>{currentFolder && !filter && <button type="button" className="text-xs text-primary underline" disabled={busy} onClick={() => void run(() => selectFolder(currentFolder.id, currentFolder.name))}>{folderSelections[currentFolder.id]?.complete ? "Retirer ce dossier de la sélection" : "Sélectionner tout ce dossier"}</button>}{currentFolder && (isAffaireFolder ? <Badge variant="neutral">Dossier de l’affaire</Badge> : <button type="button" className="text-xs text-primary underline" disabled={busy} onClick={() => void run(linkFolder)}>Mémoriser ce dossier Drive</button>)}</div></div>
                <p role="status" className="mb-4 text-xs text-muted-foreground">{loadingFolder ? "Chargement du dossier…" : `Contenu affiché : ${folderCount} ${folderCount === 1 ? "dossier" : "dossiers"} · ${fileCount} ${fileCount === 1 ? "fichier" : "fichiers"}.`}</p>
                <p className="mb-4 text-xs text-muted-foreground">{filter ? "Le filtre porte sur les fichiers chargés. Effacez-le pour sélectionner un dossier entier." : "Cocher un dossier inclut ses sous-dossiers. Mémoriser un dossier enregistre seulement son emplacement."}</p>
                <label className="mb-4 flex items-center gap-2 rounded-control border border-border px-4 py-2 text-muted-foreground"><SearchIcon size={14} aria-hidden="true" /><input className="min-w-0 flex-1 bg-transparent text-xs outline-none" aria-label="Rechercher dans le dossier Drive" placeholder="Rechercher dans ce dossier" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
                {filter && <div className="mb-3 flex flex-wrap gap-3 text-xs">
                  <Button variant="link" size="sm" type="button" className="h-auto p-0 text-xs" disabled={busy || !visibleChoices.length} onClick={selectVisible}>Sélectionner les fichiers affichés ({visibleChoices.length})</Button>
                  <Button variant="link" size="sm" type="button" className="h-auto p-0 text-xs" onClick={() => setSearch("")}>Effacer le filtre</Button>
                  {!visible.length && <span>Aucun résultat parmi les éléments chargés.</span>}
                </div>}
                <ul aria-label="Pièces du dossier Google Drive" aria-busy={loadingFolder}>{visible.map((file) => {
                  const target = folderTarget(file);
                  if (target) {
                    const group = folderSelections[target];
                    const partial = Boolean(group && !group.complete && group.ids.some((id) => selected.some((choice) => choice.file.id === id)));
                    return <li key={file.id} className="flex items-center border-b border-border-subtle"><input type="checkbox" className="ml-4" aria-label={`Sélectionner le dossier ${file.name}`} aria-checked={partial ? "mixed" : Boolean(group?.complete)} ref={(input) => { if (input) input.indeterminate = partial; }} checked={Boolean(group?.complete)} disabled={busy || Boolean(filter)} onChange={() => void run(() => selectFolder(target, file.name))} /><button type="button" className="flex min-w-0 flex-1 items-center gap-4 p-4 text-left text-sm text-primary hover:bg-muted" disabled={busy} onClick={() => void run(() => loadLocation({ kind: "folder", folderId: target }))}><FolderIcon size={19} aria-hidden="true" />Ouvrir le dossier {file.name}<ArrowRightIcon className="ml-auto" size={14} aria-hidden="true" /></button></li>;
                  }
                  const rejection = driveFileRejection(file);
                  const chosen = selected.some((item) => item.file.id === file.id);
                  const linked = linkedIds.has(file.id);
                  const readRejection = driveFileReadRejection(file);
                  const canRead = !readRejection;
                  const canPreview = Boolean(driveFilePreviewMime(file));
                  const native = isDrivePdfExport(file);
                  return (
                    <li key={file.id} className={`border-b border-border-subtle p-4 ${chosen ? "bg-primary/5" : ""}`}>
                      <div className="flex items-center gap-4">
                        <label className="flex min-w-0 flex-1 items-center gap-4">
                          <input type="checkbox" aria-label={`Sélectionner ${file.name}`} checked={chosen} disabled={busy || linked || Boolean(rejection)} onChange={() => toggle(file)} />
                          <FileTextIcon size={19} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span className="min-w-0 flex-1">
                            <span className="block break-all text-xs font-medium">{file.name}</span>
                            <span className="text-micro text-muted-foreground">{native ? "Document Google" : file.size ? formatFileSize(Number(file.size)) : "Taille inconnue"}</span>
                          </span>
                        </label>
                        {linked && <Badge variant="neutral">Déjà lié</Badge>}
                        {canRead && <button type="button" className="text-xs font-medium text-primary underline" disabled={busy}
                          aria-label={`${canPreview ? "Lire" : "Télécharger"} ${file.name}`} onClick={() => openFile(file)}>
                          {canPreview ? "Lire" : "Télécharger"}
                        </button>}
                      </div>
                      {rejection && !linked && <p className="mt-1 pl-8 text-xs text-warning">{native && canRead ? `Consultable en PDF. ${rejection}` : readRejection ?? rejection}</p>}
                      {orphanIds.has(file.id) && !rejection && <p className="mt-1 pl-8 text-xs text-muted-foreground">Déjà lié, sans compte Google : sélectionnez-le pour le rattacher à ce compte.</p>}
                    </li>
                  );
                })}</ul>{listing.files.length === 0 && <p className="py-8 text-center text-muted-foreground">Ce dossier est vide.</p>}{listing.nextPageToken && <Button type="button" variant="outline" size="lg" className="mt-4" disabled={busy} onClick={() => void run(() => loadLocation(listing.location, true))}>Afficher la suite</Button>}
              </div>
            </div>
          </>}
          {!results.length && selected.length > 0 && <section ref={selectionHeading} tabIndex={-1} aria-label="Récapitulatif de la sélection" className="border-t border-border bg-surface-subtle px-6 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <strong>{selected.length} {selected.length > 1 ? "fichiers sélectionnés" : "fichier sélectionné"}</strong>
              <Button variant="link" size="sm" type="button" disabled={busy} className="h-auto p-0 text-xs" onClick={() => {
                setSelected([]); setFolderSelections({}); setManualIds([]); setNotice(""); setExcluded([]);
              }}>Annuler la sélection</Button>
            </div>
            <ul aria-label="Fichiers à lier" className="mt-2 max-h-48 divide-y divide-border overflow-y-auto">
              {selected.map(({ file, folder }) => (
                <li key={file.id} className="flex items-center justify-between gap-3 py-1 text-sm">
                  <span className="min-w-0 break-words">{file.name}
                    {folder && <small className="block text-muted-foreground">{folder.name}</small>}
                    {orphanIds.has(file.id) && <small className="block text-muted-foreground">À rattacher à votre compte</small>}
                  </span>
                  <Button type="button" size="sm" variant="ghost" disabled={busy} aria-label={`Retirer ${file.name}`} onClick={() => removeChoice(file.id)}>Retirer</Button>
                </li>
              ))}
            </ul>
          </section>}
          {!results.length && excluded.length > 0 && <div className="px-6 py-2 text-sm text-warning" role="status">
            <p>Hors sélection ({excluded.length})</p>
            <ul className="max-h-32 overflow-y-auto">{excluded.map((reason, i) => <li key={i} className="break-words">{reason}</li>)}</ul>
          </div>}
          {results.length > 0 && <DriveLinkReceipt results={results} busy={busy}
            onRetry={selectionValid && account?.status === "active" ? () => void run(() => linkSelection()) : undefined}
            onMore={account?.status === "active" ? () => { setResults([]); setSelected([]); setExcluded([]); setNotice(""); } : undefined} />}
          {notice && <p role="status" className="mx-6 my-4 rounded-control border border-success-border bg-success-subtle p-4 text-sm text-success">{notice}</p>}
          {message && <p role="alert" className="mx-6 my-4 rounded-control border border-warning/30 bg-warning-subtle p-4 text-sm text-warning">{message}</p>}
          {busy && !loadingFolder && <p role="status" className="px-6 py-4 text-sm text-primary">Opération en cours…</p>}
          {!results.length && state?.enabled && <p className="px-6 py-3 text-xs leading-reading text-muted-foreground">Les pièces liées sont partagées avec les membres habilités de l’entreprise et peuvent être envoyées au fournisseur d’IA configuré pour leur classement. <Link className="text-primary underline" href="/confidentialite">Confidentialité et traitement des documents</Link>.</p>}
          {open && state && state.links.length > 0 && <details className="mx-6 mb-4 rounded-control border border-border p-4 text-xs"><summary className="cursor-pointer font-medium">Fichiers Drive liés à l’affaire</summary><ul className="mt-4 space-y-4">{state.links.map(({ documentId, source }) => <li key={documentId}><a href={source.sourceUrl} target="_blank" rel="noreferrer" className="text-primary underline">{source.sourceName}</a>{!source.connectionAvailable && <strong> · À rattacher en choisissant ce fichier dans Drive</strong>}{source.revision && <> · révision {source.revision}</>}<p className="mt-1 text-muted-foreground">Lié le {new Date(source.linkedAt).toLocaleString("fr-FR")}{source.folderName && <> · dossier {source.folderName}</>}</p></li>)}</ul></details>}
        </div>
        <div className="border-t border-border px-6 py-4">
          {!results.length && state?.enabled && <p className="mb-3 flex gap-2 text-micro text-muted-foreground">
            <ShieldCheckIcon size={14} className="shrink-0" aria-hidden="true" />
            PDF, PNG/JPEG/WebP, TXT, CSV, EML, XLS/XLSX, DOC/DOCX, DWG/DXF/RVT/IFC/FCStd · 50 Mo / fichier · {DRIVE_MAX_FILES} fichiers par lien.
            Une copie de travail peut être conservée pour le métré ou l’import DPGF.
            {!state?.pickerRead && " Google Docs, Sheets et Slides consultables en PDF."}
          </p>}
          {selected.length > DRIVE_MAX_FILES && (
            <p role="alert" className="mb-2 text-xs text-warning">Réduisez la sélection à {DRIVE_MAX_FILES} fichiers avant de la lier.</p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {listing && !results.length && selected.length > 0 && <Button variant="link" size="sm" type="button" className="mr-auto"
              onClick={() => selectionHeading.current?.focus()}>
              Vérifier la sélection
            </Button>}
            <Button type="button" variant={hasLinks ? "primary" : "outline"} size="lg" className="h-auto min-h-10 whitespace-normal" disabled={busy} onClick={() => {
              close();
              if (hasLinks) onViewDocuments?.();
            }}>
              {hasLinks ? "Voir les documents de l’affaire" : "Fermer"}
            </Button>
            {account?.status === "active" && (listing || state?.pickerRead || selected.length > 0) && results.length === 0 && (
              <Button type="button" variant="primary" size="lg" disabled={busy || !selectionValid} onClick={() => void run(() => linkSelection())}>
                Lier à l’affaire{selected.length > 0 && <span aria-hidden="true"> ({selected.length})</span>}<ArrowRightIcon size={14} aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
        {preview && <GoogleDriveFilePreview file={preview.file} endpoint={preview.endpoint} close={() => setPreview(undefined)}
          onExpired={() => {
            setPreview(undefined);
            void run(async () => {
              const latest = await refreshState();
              if (latest.connections.some(item => item.id === connectionId && item.status === "active")) {
                setMessage("L’accès temporaire a expiré. Rouvrez le fichier pour réessayer.");
              }
            });
          }} />}
      </DialogContent>
    </Dialog>
  </>;
}
