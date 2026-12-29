"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useAttachmentUrl } from "@/components/purchase-orders/useDevisEmail";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import { attachmentBlob, type EmailAttachment } from "@/lib/email/message";
import { formatFileSize } from "@/lib/file-validation";
import { IntakePdfPreview } from "./IntakePdfPreview";

function previewType(file: EmailAttachment) {
  if (!file.content) return;
  if (file.mimeType === "application/pdf" || /\.pdf$/i.test(file.filename)) return "pdf";
  if (/^image\/(png|jpeg|gif|webp)$/.test(file.mimeType)) return "image";
  if (["text/plain", "text/csv"].includes(file.mimeType) || /\.(txt|csv)$/i.test(file.filename)) return "text";
}

function Attachment({ file, documents, projectId }: { file: EmailAttachment; documents: DossierDocument[]; projectId: string }) {
  const [hash, setHash] = useState("");
  useEffect(() => {
    if (!file.content || !crypto.subtle) return;
    let active = true;
    void crypto.subtle.digest("SHA-256", new Uint8Array(file.content)).then(bytes => {
      if (active) setHash(Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join(""));
    }).catch(() => undefined);
    return () => { active = false; };
  }, [file]);
  const match = hash && documents.find(item => item.contentSha256 === hash);
  const similar = !match && documents.some(item => !item.contentSha256 && item.fileName === file.filename && item.sizeBytes === file.size);
  const [open, setOpen] = useState(false);
  const kind = previewType(file);
  const preview = useAttachmentUrl(open && kind !== "text" ? file : null);
  function download() {
    if (!file.content) return;
    const link = document.createElement("a");
    const url = URL.createObjectURL(attachmentBlob(file.content, "application/octet-stream"));
    link.href = url;
    link.download = file.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <li className="space-y-2 border-t border-border py-3">
      <div>{file.filename} <span className="text-xs text-muted-foreground">({formatFileSize(file.size)})</span></div>
      {match && <a className="block text-xs underline" href={`/dashboard/affaires/${projectId}?intakeDocument=${match.documentId}#intake`}>
        Déjà au dossier{match.fileName !== file.filename && ` sous le nom ${match.fileName}`}
      </a>}
      {similar && <p className="text-xs text-muted-foreground">Même nom et même taille au dossier. Contenu à vérifier.</p>}
      <div className="flex flex-wrap gap-2">
        {kind && <Button type="button" size="sm" variant="outline" aria-label={`${open ? "Masquer" : "Consulter"} ${file.filename}`} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Masquer" : "Consulter"}
        </Button>}
        <Button type="button" size="sm" variant="outline" aria-label={`Télécharger ${file.filename}`} disabled={!file.content} onClick={download}>
          Télécharger
        </Button>
      </div>
      {open && kind === "pdf" && preview && <div className="flex h-[50dvh]"><IntakePdfPreview url={preview.url} name={file.filename} /></div>}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {open && kind === "image" && preview && <img alt={file.filename} src={preview.url} className="max-w-full" />}
      {open && kind === "text" && <p className="max-h-80 overflow-auto whitespace-pre-wrap">{new TextDecoder().decode(file.content!)}</p>}
    </li>
  );
}

export function MailAttachments({ files, documents, projectId, sourceId }: {
  files: EmailAttachment[]; documents?: DossierDocument[]; projectId: string; sourceId: string;
}) {
  if (!files.length) return null;
  const active = documents?.filter(doc => doc.documentId !== sourceId && doc.uploadStatus === "uploaded" && !doc.isBeingDeleted) ?? [];
  return <section className="mt-6">
    <h4 className="mb-2 font-semibold">Pièces jointes ({files.length})</h4>
    <ul>{files.map(file => <Attachment key={file.id} file={file} documents={active} projectId={projectId} />)}</ul>
  </section>;
}
