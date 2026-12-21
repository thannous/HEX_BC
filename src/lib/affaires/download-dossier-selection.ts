import { affaireIntakeFileUrl } from "./intake";
import type { DossierDocument } from "./document-triage";
import { downloadBlob } from "@/lib/browser-download";

type Piece = Pick<DossierDocument, "documentId" | "fileName">;

function uniqueName(name: string, used: Set<string>) {
  const base = name.normalize().split(/[\\/]/).pop()?.trim()
    .replace(/[<>:"|?*\p{Cc}]/gu, "_").replace(/^[. ]+|[. ]+$/g, "") || "Pièce";
  const dot = base.lastIndexOf(".");
  const stem = dot < 0 ? base : base.slice(0, dot);
  const extension = dot < 0 ? "" : base.slice(dot);
  let candidate = base;
  for (let number = 2; used.has(candidate.toLowerCase()); number++) {
    candidate = `${stem} (${number})${extension}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

async function readPiece(projectId: string, piece: Piece, signal: AbortSignal) {
  const url = affaireIntakeFileUrl(projectId, piece.documentId, "preview");
  const response = await fetch(url + "?download=1", { signal, redirect: "error" });
  if (!response.ok || !response.headers.get("content-disposition")?.startsWith("attachment")) {
    throw new Error("Pièce indisponible");
  }
  const file = await response.blob();
  if (!file.size) throw new Error("Pièce vide");
  return file;
}

export async function downloadDossierSelection(
  projectId: string,
  pieces: readonly Piece[],
  signal: AbortSignal,
  onProgress: (index: number) => void,
) {
  if (!pieces.length) return;
  const used = new Set<string>();
  if (pieces.length === 1) {
    const file = await readPiece(projectId, pieces[0], signal);
    signal.throwIfAborted();
    downloadBlob(file, uniqueName(pieces[0].fileName, used));
    return;
  }

  // Keep just one original in JS memory at a time. PDF and Office files
  // are already compressed. Only hand off a fully assembled archive.
  const { Zip, ZipPassThrough } = await import("fflate");
  const parts: Blob[] = [];
  let size = 0;
  const archive = new Zip((error, chunk) => {
    if (error) throw error;
    size += chunk.byteLength;
    if (size >= 2 ** 31) throw new RangeError("Archive trop volumineuse");
    parts.push(new Blob([chunk]));
  });
  for (const [index, piece] of pieces.entries()) {
    signal.throwIfAborted();
    onProgress(index);
    const file = await readPiece(projectId, piece, signal);
    const bytes = new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    const entry = new ZipPassThrough(uniqueName(piece.fileName, used));
    archive.add(entry);
    entry.push(bytes, true);
  }
  archive.end();
  downloadBlob(new Blob(parts, { type: "application/zip" }), "Pièces du dossier.zip");
}
