"use client";

import { useEffect, useEffectEvent, useId, useState } from "react";
import { SquareDashedMousePointer, Trash2 } from "lucide-react";

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Field, FieldLabel } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Textarea } from "@/components/ui/textarea";
import { exampleKey, OBJECT_BOOK_LIMITS } from "@/lib/takeoff/object-reading/contracts";
import { ExamplePicture } from "./ExamplePicture";
import { PostePicker, type CountedPostes } from "./PostePicker";
import type { ObjectExample, ObjectKindDraft } from "./useObjectBook";

/** A text of the book, kept when the person leaves it: what they empty, but may not, comes back as it was. */
function KeptText({ label, value, max, mayBeEmpty = false, readOnly, onKeep }: {
  label: string; value: string; max: number; mayBeEmpty?: boolean; readOnly: boolean; onKeep: (text: string) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const keep = () => {
    const text = draft?.trim();
    setDraft(null);
    if (text !== undefined && text !== value && (text || mayBeEmpty)) onKeep(text);
  };
  const leave = useEffectEvent(keep);
  // A tablet leaves the focus where it is when a button is tapped: what was typed is kept as the field goes.
  useEffect(() => () => leave(), []);
  return (
    <Field className="min-w-0 flex-1 gap-1">
      <FieldLabel htmlFor={id} className="text-xs text-muted-foreground">{label}</FieldLabel>
      <Textarea id={id} value={draft ?? value} maxLength={max} readOnly={readOnly} className="min-h-11 px-4 py-2 text-sm" onBlur={keep} onChange={(event) => setDraft(event.target.value)} />
    </Field>
  );
}

/** One kind of the book: what it looks like and the poste it feeds; what is counted and what is not, folded away. */
export function ObjectKindEditor({ projectId, jobId, kind, postes, picture, readOnly, onChange, onFrame, onRemove }: {
  projectId: string;
  jobId: string;
  kind: ObjectKindDraft;
  postes: CountedPostes;
  picture: (example: ObjectExample) => string | null | undefined;
  readOnly: boolean;
  /** Over the kind as it is when the change is made: a text is kept after what else was touched. */
  onChange: (change: (kind: ObjectKindDraft) => Partial<ObjectKindDraft>) => void;
  onFrame: () => void;
  onRemove: () => void;
}) {
  const full = kind.examples.length >= OBJECT_BOOK_LIMITS.examplesPerKind;
  return (
    <>
      {kind.examples.length > 0 ? (
        <ul aria-label="Exemples" className="grid gap-4">
          {kind.examples.map((example, index) => {
            const key = exampleKey(example);
            return (
              <li key={key} className="flex items-start gap-2">
                <ExamplePicture picture={picture(example)} label={`Exemple ${index + 1}`} className="size-16" />
                {/* An example says its kind's name until something is added to it. */}
                <KeptText label="Précision (facultatif)" value={example.sentence === kind.label ? "" : example.sentence} max={OBJECT_BOOK_LIMITS.sentence} mayBeEmpty readOnly={readOnly}
                  onKeep={(sentence) => onChange(({ label, examples }) => ({ examples: examples.map((entry) => (exampleKey(entry) === key ? { ...entry, sentence: sentence || label } : entry)) }))} />
                {readOnly ? null : <IconButton label={`Retirer l’exemple ${index + 1}`} size="icon-lg" className="self-end pointer-coarse:size-11" icon={<Trash2 aria-hidden="true" />}
                  onClick={() => onChange(({ examples }) => ({ examples: examples.filter((entry) => exampleKey(entry) !== key) }))} />}
              </li>
            );
          })}
        </ul>
      ) : null}
      {readOnly || full ? null : (
        <Button variant={kind.examples.length > 0 ? "outline" : "primary"} size="lg" className="pointer-coarse:min-h-11" leftIcon={<SquareDashedMousePointer aria-hidden="true" />} onClick={onFrame}>
          Encadrer un exemple
        </Button>
      )}
      <Field className="gap-1">
        <span className="text-xs text-muted-foreground">Poste</span>
        {readOnly ? <p className="text-sm">{postes.label(kind.itemId) ?? "Sans poste"}</p>
          : <PostePicker projectId={projectId} jobId={jobId} kind={kind.label} value={kind.itemId} postes={postes} onPick={(itemId) => onChange(() => ({ itemId }))} />}
      </Field>
      <Disclosure label="Régler cette sorte" contentClassName="grid gap-4">
        <KeptText label="Nom" value={kind.label} max={OBJECT_BOOK_LIMITS.label} readOnly={readOnly}
          onKeep={(label) => onChange((now) => ({ label, examples: now.examples.map((entry) => (entry.sentence === now.label ? { ...entry, sentence: label } : entry)) }))} />
        <KeptText label="On compte" value={kind.counts} max={OBJECT_BOOK_LIMITS.rule} readOnly={readOnly} onKeep={(counts) => onChange(() => ({ counts }))} />
        <KeptText label="On ne compte pas" value={kind.excludes} max={OBJECT_BOOK_LIMITS.rule} mayBeEmpty readOnly={readOnly} onKeep={(excludes) => onChange(() => ({ excludes }))} />
        {readOnly ? null : (
          <AlertDialog>
            <AlertDialogTrigger render={<Button variant="ghost" className="justify-self-start text-danger pointer-coarse:min-h-11" leftIcon={<Trash2 aria-hidden="true" />} />}>Retirer du carnet</AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader><AlertDialogTitle>Retirer « {kind.label} » et ses exemples ?</AlertDialogTitle></AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Annuler</AlertDialogCancel>
                <AlertDialogAction onClick={onRemove}>Retirer</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </Disclosure>
    </>
  );
}
