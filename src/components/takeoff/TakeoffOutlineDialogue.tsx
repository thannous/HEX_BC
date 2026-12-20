"use client";

import { MessageCircleQuestion, MessageSquarePlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { TakeoffActionError } from "@/lib/takeoff/action-result";
import type { OutlineSection } from "@/lib/takeoff/estimate-outline";
import type { OutlineEditCommand } from "@/lib/takeoff/estimate-outline-draft";

export type SaveOutline = (command: OutlineEditCommand, expected: number) => Promise<void>;
type Controls = { revision: number; save?: SaveOutline; questionKey?: string };

function Message({ branch, question, initial, revision, save, focus }: Controls & {
  branch: string; question?: string; initial: string; focus?: boolean;
}) {
  const [form, setForm] = useState<{ value: string; expected: number } | null>(null);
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
    <MessageSquarePlus aria-hidden="true" />{initial ? "Modifier la consigne" : "Donner une consigne à l’IA"}
  </Button>;
  const value = form?.value ?? "";
  return <form className="space-y-2" onSubmit={async event => {
    event.preventDefault();
    if (!form || busy) return;
    setBusy(true);
    setError("");
    try {
      await save(question ? { kind: "answer", key: branch, question, text: value } :
        { kind: "instruction", key: branch, text: value }, form.expected);
      setForm(null);
    } catch (reason) {
      setError(reason instanceof TakeoffActionError ? reason.message : "Message non enregistré. Réessayez.");
    } finally { setBusy(false); }
  }}>
    <label className="block space-y-1">
      <span className="text-xs font-medium">{question ? "Votre réponse" : "Consigne pour cette rubrique"}</span>
      <Textarea ref={input} maxLength={600} required disabled={busy} className="min-h-16 p-2 text-sm" value={value}
        onChange={event => setForm({ value: event.target.value, expected: form?.expected ?? revision })} />
    </label>
    {error && <p role="alert">{error}</p>}
    {form && form.expected !== revision && <p role="alert">La rubrique a changé. Vérifiez le message avant de le confirmer.
      <Button size="sm" variant="link" type="button" onClick={() => setForm({ value, expected: revision })}>Garder mon texte</Button>
    </p>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" type="submit" disabled={busy || !value.trim() || value.trim() === initial || form?.expected !== revision}>
        {question ? "Répondre" : "Enregistrer la consigne"}
      </Button>
      {!question && <Button size="sm" variant="ghost" type="button" disabled={busy} onClick={() => setForm(null)}>Annuler</Button>}
    </div>
  </form>;
}

export function TakeoffOutlineDialogue({ node, ...controls }: Controls & { node: OutlineSection }) {
  const note = node.dialogue?.instruction;
  const state = (sent: boolean) => sent ? "Transmise à l’IA · lecture reçue" : "Enregistrée · en attente d’une prochaine lecture";
  return <div className="space-y-2 py-1 text-sm wrap-anywhere">
    {node.dialogue?.questions.map(q => <div key={q.key} className="space-y-2 rounded-control border border-border bg-muted p-4">
      <p className="flex items-center gap-2 font-semibold"><MessageCircleQuestion aria-hidden="true" className="size-4 shrink-0" />
        {q.answer ? "Arbitrage du chiffreur" : "Question de l’IA"}</p>
      <p className="text-xs text-muted-foreground">{[q.work, q.source, q.page && "p. " + q.page, q.zone].filter(Boolean).join(" · ")}</p>
      <p>{q.question}</p>
      {q.answer ? <><p className="font-medium">{q.answer.text}</p>
        <p className="text-xs text-muted-foreground">{state(q.answer.delivered)} · Relevé initial à revoir</p></>
        : <Message {...controls} branch={node.key} question={q.key} initial="" focus={q.key === controls.questionKey} />}
    </div>)}
    {note && <div className="space-y-1 border-l-2 border-primary pl-2">
      <p className="font-medium">Consigne à l’IA</p>
      <p>{note.text}</p>
      <p className="text-xs text-muted-foreground">{state(note.delivered)}</p>
    </div>}
    <Message {...controls} branch={node.key} initial={note?.text ?? ""} />
  </div>;
}
