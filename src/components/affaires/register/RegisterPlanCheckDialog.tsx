"use client";

import { clientText } from "@/lib/text/client-text";
import { useEffect, useState, useTransition } from "react";
import { applyRegisterPlanDecisionAction, readRegisterPlansAction } from "@/app/dashboard/affaires/_actions/register-plans";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { affaireIntakeFileUrl } from "@/lib/affaires/intake";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import type { AffaireRegisterEntry } from "@/lib/affaires/register";
import { registerAnswerTool, type RegisterPlanCheck } from "@/lib/affaires/register-answer";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { IntakePdfPreview } from "../IntakePdfPreview";
import { getErrorMessage } from "./registerViewModel";

type Props = {
  projectId: string; entry: AffaireRegisterEntry; pdfs: DossierDocument[]; title: string;
  initial: string; takeoff: boolean; onClose: () => void; onChoose: (answer: string, revision: number | null) => void;
};

export default function RegisterPlanCheckDialog({ projectId, entry, pdfs, title, initial, takeoff, onClose, onChoose }: Props) {
  const [check, setCheck] = useState<RegisterPlanCheck>();
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const recordedIndex = initial.match(/^Indice retenu (?:· |: )(.{1,40}?)(?: — |\n|$)/u);
  const [text, setText] = useState(recordedIndex ? initial.slice(recordedIndex[0].length) : initial);
  const [index, setIndex] = useState(recordedIndex?.[1] ?? "");
  const [visible, setVisible] = useState(() => pdfs.slice(0, 2).map(pdf => pdf.documentId));
  const { id: entryId, updatedAt: expectedUpdatedAt } = entry;
  useEffect(() => {
    if (!takeoff) return;
    let active = true;
    void readRegisterPlansAction({ projectId, entryId, expectedUpdatedAt }).then(unwrapTakeoffActionResult)
      .then(result => { if (active) setCheck(result); })
      .catch(cause => { if (active) setError(getErrorMessage(cause)); });
    return () => { active = false; };
  }, [projectId, entryId, expectedUpdatedAt, takeoff]);

  const tool = registerAnswerTool(entry.text);
  const revision = tool === "revision";
  const current = revision ? (check?.plans.length === 1 ? check.plans[0].revision : null) : check?.answer;
  const answer = [revision && index.trim() ? "Indice retenu : " + index.trim() : "", text.trim()].filter(Boolean).join("\n");
  const usable = !!answer && answer.length <= 320 && !pending;
  const canApply = check && !check.reason && !check.locked && check.revision && (!revision || index.trim());
  const choices = check?.plans.filter(plan => plan.measure) ?? [];
  function apply() {
    if (!canApply || !usable || !check?.revision) return;
    const { revision: expected, fingerprint } = check;
    start(async () => {
      try {
        const saved = unwrapTakeoffActionResult(await applyRegisterPlanDecisionAction({
          projectId, entryId, expectedUpdatedAt, revision: expected, fingerprint, answer,
          ...(revision && { index: index.trim() }),
        }));
        onChoose(answer, saved.revision);
      } catch (cause) {
        setError(getErrorMessage(cause));
      }
    });
  }

  return <Dialog open onOpenChange={open => { if (!open && !pending) onClose(); }}>
    <DialogContent size="plan" className="flex flex-col overflow-auto">
      <DialogHeader className="shrink-0 pr-8">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{entry.text}</DialogDescription>
      </DialogHeader>
      <div className={"grid min-h-80 flex-1 gap-2 " + (visible.length > 1 ? "grid-rows-2 lg:grid-cols-2 lg:grid-rows-1" : "")}>
        {visible.map((id, position) => {
          const pdf = pdfs.find(file => file.documentId === id)!;
          return <div key={id} className="flex min-h-0 min-w-0 flex-col gap-1">
            {pdfs.length > 2 ? <NativeSelect aria-label={"Plan " + (position + 1)} value={id}
              onChange={event => setVisible(visible.map((value, i) => position === i ? event.target.value : value))}>
              {pdfs.map(file => <option key={file.documentId} value={file.documentId}
                disabled={file.documentId !== id && visible.includes(file.documentId)}>{file.fileName}</option>)}
            </NativeSelect> : <strong className="truncate text-sm" title={pdf.fileName}>{pdf.fileName}</strong>}
            <IntakePdfPreview url={affaireIntakeFileUrl(projectId, id, "preview")} name={pdf.fileName} />
          </div>;
        })}
      </div>
      <div className="grid shrink-0 gap-2 text-sm">
        {current && <div className="flex flex-wrap items-center gap-2">
          <span className="wrap-anywhere">{revision ? "Indice du métré" : "Réponse du métré"} - {current}</span>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => revision ? setIndex(current) : setText(current)}>
            Reprendre cette valeur
          </Button>
        </div>}
        {tool === "comparison" && choices.length > 1 && <div className="flex flex-wrap items-center gap-2">
          <span>Pour les ouvrages communs uniquement</span>
          {choices.map(plan => <Button size="sm" variant="outline" key={plan.id} className="max-w-full" disabled={pending}
            onClick={() => setText("Compter les ouvrages communs une seule fois sur « " + plan.name + " ». Garder les autres plans pour les compléments.")}>
            <span className="truncate">Priorité à {plan.name}</span>
          </Button>)}
          <Button size="sm" variant="outline" disabled={pending} onClick={() => setText("Aucun ouvrage commun après comparaison des plans.")}>
            Aucun recouvrement
          </Button>
        </div>}
        <div className="flex flex-wrap items-end gap-2">
          {revision && <label className="grid gap-1">Indice vérifié
            <Input className="w-36" value={index} maxLength={40} disabled={pending} onChange={e => setIndex(e.target.value)} />
          </label>}
          <label className="grid min-w-48 flex-1 gap-1">{tool === "reference" ? "Référence retenue et source" : revision ? "Justification" : "Résultat du contrôle"}
            <Textarea value={text} rows={2} maxLength={320} disabled={pending} onChange={event => setText(event.target.value)} />
          </label>
          <Button size="sm" variant="outline" disabled={!usable} onClick={() => onChoose(answer, check?.revision && !check.reason && current && (revision ? current === index.trim() : current === answer) ? check.revision : null)}>Reporter dans la réponse</Button>
          {takeoff && <Button size="sm" disabled={!usable || !canApply} onClick={apply}>
            {pending ? "Enregistrement…" : revision ? "Appliquer l'indice au métré" : "Transmettre au métré"}
          </Button>}
        </div>
        {takeoff && <p className="text-xs text-muted-foreground">{check?.reason ? clientText(check.reason) :
          (!check ? (error ? "Métré indisponible." : "Lecture du métré…") : check.locked ? "Métré déjà confirmé. Sa préparation reste inchangée." : revision
            ? "Seul l'indice du plan sera modifié."
            : "La consigne sera enregistrée dans les points du métré. Les zones et les quantités restent inchangées.")}</p>}
        {answer.length > 320 && <p role="alert">Limitez la réponse à 320 caractères, indice compris.</p>}
        {error && <p className="text-danger" role="alert">{error}</p>}
      </div>
    </DialogContent>
  </Dialog>;
}
