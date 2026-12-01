"use client";

import { useId, useMemo, useRef, useState } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  MATERIAL_REQUEST_ORIGINAL_TEXT_MAX,
  materialRequestLineInputSchema,
  type MaterialRequestLineInput,
} from "@/lib/material-requests/contracts";
import { MATERIAL_REQUEST_TEXT_AI_MAX_LINES } from "@/lib/material-requests/source-text-evidence";
import { mentionsMaterial, splitSourceText } from "@/lib/material-requests/source-text";
import { plural } from "@/lib/text/plural";

const FIELDS = [
  { key: "product_type", label: "Désignation", max: 200 },
  { key: "unit", label: "Unité", max: 20 },
  { key: "dimension", label: "Dimension", max: 80 },
  { key: "material", label: "Matière", max: 120 },
  { key: "material_precision", label: "Précision", max: 120 },
  { key: "reference", label: "Référence", max: 120 },
] as const;

type Row = { id: number; line: MaterialRequestLineInput; quantity: string };
type Suggest = (texts: string[]) => Promise<
  { ok: true; drafts: MaterialRequestLineInput[] } | { ok: false; message: string }
>;
type Props = {
  text: string;
  limit: number;
  busy: boolean;
  onConfirm: (lines: MaterialRequestLineInput[], overflow: number) => void;
  canConfirm?: boolean;
  confirmLabel?: string;
  onCancel: () => void;
  suggest?: Suggest;
};

function rowOf(line: MaterialRequestLineInput, id: number): Row {
  return { id, line, quantity: line.quantity?.toString() ?? "" };
}

function quantityInput(text: string): number | undefined {
  const clean = text.trim();
  if (!clean) return undefined;
  return /^\d+(?:[.,]\d{1,3})?$/.test(clean) ? Number(clean.replace(",", ".")) : NaN;
}

function readRow(row: Row): MaterialRequestLineInput {
  const fields: MaterialRequestLineInput = { ...row.line, quantity: quantityInput(row.quantity) };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function needsReview({ line, quantity }: Row): boolean {
  return !line.product_type || !quantity || !line.unit || Boolean(line.quantity_doubtful)
    || (!line.material && mentionsMaterial(line.original_text ?? ""));
}

export function MaterialRequestPastePreview({ text, ...props }: Props) {
  const parsed = useMemo(() => splitSourceText(text), [text]);
  if (!parsed.length) return null;
  return <PasteReview key={text} {...props} parsed={parsed} />;
}

function PasteReview({
  parsed, limit, busy, onCancel, onConfirm, canConfirm = true, confirmLabel, suggest,
}: Omit<Props, "text"> & { parsed: MaterialRequestLineInput[] }) {
  const labelId = useId();
  const nextId = useRef(parsed.length);
  const [edited, setEdited] = useState<Row[] | null>(null);
  const [current, setCurrent] = useState<number | null>(0);
  const [cut, setCut] = useState<{ id: number; first: string; second: string } | null>(null);
  const [working, setWorking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const initial = useMemo(() => parsed.slice(0, limit).map(rowOf), [parsed, limit]);
  const rows = edited ?? initial;
  const overflow = parsed.length - initial.length;
  const ready = rows.every((row) => materialRequestLineInputSchema.safeParse(readRow(row)).success);
  const candidates = rows.flatMap((row) => {
    const source = row.line.original_text;
    return needsReview(row) && source ? [{ id: row.id, source }] : [];
  }).slice(0, MATERIAL_REQUEST_TEXT_AI_MAX_LINES);
  const disabled = busy || working;

  function update(position: number, row: Row) {
    setEdited(rows.map((entry, index) => index === position ? row : entry));
  }

  function split(position: number) {
    if (!cut) return;
    const parts = [cut.first, cut.second].flatMap(splitSourceText);
    if (parts.length < 2 || rows.length + parts.length - 1 > limit) {
      setNote("La coupure ne donne pas deux parties lisibles dans la limite de la demande.");
      return;
    }
    const inserted = parts.map((line) => rowOf(line, nextId.current++));
    setEdited([...rows.slice(0, position), ...inserted, ...rows.slice(position + 1)]);
    setCurrent(inserted[0].id);
    setCut(null);
    setNote(null);
  }

  function merge(position: number) {
    const [first, next] = rows.slice(position, position + 2);
    const line: MaterialRequestLineInput = {
      original_text: [first.line.original_text, next.line.original_text].filter(Boolean).join("\n").slice(0, MATERIAL_REQUEST_ORIGINAL_TEXT_MAX),
    };
    for (const { key } of FIELDS) {
      const value = first.line[key];
      if (value && value === next.line[key]) line[key] = value;
    }
    setEdited([...rows.slice(0, position), rowOf(line, first.id), ...rows.slice(position + 2)]);
    setCut(null);
  }

  async function complete() {
    if (!suggest || disabled || candidates.length === 0) return;
    setWorking(true);
    setNote(null);
    try {
      const result = await suggest(candidates.map(({ source }) => source));
      if (!result.ok) {
        setNote(result.message);
        return;
      }
      const proposals = new Map(candidates.map(({ id }, index) => [id, result.drafts[index]]));
      let filled = 0;
      const updated = rows.map((row) => {
        const proposal = proposals.get(row.id);
        const line = { ...row.line };
        for (const { key } of FIELDS) {
          if (!line[key] && proposal?.[key]) {
            line[key] = proposal[key];
            filled += 1;
          }
        }
        return { ...row, line };
      });
      setEdited(updated);
      setNote(filled ? "Les champs complétés restent à vérifier sur le texte reçu." : "Aucun champ supplémentaire retrouvé dans le texte.");
    } catch {
      setNote("La lecture ChatGPT a échoué. L’aperçu reste modifiable.");
    } finally {
      setWorking(false);
    }
  }

  return (
    <section aria-labelledby={labelId} className="space-y-3 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 id={labelId} className="text-sm font-semibold">Lignes proposées</h4>
        <span className="text-xs text-muted-foreground">{plural(rows.length, "ligne", "lignes")}</span>
      </div>
      {overflow > 0 ? (
        <Alert variant="warning">
          <AlertDescription>
            {plural(overflow, "ligne dépasse", "lignes dépassent")} la place disponible. Le message entier reste lisible.
          </AlertDescription>
        </Alert>
      ) : null}
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">Aucune ligne à ajouter.</p> : null}
      <ol className="divide-y divide-border">
        {rows.map((row, index) => {
          const number = index + 1;
          const name = "Ligne proposée " + number;
          const open = current === row.id;
          const validQuantity = materialRequestLineInputSchema.shape.quantity.safeParse(quantityInput(row.quantity)).success;
          return (
            <li key={row.id} className="space-y-2 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button type="button" variant="ghost" size="sm" aria-expanded={open} aria-label={name}
                  onClick={() => { setCurrent(open ? null : row.id); setCut(null); }}>
                  {row.line.product_type || "Désignation à préciser"}
                  {row.quantity ? " · " + row.quantity + (row.line.unit ? " " + row.line.unit : "") : ""}
                  {row.line.dimension ? " · " + row.line.dimension : ""}
                </Button>
                {needsReview(row) ? <span className="text-xs text-muted-foreground">À vérifier</span> : null}
              </div>
              {open ? (
                <fieldset disabled={disabled} aria-label={name} className="space-y-2">
                  {row.line.original_text ? <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">{row.line.original_text}</p> : null}
                  <div className="grid gap-2 sm:grid-cols-2" onKeyDown={(event) => {
                    if (event.key === "Enter" && event.target instanceof HTMLInputElement
                      && !event.nativeEvent.isComposing) event.preventDefault();
                  }}>
                    <label className="text-xs">
                      Quantité
                      <Input size="sm" inputMode="decimal" value={row.quantity} aria-invalid={!validQuantity}
                        maxLength={14} onChange={(event) => update(index, {
                          ...row, quantity: event.currentTarget.value,
                        })} />
                    </label>
                    {FIELDS.map(({ key, label, max }) => (
                      <label key={key} className="text-xs">
                        {label}
                        <Input size="sm" value={row.line[key] ?? ""} maxLength={max} onChange={(event) => update(index, {
                          ...row, line: { ...row.line, [key]: event.currentTarget.value || undefined },
                        })} />
                      </label>
                    ))}
                  </div>
                  {!validQuantity ? <p role="alert" className="text-xs text-destructive">Saisissez une quantité positive avec trois décimales au plus.</p> : null}
                  {row.line.quantity_doubtful ? (
                    <Button type="button" variant="ghost" size="sm" disabled={!validQuantity || !row.quantity}
                      onClick={() => update(index, { ...row, line: { ...row.line, quantity_doubtful: undefined } })}>
                      Marquer la quantité vérifiée
                    </Button>
                  ) : null}
                  <div className="flex flex-wrap gap-1">
                    {row.line.original_text && rows.length < limit ? (
                      <Button type="button" variant="outline" size="sm"
                        onClick={() => setCut({ id: row.id, first: row.line.original_text ?? "", second: "" })}>Scinder</Button>
                    ) : null}
                    {index + 1 < rows.length ? (
                      <Button type="button" variant="outline" size="sm" onClick={() => merge(index)}>Fusionner avec la suivante</Button>
                    ) : null}
                    <Button type="button" variant="ghost" size="sm" onClick={() => {
                      setEdited(rows.filter(({ id }) => id !== row.id));
                      setCurrent(rows[index + 1]?.id ?? rows[index - 1]?.id ?? null);
                      setCut(null);
                    }}>Retirer</Button>
                  </div>
                  {cut?.id === row.id ? (
                    <div className="grid gap-2 rounded-md border border-border p-2">
                      <label className="text-xs">Première partie
                        <Textarea value={cut.first} maxLength={MATERIAL_REQUEST_ORIGINAL_TEXT_MAX}
                          onChange={(event) => setCut({ ...cut, first: event.currentTarget.value })} />
                      </label>
                      <label className="text-xs">Deuxième partie
                        <Textarea value={cut.second} maxLength={MATERIAL_REQUEST_ORIGINAL_TEXT_MAX}
                          onChange={(event) => setCut({ ...cut, second: event.currentTarget.value })} />
                      </label>
                      <div className="flex gap-2">
                        <Button type="button" size="sm" variant="outline" disabled={!cut.first.trim() || !cut.second.trim()}
                          onClick={() => split(index)}>Relire les deux parties</Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setCut(null)}>Garder la ligne</Button>
                      </div>
                    </div>
                  ) : null}
                </fieldset>
              ) : null}
            </li>
          );
        })}
      </ol>
      {note ? <p role="status" className="text-xs text-muted-foreground">{note}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" loading={busy}
          disabled={disabled || !canConfirm || !ready || !rows.length || rows.length > limit || cut !== null}
          onClick={() => onConfirm(rows.map(readRow), overflow)}>
          {confirmLabel ?? "Ajouter les lignes"}
        </Button>
        {suggest && candidates.length > 0 ? (
          <Button type="button" size="sm" variant="outline" loading={working} disabled={disabled} onClick={() => void complete()}>
            Compléter avec mon forfait ChatGPT
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Annuler l’aperçu</Button>
      </div>
    </section>
  );
}
