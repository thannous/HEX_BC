"use client";

import { useEffect, useId, useState, useTransition } from "react";
import useSWR from "swr";
import { readCategoryCodes, saveSheetCode } from "@/app/dashboard/admin/nomenclature/actions";
import { codePattern, codeSuggestions, type Entity } from "@/app/dashboard/admin/nomenclature/model";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { notifyCodeChange, observeCodeChanges } from "./code-changes";

export function useCategoryCodes(kind: Entity["kind"]) {
  const user = useOptionalUserContext();
  const tenantId = user?.profile?.tenant_role === "admin" ? user.tenantId : null;
  const { data, mutate, error } = useSWR(
    tenantId ? ["document-codes", tenantId, user?.profile?.id, kind] : null,
    () => readCategoryCodes(tenantId!, kind),
    { revalidateOnFocus: true, keepPreviousData: false },
  );
  useEffect(() => {
    if (tenantId) return observeCodeChanges(tenantId, () => { void mutate(); });
  }, [tenantId, mutate]);
  return { tenantId, data, mutate, error };
}

const labels = { project: "Code affaire", supplier: "Code fournisseur", customer: "Code client" };

type FieldProps = { entity: Entity; onDirtyChange?: (dirty: boolean) => void };

export function SheetCode(props: FieldProps) {
  const tenantId = useOptionalUserContext()?.tenantId;
  return <CodeEditor key={tenantId + ":" + props.entity.kind + ":" + props.entity.id} {...props} />;
}

function CodeEditor({ entity, onDirtyChange }: FieldProps) {
  const { data, tenantId, mutate, error } = useCategoryCodes(entity.kind);
  const id = useId();
  const [draft, setDraft] = useState<{ value: string; revision: number } | null>(null);
  const [pending, start] = useTransition();
  const [message, setMessage] = useState("");
  const dirty = draft !== null;
  useEffect(() => {
    if (!dirty || !onDirtyChange) return;
    onDirtyChange(true);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  if (!tenantId) return null;
  if (error && !data) return <p className="text-sm text-danger">Chargement du code impossible.</p>;
  if (!data) return null;
  const { codes, rules, revision } = data;
  const key = entity.kind + ":" + entity.id;
  const original = codes[key] ?? "";
  const value = draft?.value ?? original;
  const suggestion = codeSuggestions([entity], entity.kind, codes, rules, codes).suggestions.get(key);
  const duplicate = value && value !== original && Object.values(codes).includes(value);
  const problem = draft && draft.revision !== revision ? "La nomenclature a changé. Annulez la saisie pour retrouver le code actuel."
    : duplicate ? "Code déjà utilisé dans cette catégorie."
    : value === "FG" ? "FG est réservé aux frais généraux."
    : value && !codePattern.test(value) ? "Utilisez des lettres, des chiffres et des tirets entre les mots."
    : value !== original && value.length > rules.maximum ? "Code trop long." : "";
  const change = (input: string) => {
    const next = input.toUpperCase();
    setDraft(next === original ? null : { value: next, revision: draft?.revision ?? revision });
    setMessage("");
  };
  const save = () => {
    if (!draft || problem || pending || value === original) return;
    start(async () => {
      try {
        const result = await saveSheetCode({ tenantId, kind: entity.kind, id: entity.id, revision: draft.revision, code: value });
        if (result.revision == null) {
          setMessage(result.error);
          await mutate();
          return;
        }
        await mutate({ revision: result.revision, rules, codes: { ...codes, [key]: value } }, { revalidate: false });
        setDraft(null);
        setMessage("Code enregistré.");
        notifyCodeChange(tenantId);
      } catch {
        setMessage("Vérifiez le code dans Nomenclature avant de réessayer.");
      }
    });
  };
  return <div className="col-span-full min-w-0 space-y-2 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="font-medium">{labels[entity.kind]}</label>
      <Input id={id} className="w-36 font-mono" autoComplete="off" spellCheck={false} value={value}
        disabled={pending} placeholder="Sans code" maxLength={rules.maximum} aria-invalid={!!problem}
        aria-describedby={id + "-hint"} onChange={event => change(event.target.value)}
        onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); save(); } }} />
      <span className="text-xs text-muted-foreground">{value.length}/{rules.maximum}</span>
      {suggestion && suggestion !== value && <Button type="button" variant="outline" disabled={pending}
        onClick={() => change(suggestion)}>Utiliser {suggestion}</Button>}
      {draft && <>
        <Button type="button" loading={pending} disabled={pending || !!problem || value === original}
          onClick={save}>Enregistrer le code</Button>
        <Button type="button" variant="ghost" disabled={pending}
          onClick={() => { setDraft(null); setMessage(""); }}>Annuler le code</Button>
      </>}
    </div>
    <p id={id + "-hint"} aria-live="polite" className={problem ? "text-xs text-danger" : "text-xs text-muted-foreground"}>
      {problem || message || (draft ? "Enregistrez le code séparément avant de fermer la fiche." : "Code partagé avec Nomenclature.")}
    </p>
  </div>;
}
