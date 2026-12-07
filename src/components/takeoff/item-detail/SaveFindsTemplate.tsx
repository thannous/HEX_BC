"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { listPersonalTemplatesForFindsAction, saveFindsPersonalTemplateAction } from "@/app/dashboard/takeoff/gabarits/actions";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { findsTemplateArticlesSchema, type FindsTemplateArticle, type FindsTemplateSave } from "@/lib/takeoff/finds-template";

type Target = { id: string; revision: number; title: string };

export function SaveFindsTemplate({ viewerKey, lines, disabled, onSavingChange }: {
  viewerKey: string;
  lines: readonly FindsTemplateArticle[];
  disabled?: boolean;
  onSavingChange?: (saving: boolean) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [targets, setTargets] = useState<Target[] | null>(null);
  const [destination, setDestination] = useState("new");
  const [title, setTitle] = useState("");
  const [readError, setReadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState<{ title: string; articleCount: number } | null>(null);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState<FindsTemplateSave | null>(null);
  const submitting = useRef(false);
  const disclosure = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const existing = targets?.find((target) => target.id === destination);
  const validation = findsTemplateArticlesSchema.safeParse(lines);
  const canSave = !disabled && !saving && (!!retry || (validation.success && (destination === "new" ? !!title.trim() : !!existing && !reading && !readError)));

  useEffect(() => {
    if (open) heading.current?.focus();
  }, [open]);

  async function loadTargets() {
    setReading(true);
    setReadError("");
    try {
      const response = await listPersonalTemplatesForFindsAction(viewerKey);
      if (!response.ok) {
        setReadError(response.error.message);
        return;
      }
      setTargets(response.data);
      setDestination((current) => response.data.some(({ id: targetId }) => targetId === current) ? current : "new");
    } catch {
      setReadError("Impossible de charger vos gabarits personnels.");
    } finally {
      setReading(false);
    }
  }

  async function save() {
    if (!canSave || submitting.current) return;
    const request: FindsTemplateSave | null = retry ?? (validation.success ? {
      intent: crypto.randomUUID(), articles: validation.data,
      destination: existing ? { kind: "existing", id: existing.id, revision: existing.revision } : { kind: "new", title: title.trim() },
    } : null);
    if (!request) return;
    submitting.current = true;
    setSaving(true);
    onSavingChange?.(true);
    setSaveError("");
    try {
      const response = await saveFindsPersonalTemplateAction(viewerKey, request);
      if (!response.ok) {
        setSaveError(response.error.message);
        setRetry(response.error.retryable ? request : null);
        if (response.error.status === 409 && request.destination.kind === "existing") await loadTargets();
        return;
      }
      setSaved(response.data);
      setRetry(null);
      setOpen(false);
      setTitle("");
      setTargets(null);
      setDestination("new");
      disclosure.current?.focus();
    } catch {
      setRetry(request);
      setSaveError("La réponse d’enregistrement n’est pas arrivée. Réessayez pour renvoyer la même demande.");
    } finally {
      submitting.current = false;
      setSaving(false);
      onSavingChange?.(false);
    }
  }

  const count = retry?.articles.length ?? lines.length;
  return (
    <div className="space-y-2">
      <Button ref={disclosure} type="button" size="sm" variant="outline" disabled={!open && (disabled || (!retry && lines.length === 0))}
        aria-expanded={open} aria-controls={`${id}-details`} onClick={() => {
          if (open) {
            setOpen(false);
            return;
          }
          setOpen(true);
          setSaved(null);
          if (!targets && !reading && !retry) void loadTargets();
        }}>{open ? "Fermer le gabarit" : retry ? "Reprendre l’enregistrement du gabarit" : "Enregistrer en gabarit personnel"}</Button>
      <section hidden={!open} id={`${id}-details`} aria-labelledby={`${id}-title`} className="space-y-2 rounded-tag border p-4 text-sm">
        <h3 ref={heading} tabIndex={-1} id={`${id}-title`} className="font-medium">Gabarit personnel</h3>
        <p className="text-muted-foreground">{count} article{count !== 1 ? "s" : ""} dans la famille « Articles du Labo ».</p>
        {(targets?.length ?? 0) > 0 && <label className="block space-y-1">
          <span>Destination</span>
          <NativeSelect value={destination} disabled={disabled || saving || !!retry || reading} onChange={(event) => setDestination(event.target.value)}>
            <option value="new">Nouveau gabarit</option>
            {targets?.map((target) => <option key={target.id} value={target.id}>{target.title}</option>)}
          </NativeSelect>
        </label>}
        {destination === "new" && <label className="block space-y-1">
          <span>Nom du gabarit</span>
          <Input value={title} maxLength={120} disabled={disabled || saving || !!retry} onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void save(); } }} />
        </label>}
        {reading && <p role="status" className="text-muted-foreground">Chargement de vos gabarits…</p>}
        {readError && <>
          <p role="status" className="text-muted-foreground">{readError}</p>
          <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => void loadTargets()}>Recharger les gabarits</Button>
        </>}
        {!retry && !validation.success && <p role="status" className="text-muted-foreground">{validation.error.issues[0]?.message}</p>}
        {saveError && <Alert variant="danger">{saveError}</Alert>}
        <Button type="button" size="sm" disabled={!canSave} onClick={() => void save()}>
          {saving ? "Enregistrement…" : retry ? "Réessayer l’enregistrement" : "Enregistrer le gabarit"}
        </Button>
      </section>
      {saved && <p role="status" className="text-sm">
        {saved.articleCount === 1 ? "1 article enregistré" : `${saved.articleCount} articles enregistrés`} dans « {saved.title} ».{" "}
        <Link href="/dashboard/takeoff/gabarits" target="_blank" rel="noreferrer" className="underline">Mes gabarits</Link>
      </p>}
    </div>
  );
}
