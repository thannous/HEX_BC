"use client";

import { useEffect, useRef, useState } from "react";
import { Copy, NotebookPen, Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { readAffaireNotesAction, saveAffaireNotesAction } from "@/app/dashboard/affaires/_actions/notes";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import type { EmailPreview } from "@/lib/email/message";
import { groupMailFindings } from "@/lib/affaires/intake-mail";
import { notifyPricingNoteAppend } from "./pricing-note-updates";
import { MailAttachments } from "./MailAttachments";

type Props = {
  projectId: string;
  document: DossierDocument;
  documents?: DossierDocument[];
  pricingEditorId?: string;
  onPricingSaved?: () => void;
  mail: EmailPreview;
};

export function IntakeEmailReading({ mail, document: source, documents, projectId, pricingEditorId, onPricingSaved }: Props) {
  const attachments = useRef<HTMLDivElement>(null);
  const findings = source.extractedMetadata?.mailFindings;
  const body = useRef<HTMLParagraphElement>(null);
  const [selection, setSelection] = useState("");
  const [passage, setPassage] = useState("");
  const origin = [source.fileName, mail.subject, mail.date].filter(Boolean).join(", ");
  const citation = `Extrait du courriel ${origin}`;
  const excerpt = passage ? `${citation}\n${passage}` : "";
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    function selected() {
      const range = window.getSelection();
      const within = range && !range.isCollapsed && body.current?.contains(range.anchorNode)
        && body.current.contains(range.focusNode);
      setSelection(within ? range.toString().trim() : "");
    }
    document.addEventListener("selectionchange", selected);
    return () => document.removeEventListener("selectionchange", selected);
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(selection || mail.text);
      setNotice(selection ? "Sélection copiée." : "Texte copié.");
    } catch {
      setNotice("Copie indisponible. Sélectionnez le texte et utilisez le menu Copier.");
    }
  }

  async function confirm() {
    if (!pricingEditorId || saving || !excerpt) return;
    setSaving(true);
    setError("");
    const scope = { projectId, viewerId: pricingEditorId, kind: "pricing" as const };
    try {
      const current = await readAffaireNotesAction(scope);
      if (current.status !== "ok") return setError("Impossible de lire les notes de chiffrage.");
      if (current.notes.body.includes(excerpt)) return setError("Cet extrait figure déjà dans les notes.");
      const body = [current.notes.body, excerpt].filter(Boolean).join("\n\n");
      if (body.length > 20000) return setError("Les notes dépasseraient 20 000 caractères. Sélectionnez un passage plus court.");
      const result = await saveAffaireNotesAction({ ...scope, body, revision: current.notes.revision });
      if (result.status === "conflict") return setError("Les notes ont changé. Confirmez à nouveau pour ajouter cet extrait à la dernière version.");
      if (result.status === "error") return setError(result.message);
      setPassage("");
      setNotice("Extrait ajouté aux notes de chiffrage.");
      notifyPricingNoteAppend({ ...scope, notes: result.notes });
      onPricingSaved?.();
    } catch {
      setError("Enregistrement non confirmé. Vérifiez les notes avant de réessayer.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <article aria-label="Courriel" className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface text-sm text-foreground">
      {mail.text && <div className="flex flex-wrap items-center gap-2 border-y border-border px-4 py-2">
        <Button type="button" size="sm" variant="outline" onMouseDown={e => e.preventDefault()} onClick={copy}>
          <Copy />{selection ? "Copier la sélection" : "Copier le texte"}
        </Button>
        {pricingEditorId && <Button type="button" size="sm" variant="outline" disabled={!selection}
          title="Sélectionnez un passage du courriel" onMouseDown={e => e.preventDefault()}
          onClick={() => {
            if (!selection) return;
            setError("");
            setNotice("");
            setPassage(selection);
          }}>
          <NotebookPen />Ajouter aux notes
        </Button>}
        {notice ? <span className="text-xs" role="status">{notice}</span> : pricingEditorId && !selection &&
          <span className="w-full text-xs text-muted-foreground">Sélectionnez un passage pour l&apos;ajouter aux notes.</span>}
      </div>}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 wrap-anywhere">
        <div className="mb-3 flex items-start justify-between gap-2">
          <h3 className="text-base font-semibold">{mail.subject}</h3>
          {mail.attachments.length > 0 && <Button size="sm" type="button" variant="outline" aria-label="Voir les pièces jointes"
            onClick={() => attachments.current?.scrollIntoView({ block: "nearest" })}>
            <Paperclip />{mail.attachments.length}
          </Button>}
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">De</dt><dd>{mail.from || "Expéditeur inconnu"}</dd>
          <dt className="text-muted-foreground">À</dt><dd>{mail.to || "Non précisé"}</dd>
          {mail.cc && <><dt className="text-muted-foreground">Copie</dt><dd>{mail.cc}</dd></>}
          <dt className="text-muted-foreground">Date</dt><dd>{mail.date || "Non précisée"}</dd>
        </dl>
        <p ref={body} className="mt-4 border-t border-border pt-4 leading-relaxed whitespace-pre-wrap select-text">
          {mail.text || "Ce courriel ne contient que des pièces jointes."}
        </p>
        {findings?.length && !source.driveSource ? <details className="mt-4 border-t border-border pt-3">
          <summary className="cursor-pointer font-semibold">Constats à vérifier</summary>
          <ul className="mt-2 list-disc space-y-2 pl-4">{groupMailFindings(findings).map(line => <li key={line}>{line}</li>)}</ul>
        </details> : null}
        <div ref={attachments}>
          <MailAttachments files={mail.attachments} documents={documents} projectId={projectId} sourceId={source.documentId} />
        </div>
      </div>
      <Dialog open={Boolean(excerpt)} onOpenChange={open => { if (!open && !saving) setPassage(""); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Ajouter aux notes de chiffrage</DialogTitle>
            <DialogDescription>Ce passage sera ajouté à la fin des notes. Il pourra servir à préparer le brief.</DialogDescription>
          </DialogHeader>
          <div className="max-h-[45dvh] overflow-auto rounded-control bg-surface-subtle p-4 wrap-anywhere">
            <p className="mb-3 text-xs text-muted-foreground">{citation}</p>
            <blockquote className="text-sm whitespace-pre-wrap">{passage}</blockquote>
          </div>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={() => setPassage("")}>Annuler</Button>
            <Button type="button" disabled={saving} onClick={confirm}>{saving ? "Ajout en cours…" : "Confirmer l'ajout"}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </article>
  );
}
