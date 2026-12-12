import { z } from "zod";
import {
  driveIdSchema, DRIVE_MAX_FILES, type DriveLinkResult, type DriveState,
} from "@/lib/affaires/google-drive/contracts";

const item = z.object({ id: driveIdSchema, name: z.string().min(1).max(255) });
const choice = z.object({ file: item, folder: item.optional() });
export type DriveChoice = z.infer<typeof choice>;

export function mergeChoices(previous: DriveChoice[], incoming: DriveChoice[]) {
  const merged = new Map(previous.map(entry => [entry.file.id, entry]));
  for (const entry of incoming) if (!merged.has(entry.file.id)) merged.set(entry.file.id, entry);
  return [...merged.values()];
}

// A connection id belongs to exactly one tenant, member and Google identity. Reconnecting
// rotates the grant but preserves that id. Never restore from the URL alone.
const pendingKey = "mergeone.drive.reconnect";
const pending = z.object({
  projectId: z.string(), connectionId: z.uuid(), picker: z.boolean(),
  expires: z.number(), files: z.array(choice).min(1).max(DRIVE_MAX_FILES),
});

export function rememberDriveSelection(projectId: string, connectionId: string, picker: boolean, files: DriveChoice[]) {
  try {
    sessionStorage.removeItem(pendingKey);
    if (!files.length) return;
    // Strip extra attributes from the explorer, including parents and checksums.
    const draft = pending.parse({ projectId, connectionId, picker, files, expires: Date.now() + 600_000 });
    sessionStorage.setItem(pendingKey, JSON.stringify(draft));
  } catch { /* Reconnection must work even when tab storage is unavailable. */ }
}

export function takeDriveSelection(projectId: string, state: DriveState, connectedId: string | null): DriveChoice[] {
  try {
    const raw = sessionStorage.getItem(pendingKey);
    sessionStorage.removeItem(pendingKey);
    if (!raw || !state.enabled || !connectedId) return [];
    const draft = pending.parse(JSON.parse(raw));
    if (draft.projectId !== projectId || draft.expires <= Date.now() || draft.picker !== Boolean(state.pickerRead)
      || draft.connectionId !== connectedId || !state.connections.some(c => c.id === connectedId && c.status === "active")) return [];
    const linked = new Set(state.links.filter(link => link.source.connectionAvailable).map(link => link.source.fileId));
    return mergeChoices([], draft.files.filter(entry => !linked.has(entry.file.id) && !(draft.picker && entry.folder)));
  } catch { return []; }
}

export type DriveReceiptRow = Omit<DriveLinkResult, "status"> & { status: DriveLinkResult["status"] | "unknown" };

/** A lost response can follow a committed write. Check active links before offering another attempt. */
export function driveReceipt(previous: DriveReceiptRow[], files: DriveChoice[], fresh: DriveLinkResult[],
  latest?: DriveState): DriveReceiptRow[] {
  const results = new Map(previous.map(result => [result.fileId, result]));
  const byId = new Map(fresh.map(result => [result.fileId, result]));
  const active = new Set(latest?.links.filter(link => link.source.connectionAvailable).map(link => link.source.fileId));
  for (const { file } of files) {
    const result = byId.get(file.id);
    const name = result && result.name !== file.id ? result.name : file.name;
    if (result && result.status !== "failed") results.set(file.id, { ...result, name });
    else if (active.has(file.id)) {
      results.set(file.id, { fileId: file.id, name, status: "already_linked", message: "Lien vérifié dans le dossier." });
    } else if (result) results.set(file.id, { ...result, name });
    else results.set(file.id, latest
      ? { fileId: file.id, name, status: "failed", message: "Lien absent du dossier après l’interruption. Réessayez." }
      : { fileId: file.id, name, status: "unknown", message: "Réponse interrompue. Vérifiez le dossier avant de réessayer." });
  }
  return [...results.values()];
}
