"use client";

import Image from "next/image";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { downloadBlob } from "@/lib/browser-download";
import type { sellerDocument } from "@/lib/estimates/consultation/drafts";
import { consultationIncludesQuantity, type ConsultationTemplate } from "@/lib/material-requests/consultation-template";
import { draftFile, messageHtml } from "./mail";

export function SupplierMail({ doc, template, feedback, notify, editable, expired, ready, toggleTemplate }: {
  doc: ReturnType<typeof sellerDocument>;
  template?: ConsultationTemplate;
  feedback: string;
  notify: (text: string) => void;
  editable: boolean;
  expired: boolean;
  ready: () => Promise<boolean>;
  toggleTemplate?: () => Promise<void>;
}) {
  const disabled = !doc || !editable || expired;
  async function copyField(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      notify(label + " copié" + (label === "Adresse" ? "e." : "."));
    } catch { notify("Sélectionnez le champ dans l’aperçu pour le copier."); }
  }
  async function copyMail() {
    if (!doc || !await ready()) return;
    const message = doc.parts.join("\n");
    try {
      if (navigator.clipboard.write && typeof ClipboardItem !== "undefined") {
        await navigator.clipboard.write([new ClipboardItem({
          "text/plain": new Blob([message], { type: "text/plain" }),
          "text/html": new Blob([messageHtml(doc)], { type: "text/html" }),
        })]);
        notify("Corps du mail copié avec sa mise en forme.");
      } else {
        await navigator.clipboard.writeText(message);
        notify("Corps du mail copié en texte simple.");
      }
    } catch { notify("Copie indisponible. Sélectionnez le texte de l’aperçu."); }
  }
  async function excel() {
    if (!doc || !await ready()) return;
    try {
      const { workbook } = await import("./workbook");
      downloadBlob(await workbook(doc), "demande-de-prix.xlsx");
    } catch { notify("Export Excel indisponible."); }
  }
  return <section aria-label="Aperçu du mail" className="min-w-0 overflow-hidden rounded-card border border-border bg-surface shadow-sm">
    <div className="flex flex-wrap items-center gap-2 bg-surface-subtle px-4 py-2">
      <h3 className="mr-auto text-sm font-semibold">Mail à copier</h3>
      {toggleTemplate && <Button type="button" variant="outline" size="sm" aria-pressed={!!template}
        onClick={toggleTemplate}>{template ? "Revoir le brouillon" : "Utiliser mon modèle"}</Button>}
      <Button type="button" size="sm" disabled={disabled} onClick={copyMail}>
        <Copy aria-hidden="true" />{template ? "Copier le mail" : "Copier le brouillon"}
      </Button>
    </div>
    {feedback && <p role="status" className="px-4 pt-2 text-sm">{feedback}</p>}
    {template && !consultationIncludesQuantity(template) && <p role="alert" className="px-4 pt-2 text-sm">
      Ce modèle omet les quantités. Joignez le tableau Excel ou revenez au brouillon.
    </p>}
    {doc ? <>
      {doc.address && <div className="flex items-center gap-2 border-b border-border-subtle px-4 py-1 text-sm">
        <span className="w-10 shrink-0 text-muted-foreground">À</span>
        <span className="mr-auto min-w-0 break-all">{doc.address}</span>
        <Button type="button" size="sm" variant="ghost" disabled={!editable} aria-label="Copier l’adresse"
          onClick={() => copyField("Adresse", doc.address!)}>Copier</Button>
      </div>}
      <div className="flex items-center gap-2 border-b border-border-subtle px-4 py-1 text-sm">
        <span className="w-10 shrink-0 text-muted-foreground">Objet</span>
        <span className="mr-auto min-w-0 break-words font-medium">{doc.subject}</span>
        <Button type="button" size="sm" variant="ghost" disabled={!editable} aria-label="Copier l'objet"
          onClick={() => copyField("Objet", doc.subject)}>Copier</Button>
      </div>
      <div key={template ? "profile" : "draft"} className="max-h-[48dvh] overflow-y-auto bg-surface p-4 text-foreground">
        <div className="whitespace-pre-wrap break-words font-[Arial,sans-serif] text-sm leading-relaxed"
          data-testid="supply-consultation-preview">{doc.parts.map((line, i) =>
            <span key={i}>{i > 0 && "\n"}{doc.headings.includes(i) ? <strong>{line}</strong> : line}</span>)}</div>
        {doc.logo && <Image src={doc.logo} width={140} height={60} unoptimized alt="Logo de signature" className="h-auto" />}
      </div>
    </> : <p role="alert" className="p-4 text-sm">{template ? "Vérifiez les champs du modèle et les données de la demande avant la copie."
      : "Vérifiez le destinataire et la date. Relisez le texte et retirez prix, marge et concurrents."}</p>}
    <div className="space-y-2 border-t border-border-subtle px-4 py-2">
      <p className="text-xs text-muted-foreground">{template
        ? "Le modèle remplace le texte et la date du brouillon pour cette copie."
        : "Collez ce texte dans votre messagerie. Aucun envoi depuis MergeOne."}</p>
      {doc && !doc.token && <p role="status">Ancien brouillon à confirmer dans Besoins pour l’export Excel.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={!doc?.token || disabled}
          onClick={excel}>Exporter Excel</Button>
        <Button type="button" variant="outline" size="sm" disabled={disabled}
          onClick={async () => { if (doc && await ready()) downloadBlob(draftFile(doc), "consultation.eml"); }}>Brouillon .eml</Button>
      </div>
    </div>
  </section>;
}
