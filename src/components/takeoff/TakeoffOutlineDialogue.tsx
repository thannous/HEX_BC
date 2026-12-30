"use client";

import { MessageSquarePlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { TakeoffActionError } from "@/lib/takeoff/action-result";
import type { OutlineSection } from "@/lib/takeoff/estimate-outline";
import type { OutlineEditCommand } from "@/lib/takeoff/estimate-outline-draft";
import type { BranchDialogue } from "@/lib/takeoff/estimate-outline-dialogue";
import { decisionLabels, suggestDecision, type OutlineDecision } from "@/lib/takeoff/outline-decision";

export type SaveOutline = (command: OutlineEditCommand, expected: number) => Promise<void>;
type Controls = { revision: number; save?: SaveOutline; questionKey?: string };

function Message({ branch, question, initial, revision, save, focus }: Controls & {
  branch: string; question?: string; initial: string; focus?: boolean;
}) {
  const [form, setForm] = useState<{ value: string; expected: number; choice?: OutlineDecision } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const focused = useRef(false);
  useEffect(() => {
    if (!focus || focused.current || !input.current) return;
    focused.current = true;
    input.current.focus();
    input.current.scrollIntoView?.({ block: "center" });
  }, [focus]);
  if (!save) return null;
  if (!form && !question) return <Button size="sm" variant="link" className="px-0" onClick={() => setForm({ value: initial, expected: revision })}>
    <MessageSquarePlus aria-hidden="true" />{initial ? "Modifier la consigne" : "Donner une consigne à l'IA"}
  </Button>;
  const value = form?.value ?? "";
  const decision = form?.choice ?? suggestDecision(value);
  return <form className="space-y-2" onSubmit={async event => {
    event.preventDefault();
    if (!form || busy) return;
    setBusy(true);
    setError("");
    try {
      await save(question ? { kind: "answer", key: branch, question, text: value, decision } :
        { kind: "instruction", key: branch, text: value }, form.expected);
      setForm(null);
    } catch (reason) {
      setError(reason instanceof TakeoffActionError ? reason.message : "Message non enregistré. Réessayez.");
    } finally { setBusy(false); }
  }}>
    <label className="block space-y-1">
      <span className="text-xs font-medium">{question ? "Votre réponse" : "Consigne pour cette rubrique"}</span>
      <Textarea ref={input} data-outline-reply={focus || undefined} maxLength={600} required disabled={busy} className="min-h-16 p-2 text-sm" value={value}
        onChange={event => setForm({ value: event.target.value, expected: form?.expected ?? revision, choice: form?.choice })} />
    </label>
    {question && form && value.trim() && <label className="flex flex-wrap items-center gap-2 text-xs">
      Dans la structure
      <NativeSelect size="sm" wrapperClassName="w-full sm:w-auto" value={decision} disabled={busy}
        onChange={event => setForm({ ...form, choice: event.target.value as OutlineDecision })}>
        {Object.entries(decisionLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </NativeSelect>
    </label>}
    {error && <p role="alert">{error}</p>}
    {form && form.expected !== revision && <p role="alert">La rubrique a changé. Vérifiez le message avant de le confirmer.
      <Button size="sm" variant="link" type="button" onClick={() => setForm({ ...form, expected: revision })}>Garder mon texte</Button>
    </p>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" type="submit" disabled={busy || !value.trim() || value.trim() === initial || form?.expected !== revision}>
        {question ? "Répondre" : "Enregistrer la consigne"}
      </Button>
      {!question && <Button size="sm" variant="ghost" type="button" disabled={busy} onClick={() => setForm(null)}>Annuler</Button>}
    </div>
  </form>;
}

export function WorkDecision({ question: q, measured }: { question: BranchDialogue["questions"][number]; measured: boolean }) {
  const answer = q.answer;
  if (!answer?.decision) return null;
  const source = [q.source, q.page && "p. " + q.page, q.zone].filter(Boolean).join(" - ");
  return <Disclosure className="text-xs" label={<span className="text-muted-foreground">
    {measured ? decisionLabels[answer.decision] + (answer.reviewed ? " - Revu" : " - À vérifier") : source || "Décision du chiffreur"}
  </span>} count={<span className="text-primary">Répondu</span>} contentClassName="space-y-1 border-t-0 pt-0">
    <p>{q.question}</p>
    <p className="text-sm font-medium">{answer.text}</p>
    {measured && source && <p className="text-muted-foreground">{source}</p>}
    {answer.delivered && <p className="text-muted-foreground">Transmise à l&apos;IA</p>}
  </Disclosure>;
}

export function TakeoffOutlineDialogue({ node, ...controls }: Controls & { node: OutlineSection }) {
  const note = node.dialogue?.instruction;
  const state = (sent: boolean) => sent ? "Transmise à l'IA" : "Enregistrée pour la prochaine lecture";
  const first = node.dialogue?.questions.find(q => !q.answer)?.key;
  return <div className="space-y-2 py-1 text-sm wrap-anywhere">
    {node.dialogue?.questions.filter(q => !q.answer?.lineKey).map(q => <Disclosure key={q.key + (q.answer ? "-answered" : "")}
      defaultOpen={!q.answer && (controls.questionKey ?? first) === q.key}
      className="rounded-control border border-border bg-muted px-4 [&>button>span:first-of-type]:flex-1"
      label={<span className="font-semibold text-foreground">{q.work}</span>}
      count={<span className="text-xs text-primary">{q.answer?.conflict ? "À vérifier" : q.answer ? "Répondu" : "À trancher"}</span>}
      contentClassName="border-t-0 pt-0 pb-4">
      <div className="space-y-2 sm:pl-6">
        <p>{q.question}</p>
        <p className="text-xs text-muted-foreground">{[q.source, q.page && "p. " + q.page, q.zone].filter(Boolean).join(" - ")}</p>
        {q.answer ? <><p className="font-medium">{q.answer.text}</p>
          <p className="text-xs text-muted-foreground">{q.answer.conflict
            ? "Rattachement incertain. Vérifiez l'ouvrage sur le plan."
            : q.answer.reviewed === "dismissed" ? "Écarté en revue" : q.answer.delivered ? "Transmise à l'IA" : "Décision enregistrée"}</p></>
          : <Message {...controls} branch={node.key} question={q.key} initial="" focus={q.key === controls.questionKey} />}
      </div>
    </Disclosure>)}
    {note && <div className="space-y-1 border-l-2 border-primary pl-2">
      <p className="font-medium">Consigne à l&apos;IA</p>
      <p>{note.text}</p>
      <p className="text-xs text-muted-foreground">{state(note.delivered)}</p>
    </div>}
    <Message {...controls} branch={node.key} initial={note?.text ?? ""} />
  </div>;
}
