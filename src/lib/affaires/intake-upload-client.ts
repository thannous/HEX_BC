// Adds one file to the dossier of an affaire from the browser, through the
// route the dropzone posts to. For a file made on the page, such as the
// plotted PDF of a CAD original.

import { affaireIntakeFileUrl } from "@/lib/affaires/intake";

export type DossierAddition = { ok: true; documentId: string; fileName: string } | { ok: false; message: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function refusal(payload: unknown, status: number): string {
  if (isRecord(payload)) {
    if (typeof payload.error === "string") return payload.error;
    if (isRecord(payload.error) && typeof payload.error.message === "string") return payload.error.message;
  }
  return `Erreur serveur (${status})`;
}

export async function addFileToDossier(projectId: string, file: File, { bimSurvey = false } = {}): Promise<DossierAddition> {
  const body = new FormData();
  body.append("files", file);
  if (bimSurvey) body.append("bimSurvey", "1");
  let response: Response;
  try {
    response = await fetch(`/api/affaires/${projectId}/intake/files`, { method: "POST", body });
  } catch {
    return { ok: false, message: "Erreur réseau. Vérifiez votre connexion." };
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) return { ok: false, message: refusal(payload, response.status) };

  const data = isRecord(payload) && payload.ok === true && isRecord(payload.data) ? payload.data : payload;
  const added = isRecord(data) && typeof data.uploadId === "string" && Array.isArray(data.files) ? data.files[0] : null;
  if (!isRecord(added) || typeof added.documentId !== "string" || typeof added.fileName !== "string") return { ok: false, message: "Réponse upload invalide." };
  if (added.status !== "uploaded" && !(bimSurvey && added.status === "rejected"
    && await sameDossierFile(projectId, added.documentId, file))) {
    return { ok: false, message: typeof added.rejectionReason === "string" && added.rejectionReason ? added.rejectionReason : "Le dossier a refusé ce fichier." };
  }
  return { ok: true, documentId: added.documentId, fileName: added.fileName };
}

/** A duplicate receipt can name the existing document. Verify that it is readable and contains the exact bytes. */
async function sameDossierFile(projectId: string, documentId: string, file: File) {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(documentId)) return false;
  try {
    const same = await fetch(affaireIntakeFileUrl(projectId, documentId, "preview") + "?download=1");
    if (!same.ok || Number(same.headers.get("content-length")) !== file.size) return false;
    const [downloaded, expected] = await Promise.all([same.arrayBuffer(), file.arrayBuffer()]);
    const bytes = new Uint8Array(expected);
    return downloaded.byteLength === bytes.length && new Uint8Array(downloaded).every((byte, index) => byte === bytes[index]);
  } catch {
    return false;
  }
}
