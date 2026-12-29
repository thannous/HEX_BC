"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Check, Eye, FileText } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { TaskDialogContent } from "@/components/ui/task-dialog";
import {
  options, sections, toggle, type ExportOwner, type Inventory, type Option, type Section, type Selection,
} from "@/lib/profile-export/selection";
import { useExportRequest, type Sample } from "./useExportRequest";

export function CustomizeExport({ group, keys, owner, selection, apply, close }: {
  group: string; keys: Section[]; owner: ExportOwner; selection: Selection;
  apply: (next: Selection) => void; close: () => void;
}) {
  const [draft, setDraft] = useState(selection);
  const [choices, setChoices] = useState<Inventory["quotes"] | null>(null);
  const request = useExportRequest(owner);
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <TaskDialogContent title={group} bodyLabel="Rubriques à exporter"
        actions={<>
          <Button type="button" variant="outline" onClick={close}>Annuler</Button>
          <Button type="button" leftIcon={<Check aria-hidden />} onClick={() => apply(draft)}>Confirmer</Button>
        </>}>
        <div className="divide-y divide-border">
          {keys.map(key => {
            const active = draft.items.includes(key);
            return (
              <div key={key} className="space-y-2 py-4 first:pt-0">
                <label className="flex min-h-9 cursor-pointer items-center gap-4 text-sm font-semibold">
                  <input type="checkbox" className="size-4 accent-primary" checked={active}
                    onChange={event => setDraft({ ...draft, items: toggle(draft.items, [key], event.target.checked) })} />
                  {sections[key]}
                </label>
                {active ? <div className="pl-8 text-sm">
                  {key === "assemblies" ? <p className="text-muted-foreground">Les compositions, quantités et liens entre articles et ouvrages sont toujours inclus.</p> : null}
                  {key === "summary" ? <p className="mb-2 text-muted-foreground">Une version courante par affaire, brouillons compris. Les totaux sont séparés par devise.</p> : null}
                  {key === "quotes" ? (
                    <div className="mb-2 space-y-2">
                      <p className="text-muted-foreground">Choisissez au moins un format. Aucun devis ne sera émis ni validé.</p>
                      {choices ? (
                        <label className="block">Devis à inclure
                          <NativeSelect wrapperClassName="mt-1"
                            value={draft.quoteId ?? ""} onChange={e => setDraft({ ...draft, quoteId: e.target.value || null })}>
                            <option value="">Tous les devis courants</option>
                            {choices.map(q => <option key={q.id} value={q.id}>{q.label}</option>)}
                          </NativeSelect>
                        </label>
                      ) : (
                        <Button type="button" variant="outline" loading={Boolean(request.busy)}
                          onClick={() => void request.inventory({ items: ["quotes"], extras: ["internal"], quoteId: null },
                            data => setChoices(data.quotes))}>
                          {draft.quoteId ? "Changer le devis choisi" : "Choisir un seul devis"}
                        </Button>
                      )}
                      {choices?.length === 0 ? <p>Aucun devis courant.</p> : null}
                      {request.error ? <Alert variant="danger">{request.error}</Alert> : null}
                    </div>
                  ) : null}
                  {Object.entries(options[key]).map(([id, label]) => (
                    <label className="flex min-h-9 cursor-pointer items-center gap-4" key={id}>
                      <input type="checkbox" className="size-4 accent-primary" checked={draft.extras.includes(id as Option)}
                        disabled={key === "quotes" && !draft.extras.includes(id === "pdf" ? "internal" : "pdf")}
                        onChange={e => setDraft({ ...draft, extras: toggle(draft.extras, [id as Option], e.target.checked) })} />
                      {label}
                    </label>
                  ))}
                </div> : null}
              </div>
            );
          })}
        </div>
      </TaskDialogContent>
    </Dialog>
  );
}

function MediaPreview({ blob, name }: { blob: Blob; name: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const source = URL.createObjectURL(blob);
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [blob]);
  if (!url) return null;
  if (blob.type === "application/pdf") return <iframe title={name} src={url} className="h-[55vh] w-full" />;
  return <div role="img" aria-label="Logo de l’entreprise" className="h-52 bg-contain bg-center bg-no-repeat"
    style={{ backgroundImage: `url(${url})` }} />;
}

function FilePreview({ name, sample }: { name: string; sample: Sample }) {
  if ("blob" in sample) return <MediaPreview blob={sample.blob} name={name} />;
  if ("text" in sample) return <pre className="text-xs wrap-anywhere whitespace-pre-wrap">{sample.text}</pre>;
  return <div className="space-y-4">
    <p className="text-xs text-muted-foreground">Extrait des premières lignes et colonnes de chaque feuille.</p>
    {sample.sheets.map(sheet => (
      <div key={sheet.name}>
        <h3 className="mb-2 text-sm font-semibold">{sheet.name}</h3>
        <div className="overflow-auto rounded-control border border-border" tabIndex={0} role="region" aria-label={sheet.name}>
          <table className="w-full text-left text-xs">
            <tbody>{sheet.rows.map((row, i) => <tr key={i} className="border-b border-border-subtle first:bg-muted first:font-semibold">
              {row.map((cell, j) => <td key={j} className="max-w-72 px-2 py-2 whitespace-nowrap">{cell}</td>)}
            </tr>)}</tbody>
          </table>
        </div>
      </div>
    ))}
  </div>;
}

export function ExportFiles({ inventory, selection, owner, close, downloadButton, busy, error }: {
  inventory: Inventory; selection: Selection; owner: ExportOwner; close: () => void;
  downloadButton: ReactNode; busy: boolean; error: string;
}) {
  const request = useExportRequest(owner);
  const [preview, setPreview] = useState<{ name: string; sample: Sample } | null>(null);
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <TaskDialogContent title={preview ? "Aperçu du fichier" : "Contenu de l’archive"}
        meta={preview?.name ?? `${inventory.files.length} fichier${inventory.files.length === 1 ? "" : "s"}`}
        bodyLabel="Fichiers de l’export" footerAlert={error || request.error || undefined}
        actions={<>
          <Button type="button" variant="outline" onClick={preview ? () => setPreview(null) : close}>
            {preview ? "Retour aux fichiers" : busy || request.busy ? "Annuler" : "Fermer"}
          </Button>
          {request.busy ? null : downloadButton}
        </>}>
        {preview ? <FilePreview {...preview} /> : (
          <div className="space-y-4">
            {inventory.notes.map((note, i) => <Alert key={i} variant="warning">{note}</Alert>)}
            <div className="divide-y divide-border">
              {inventory.files.map(file => (
                <Button variant="ghost" key={file.name} type="button" disabled={busy || Boolean(request.busy)}
                  className="flex h-auto w-full items-center gap-4 px-2 py-4 text-left whitespace-normal text-foreground"
                  onClick={() => void request.preview(selection, file.name, sample => setPreview({ name: file.name, sample }))}>
                  <FileText aria-hidden className="size-5 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 text-sm font-semibold wrap-anywhere">{file.name}
                    <span className="mt-1 block text-xs font-normal text-muted-foreground">{file.detail}</span>
                  </span>
                  <Eye className="size-4 shrink-0" aria-hidden />
                </Button>
              ))}
            </div>
            {request.busy ? <p role="status">Ouverture de l’aperçu…</p> : null}
          </div>
        )}
      </TaskDialogContent>
    </Dialog>
  );
}
