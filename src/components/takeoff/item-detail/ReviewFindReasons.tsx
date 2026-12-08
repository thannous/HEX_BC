"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Chip, ChipRow } from "@/components/ui/chips";
import { Input } from "@/components/ui/input";
import { FIND_REASONS } from "@/lib/takeoff/unlisted-finds";

export type FindReason = keyof typeof FIND_REASONS;

/**
 * Why a find is dismissed, in large chips for a finger or a pen: one tap sends it. « Autre… » asks for the reason in the
 * person's words first. The same piece under a find and in the window's footer for the finds ticked.
 */
export function ReviewFindReasons({ count, busy, onDismiss, onCancel }: {
  count: number;
  busy: boolean;
  onDismiss: (reason: FindReason, detail?: string) => void;
  onCancel: () => void;
}) {
  const [other, setOther] = useState(false);
  const [detail, setDetail] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (other) field.current?.focus();
  }, [other]);
  const submitOther = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!busy && detail.trim()) onDismiss("other", detail.trim());
  };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">{count > 1 ? `Pourquoi écarter ces ${count} ouvrages ?` : "Pourquoi l’écarter ?"}</p>
        <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" disabled={busy} onClick={onCancel}>Annuler</Button>
      </div>
      <ChipRow label="Motif">
        {(Object.entries(FIND_REASONS) as [FindReason, string][]).map(([reason, label]) => reason === "other"
          ? <Chip key={reason} aria-pressed={other} disabled={busy} onClick={() => setOther(true)}>{label}…</Chip>
          : <Chip key={reason} disabled={busy} onClick={() => onDismiss(reason)}>{label}</Chip>)}
      </ChipRow>
      {other ? (
        <form className="flex min-w-0 flex-wrap items-end gap-2" onSubmit={submitOther}>
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
            <span>Précisez le motif</span>
            <Input value={detail} ref={field} required maxLength={300} disabled={busy} onChange={(event) => setDetail(event.target.value)} />
          </label>
          <Button type="submit" variant="outline" className="pointer-coarse:h-11" disabled={busy || !detail.trim()}>
            {count > 1 ? `Écarter (${count})` : "Écarter"}
          </Button>
        </form>
      ) : null}
    </div>
  );
}
