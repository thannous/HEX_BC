"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { ExternalLink, FileSearch } from "lucide-react";
import { updateAffaireRegisterEntryStatusAction } from "@/app/dashboard/affaires/_actions/register";
import { useToast } from "@/components/feedback/toast-provider";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import type { AffaireRegisterEntry, RegisterAnswerSource } from "@/lib/affaires/register";
import { documentSlots, documentStatus, outstandingChoices } from "@/lib/affaires/register-documents";
import { clientSuggestion, registerAnswerTool } from "@/lib/affaires/register-answer";
import type { AffaireRegisterCardProps } from "./registerTypes";
import { accepted } from "@/lib/http/action-refusal";
import { getErrorMessage } from "./registerViewModel";

const RegisterPlanCheckDialog = dynamic(() => import("./RegisterPlanCheckDialog"), { ssr: false });

type Props = Pick<AffaireRegisterCardProps, "projectId" | "versionId" | "briefContext"> & {
  entry: AffaireRegisterEntry;
  sources: DossierDocument[];
  answer: string;
  synced?: RegisterAnswerSource;
  onAnswer: (answer: string, source?: RegisterAnswerSource) => void;
  disabled: boolean;
};

export function RegisterAnswer({ projectId, versionId, briefContext, entry, sources, answer, synced, onAnswer, disabled }: Props) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [check, setCheck] = useState(false);
  const missing = entry.kind === "missing_piece";
  const retained = entry.documentDecision ?? entry.previousSchedules;
  const targets = documentSlots(entry.code).filter((_, i) => {
    const choice = retained?.choices[i];
    return !choice || choice.reason === "pending" || choice.reason === "waiting";
  });
  const reviewingPair = missing && entry.previousSchedules && !targets.length;
  const tool = missing ? "other" : registerAnswerTool(entry.text);
  const client = briefContext?.clientName?.trim();
  const plans = missing ? [] : sources.filter(doc => doc.detectedCategory === "plans");
  const pdfs = plans.filter(doc => /\.pdf$/i.test(doc.fileName));
  const title = tool === "revision" ? "Vérifier l’indice" : tool === "reference" ? "Lire le cartouche"
    : pdfs.length > 1 ? "Comparer les plans" : "Examiner le plan";
  const preparation = affaireTakeoffZoneHref(projectId, { step: "plans" });
  const blocked = disabled || pending;
  function submit() {
    if (blocked || !answer.trim() || answer.length > 320) return;
    setError("");
    start(async () => {
      try {
        const documents = missing ? outstandingChoices(entry.code, retained?.choices,
          { reason: "answered", answer: answer.trim() }) : undefined;
        accepted(await updateAffaireRegisterEntryStatusAction({
          projectId, versionId, entryId: entry.id, status: documents ? documentStatus(documents) : "validated",
          ...(documents && { documents }),
          ...(synced && { answerSource: synced }),
          comment: documents ? retained?.comment ?? null : answer.trim(), expectedUpdatedAt: entry.updatedAt,
        }));
        toast.success({ title: "Réponse enregistrée", description: "Décision ajoutée à l’historique." });
        router.refresh();
      } catch (cause) {
        setError(getErrorMessage(cause));
      }
    });
  }
  if (reviewingPair) return <p className="text-sm">Deux décisions antérieures. Vérifiez chaque pièce avant de les modifier.</p>;
  return <div className="grid min-w-0 gap-2 text-sm">
    {tool === "client" ? <div className="reg-evidence">
      <span>Client de la fiche · <strong>{client || "Non renseigné"}</strong></span>
      <div className="flex flex-wrap gap-2">
        {client && (!answer || (synced?.kind === "client" && synced.name !== client)) && <Button size="sm" variant="outline" disabled={blocked}
          onClick={() => { onAnswer("Client confirmé sur la fiche · " + client, { kind: "client", name: client }); }}>Reprendre ce client</Button>}
        {briefContext?.onEditClient && <Button size="sm" variant="outline" disabled={blocked}
          onClick={() => briefContext.onEditClient?.(clientSuggestion(entry.text))}>
          {client ? "Modifier la fiche client" : "Renseigner le client sur la fiche"}</Button>}
      </div>
    </div> : plans.length > 0 && <div className="flex flex-wrap items-center gap-2">
      {!!pdfs.length && <Button variant="outline" size="sm" disabled={blocked} onClick={() => setCheck(true)}>
        <FileSearch aria-hidden />{title}
      </Button>}
      {briefContext?.takeoffEnabled && <a className="inline-flex items-center gap-1 text-primary underline" href={preparation}
        target="_blank" rel="noreferrer">Ouvrir le métré <ExternalLink size={14} aria-hidden /></a>}
    </div>}
    <label htmlFor={id} className="font-medium">Votre réponse</label>
    <Textarea id={id} rows={3} maxLength={320} value={answer} disabled={blocked}
      placeholder={missing ? "Ex. Le descriptif du marché suffit pour chiffrer." : "Indiquez le choix retenu et ce qui le justifie."} aria-describedby={id + "-hint"}
      onChange={event => onAnswer(event.target.value)} />
    <p id={id + "-hint"} className="text-xs text-muted-foreground" aria-live="polite">
      {missing ? (entry.code === "missing_bpu_dqe"
        ? targets.length === 1 ? "Réponse pour le " + targets[0] + " uniquement. L’autre décision est conservée."
          : "Réponse commune au BPU et au DQE. Pour des réponses différentes, détaillez chaque pièce."
        : "Une réponse suffit pour traiter le point. Elle ne déclare pas la pièce reçue.")
        : synced?.kind === "takeoff" ? "Enregistré dans le métré. Confirmez la réponse pour clôturer ce point."
        : synced?.kind === "client" && synced.name !== client ? "Le client a changé. Reprenez la valeur de la fiche avant de confirmer."
        : tool === "client" ? "Cette réponse sera conservée au registre. Le client se modifie sur la fiche."
        : entry.scopeType === "project" ? "La prochaine synthèse du brief relira cette réponse. Les mesures sur plan restent à valider séparément."
        : "La réponse et son auteur seront conservés dans l’historique."}
    </p>
    {error && <p role="alert" className="text-danger">{error}</p>}
    {(missing || !!answer.trim()) && <Button size="sm" className="justify-self-start" onClick={submit} disabled={blocked || !answer.trim() || answer.length > 320}>
      {pending ? "Enregistrement…" : missing && !answer.trim() ? "Marquer comme traité" : "Enregistrer la réponse et traiter"}
    </Button>}
    {check && <RegisterPlanCheckDialog projectId={projectId} entry={entry} pdfs={pdfs} title={title}
      initial={answer} takeoff={!!briefContext?.takeoffEnabled} onClose={() => setCheck(false)}
      onChoose={(value, revision) => { onAnswer(value, revision ? { kind: "takeoff", revision } : undefined); setCheck(false); }} />}
  </div>;
}
