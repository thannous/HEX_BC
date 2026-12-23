"use client";

import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import { Plus, SquareDashedMousePointer } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { OBJECT_BOOK_LIMITS, type ObjectBook } from "@/lib/takeoff/object-reading/contracts";
import { newObjectKind } from "@/lib/takeoff/object-reading/screen";
import { cn } from "@/lib/utils";
import { ExamplePicture } from "./ExamplePicture";
import type { ObjectExample, ObjectKindDraft } from "./useObjectBook";

/** How long the row just framed or added stays lit. */
const LIT_MS = 1_600;

/** The book at a glance: one row per kind, its picture, its poste, whether it is counted. */
export function ObjectBookPanel({ book, posteLabel, picture, readOnly, lit, onLit, onOpen, onFrame, onChange }: {
  book: ObjectBook;
  posteLabel: (itemId: string | null) => string | null;
  picture: (example: ObjectExample) => string | null | undefined;
  readOnly: boolean;
  /** The kind just framed or added: its row is found at a glance. */
  lit: string | null;
  onLit: (key: string | null) => void;
  onOpen: (key: string) => void;
  onFrame: (key: string) => void;
  onChange: (next: (book: ObjectBook) => ObjectBook) => void;
}) {
  // One at a time: the first kind counted without a picture is the next thing to do.
  const next = readOnly ? undefined : book.kinds.find(({ enabled, examples }) => enabled && examples.length === 0)?.key;
  return (
    <>
      <ul aria-label="Sortes d’objets" className="divide-y divide-border-subtle">
        {book.kinds.map((kind) => (
          <KindRow key={kind.key} kind={kind} poste={posteLabel(kind.itemId)} picture={picture} readOnly={readOnly} next={next === kind.key} lit={lit === kind.key} onSeen={() => onLit(null)}
            onOpen={() => onOpen(kind.key)} onFrame={() => onFrame(kind.key)}
            onCount={(enabled) => onChange((now) => ({ ...now, kinds: now.kinds.map((entry) => (entry.key === kind.key ? { ...entry, enabled } : entry)) }))} />
        ))}
      </ul>
      {readOnly || book.kinds.length >= OBJECT_BOOK_LIMITS.kinds ? null : (
        <AddKind kinds={book.kinds} onAdd={(kind) => { onChange((now) => ({ ...now, kinds: [...now.kinds, kind] })); onLit(kind.key); }} />
      )}
    </>
  );
}

function KindRow({ kind, poste, picture, readOnly, next, lit, onSeen, onOpen, onFrame, onCount }: {
  kind: ObjectKindDraft;
  poste: string | null;
  picture: (example: ObjectExample) => string | null | undefined;
  readOnly: boolean;
  next: boolean;
  lit: boolean;
  onSeen: () => void;
  onOpen: () => void;
  onFrame: () => void;
  onCount: (enabled: boolean) => void;
}) {
  const row = useRef<HTMLLIElement>(null), name = useRef<HTMLButtonElement>(null);
  const seen = useEffectEvent(onSeen);
  useEffect(() => {
    if (!lit) return;
    row.current?.scrollIntoView?.({ block: "nearest" });
    name.current?.focus({ preventScroll: true });
    const timer = window.setTimeout(() => seen(), LIT_MS);
    return () => window.clearTimeout(timer);
  }, [lit]);
  const [example] = kind.examples;
  // A poste named like its kind adds nothing under its name.
  const under = next ? "Montrez-en un" : poste === kind.label ? null : poste;
  return (
    <li ref={row} data-kind={kind.key} className={cn("flex items-center gap-2 py-1 transition-colors duration-500 motion-reduce:transition-none", lit && "bg-primary/10")}>
      {example ? <ExamplePicture picture={picture(example)} label="" className="size-12" /> : (
        <Button variant="outline" disabled={readOnly} aria-label={`Encadrer un exemple de ${kind.label}`} title="Encadrer un exemple" onClick={onFrame}
          className={cn("size-12 border-dashed bg-transparent p-0 hover:border-primary hover:text-primary", next ? "border-primary text-primary" : "border-border-strong text-muted-foreground")}>
          <SquareDashedMousePointer aria-hidden="true" className="size-5" />
        </Button>
      )}
      <Button ref={name} variant="ghost" onClick={onOpen} className={cn("h-auto min-h-12 min-w-0 flex-1 shrink flex-col items-stretch justify-center gap-0 px-1 text-start font-normal whitespace-normal text-foreground", !kind.enabled && "opacity-60")}>
        <span className="line-clamp-2 text-sm leading-snug font-medium">{kind.label}</span>
        {under ? <span className="truncate text-xs text-muted-foreground">{under}</span> : null}
      </Button>
      <label className="grid size-11 shrink-0 cursor-pointer place-items-center">
        <input type="checkbox" className="size-5 accent-primary" aria-label={`Compter ${kind.label}`} checked={kind.enabled} disabled={readOnly} onChange={(event) => onCount(event.target.checked)} />
      </label>
    </li>
  );
}

function AddKind({ kinds, onAdd }: { kinds: readonly ObjectKindDraft[]; onAdd: (kind: ObjectKindDraft) => void }) {
  const [name, setName] = useState<string | null>(null);
  if (name === null) {
    return <Button variant="ghost" className="mt-2 pointer-coarse:min-h-11" leftIcon={<Plus aria-hidden="true" />} onClick={() => setName("")}>Ajouter une sorte</Button>;
  }
  const kind = newObjectKind(name, kinds), taken = name.trim() !== "" && kind === null;
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (kind) { setName(null); onAdd(kind); }
  };
  return (
    <form className="mt-2 grid gap-1" onSubmit={add}>
      <div className="flex gap-2">
        <Input autoFocus size="lg" className="min-w-0 flex-1" aria-label="Nom de la sorte" placeholder="Extincteur, ventouse…" maxLength={OBJECT_BOOK_LIMITS.label} value={name}
          aria-invalid={taken || undefined} onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setName(null); } }} />
        <Button type="submit" size="lg" className="pointer-coarse:min-h-11" disabled={!kind}>Ajouter</Button>
      </div>
      {taken ? <p role="alert" className="text-xs text-danger">Cette sorte est déjà dans le carnet.</p> : null}
    </form>
  );
}
