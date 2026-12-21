"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { TakeoffPreparation } from "@/lib/takeoff/preparation";

/**
 * One row, always shown, to add a point the plans do not say: the question, the piece it concerns (all of them by
 * default), « Ajouter ». A point added by hand is a reservation: answered, kept in reserve or set out of scope.
 */
export function TakeoffPreparationQuestionInput({ draft, onChange, target, onDirty }: {
  onDirty?: (value: boolean) => void;
  target?: { id: string; page: number };
  draft: TakeoffPreparation;
  onChange: (draft: TakeoffPreparation) => void;
}) {
  const [question, setQuestion] = useState("");
  const [sourceId, setSourceId] = useState("");
  const add = () => {
    if (!question.trim()) return;
    onChange({ ...draft, unknowns: [...draft.unknowns, { id: `manual:${crypto.randomUUID()}`, question: question.trim(), impact: "reservation",
      status: "open", answer: null, responsible: null, source_document_id: target?.id ?? (sourceId || null), page: target?.page ?? null }],
      conventions: { ...draft.conventions, confirmed: false } });
    setQuestion("");
    onDirty?.(false);
  };
  return <div className="takeoff-prep-add-point">
    <Input aria-label="Nouveau point à préciser" placeholder="Ex. Attentes en gaine au lot plomberie ?" value={question} maxLength={4000}
      className="takeoff-prep-add-point-question pointer-coarse:h-11" onChange={(event) => { setQuestion(event.target.value); onDirty?.(!!event.target.value); }}
      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add(); } }} />
    {!target && <NativeSelect aria-label="Pièce concernée" value={sourceId} className="takeoff-prep-add-point-piece pointer-coarse:h-11"
      onChange={(event) => setSourceId(event.target.value)}>
      <option value="">Toutes les pièces</option>
      {draft.sources.map((source) => <option key={source.document_id} value={source.document_id}>{source.document_name}</option>)}
    </NativeSelect>}
    <Button type="button" variant="outline" className="pointer-coarse:h-11" disabled={!question.trim()} onClick={add}>Ajouter</Button>
  </div>;
}
