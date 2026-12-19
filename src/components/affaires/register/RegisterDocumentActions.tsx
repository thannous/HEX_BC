"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronRight, Clock3, FileCheck2, FileMinus2, Files, Minus, Plus } from "lucide-react";

import { updateAffaireRegisterEntryStatusAction } from "@/app/dashboard/affaires/_actions/register";
import { useToast } from "@/components/feedback/toast-provider";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { TaskDialogContent } from "@/components/ui/task-dialog";
import { Textarea } from "@/components/ui/textarea";
import type { AffaireRegisterEntry } from "@/lib/affaires/register";
import { dossierLabels, savedCategory } from "@/lib/affaires/document-triage";
import {
  documentReasons, documentStatus, documentSlots, type DocumentChoice, type DocumentReason,
} from "@/lib/affaires/register-documents";
import type { AffaireRegisterCardProps } from "./registerTypes";
import { getErrorMessage } from "./registerViewModel";

const decisions = [
  { reason: "absent", icon: Minus, hint: "Écarter le point. Cette pièce n’est pas prévue pour l’affaire." },
  { reason: "not_supplied", icon: FileMinus2, hint: "Chiffrer sans cette pièce et conserver la mention de son absence." },
  { reason: "waiting", icon: Clock3, hint: "Garder le point ouvert. La remise attendra le retour client." },
  { reason: "found", icon: FileCheck2, hint: "Sélectionner la pièce du dossier qui répond à ce point." },
] as const;

function choiceFor(reason: DocumentReason): DocumentChoice {
  return reason === "found" ? { reason, documentId: "" } : { reason };
}

type Props = Pick<AffaireRegisterCardProps, "projectId" | "versionId" | "briefContext" | "onAddDocuments" | "onOpenDocuments"> & {
  entry: AffaireRegisterEntry;
};

export function RegisterDocumentActions({ entry, projectId, versionId, briefContext, onAddDocuments, onOpenDocuments }: Props) {
  const toast = useToast();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [suspended, setSuspended] = useState<DocumentChoice[] | null>(null);
  const [note, setNote] = useState("");
  const [draft, setDraft] = useState<DocumentChoice[] | null>(null);
  const slots = documentSlots(entry.code);
  const grouped = slots.length > 1;
  const files = briefContext?.documents?.filter(doc => doc.uploadStatus === "uploaded" && !doc.isBeingDeleted) ?? [];
  const status = draft && documentStatus(draft);
  const needsFile = draft?.some(c => c.reason === "found" && !files.some(f => f.documentId === c.documentId));
  const outcomes = {
    rejected: "Le point sera écarté. Le motif restera consultable dans le registre.",
    clarify_with_client: "La remise restera bloquée jusqu’à la décision sur la pièce attendue. Aucun message ne sera envoyé.",
    open: "Le point restera ouvert tant qu’une pièce reste à vérifier.",
    validated: "Le point sera traité avec la pièce sélectionnée comme justificatif. Son classement restera inchangé.",
  };
  const unchanged = draft && ((!entry.documentDecision && draft.every(c => c.reason === "pending")) ||
    JSON.stringify(draft) === JSON.stringify(entry.documentDecision?.choices));

  function open(choices: DocumentChoice[]) {
    setError("");
    if (!suspended || (!grouped && choices[0].reason !== "found")) {
      setNote(grouped ? entry.documentDecision?.comment ?? entry.previousSchedules?.comment ?? "" : "");
      setDraft(choices);
    } else {
      setDraft(suspended);
    }
    setSuspended(null);
  }

  function change(index: number, value: DocumentChoice) {
    setDraft(current => current?.map((choice, n) => index === n ? value : choice) ?? null);
    setError("");
  }

  function visitDossier(show: () => void) {
    setSuspended(draft);
    setDraft(null);
    show();
  }

  function confirm() {
    if (!draft || !status || pending || needsFile || unchanged) return;
    start(async () => {
      try {
        await updateAffaireRegisterEntryStatusAction({
          projectId, versionId, entryId: entry.id, status, documents: draft,
          expectedUpdatedAt: entry.updatedAt, comment: note.trim() || null,
        });
        setDraft(null);
        toast.success({ title: "Décision enregistrée", description: outcomes[status] });
        router.refresh();
      } catch (cause) {
        setError(getErrorMessage(cause));
      }
    });
  }

  return <>
    {grouped ? <Button variant="ghost" type="button" className="reg-action" onClick={() =>
      open(entry.documentDecision?.choices ?? entry.previousSchedules?.choices ?? slots.map(() => choiceFor("pending")))}>
      <Files aria-hidden /> <span>Renseigner le BPU et le DQE<small>Décidez séparément pour chaque pièce.</small></span><ChevronRight aria-hidden />
    </Button> : decisions.map(({ reason, icon: Icon, hint }) =>
      reason === "waiting" && entry.status === "clarify_with_client" ? null :
      <Button variant="ghost" key={reason} type="button" className="reg-action" data-action={reason} onClick={() => open([choiceFor(reason)])}>
        <Icon aria-hidden /><span>{documentReasons[reason]}{" "}<small>{hint}</small></span><ChevronRight aria-hidden />
      </Button>
    )}
    {suspended && <Button variant="outline" onClick={() => open(suspended)}>Reprendre la décision en cours</Button>}
    <Dialog open={draft !== null} closeOnOutsidePress={false} onOpenChange={visible => { if (!pending && !visible) setDraft(null); }}>
      {draft && status && <TaskDialogContent
        title={grouped ? "Décision par document" : documentReasons[draft[0].reason]}
        bodyLabel="Décision sur la pièce" showCloseButton={!pending}
        footerAlert={error || undefined}
        footerNote={needsFile ? "Sélectionnez une pièce disponible dans le dossier." : unchanged ? "Choisissez une situation pour la pièce concernée." : outcomes[status]}
        actions={<>
          <Button variant="outline" disabled={pending} onClick={() => setDraft(null)}>Annuler</Button>
          <Button loading={pending} disabled={Boolean(unchanged || needsFile)} onClick={confirm}>
            {grouped ? "Enregistrer" : status === "rejected" ? "Écarter le point" : status === "validated" ? "Confirmer la pièce" : "Confirmer l’attente"}
          </Button>
        </>}>
        <p className="font-medium wrap-anywhere">{entry.text}</p>
        {grouped && entry.previousSchedules && <p className="text-sm text-muted-foreground">Les réponses précédentes sont préremplies. Vérifiez les deux pièces avant de confirmer.</p>}
        {draft.map((choice, index) => <div key={slots[index]} className="grid gap-2">
          {grouped && <label className="grid gap-1">{slots[index]}
            <NativeSelect disabled={pending} value={choice.reason} onChange={event => change(index, choiceFor(event.target.value as DocumentReason))}>
              {Object.entries(documentReasons).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
            </NativeSelect>
          </label>}
          {choice.reason === "found" && <label className="grid gap-1">Pièce du dossier {grouped ? "· " + slots[index] : ""}
            <NativeSelect disabled={pending} value={choice.documentId} onChange={event => change(index, {reason:"found", documentId:event.target.value})}>
              <option value="">{files.length ? "Choisir la pièce" : "Aucune pièce disponible"}</option>
              {files.map(file => <option key={file.documentId} value={file.documentId}>{file.fileName} · {dossierLabels[savedCategory(file)]}</option>)}
            </NativeSelect>
          </label>}
        </div>)}
        {draft.some(c => c.reason === "found") && <div className="flex flex-wrap gap-2">
          {onOpenDocuments && <Button variant="outline" disabled={pending} onClick={() => visitDossier(onOpenDocuments)}>Vérifier le classement</Button>}
          {onAddDocuments && <Button variant="outline" disabled={pending} onClick={() => visitDossier(onAddDocuments)}><Plus aria-hidden />Ajouter au dossier</Button>}
        </div>}
        <label className="grid gap-1">Note de décision (facultative)
          <Textarea disabled={pending} maxLength={320} rows={3} value={note} onChange={event => setNote(event.target.value)} />
        </label>
      </TaskDialogContent>}
    </Dialog>
  </>;
}
