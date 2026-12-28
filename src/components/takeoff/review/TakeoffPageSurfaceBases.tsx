"use client";

import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { SURFACE_BASIS_SOURCES, savePageSurfaceBasisSchema, type PageSurfaceBasis } from "@/lib/takeoff/page-surface-basis";
import { SURFACE_BASES } from "@/lib/takeoff/quantity-policy";
import type { TakeoffJobItem } from "@/lib/takeoff/types";

type Sheet = { id: string; label: string; basis: PageSurfaceBasis | null; pending: number };
type Save = (pageId: string, expectedRevision: string | null, declaration: PageSurfaceBasis["declaration"]) => Promise<void>;

export function TakeoffPageSurfaceBases({ items, busy, readOnly, onSave }: Readonly<{
  items: readonly TakeoffJobItem[]; busy: boolean; readOnly: boolean; onSave: Save;
}>) {
  const [editing, setEditing] = useState<Sheet | null>(null);
  const byPage = new Map<string, Sheet>();
  for (const item of items) {
    const rule = item.rule_results?.find(entry => entry.rule === "area_printed");
    const id = rule?.details?.surface_basis_page_id;
    if (!rule || !id) continue;
    const basis = rule.details?.page_surface_basis ?? null;
    if (item.is_excluded && !basis?.declaration) continue;
    const source = rule.details?.surface_basis_sheet;
    const revision = source?.revision ? ` - indice ${source.revision}` : "";
    const label = source ? `${source.file_name ?? "Plan"}${revision} - p. ${source.page}` : "Feuille du métré";
    const sheet = byPage.get(id) ?? { id, label, basis, pending: 0 };
    if (rule.code === "AREA_PRINTED_BASIS_TO_DECLARE" && !item.is_excluded) sheet.pending += 1;
    byPage.set(id, sheet);
  }
  if (byPage.size === 0 && !editing) return null;
  const counts = new Map<string, number>();
  for (const sheet of byPage.values()) counts.set(sheet.label, (counts.get(sheet.label) ?? 0) + 1);
  const sheets = [...byPage.values()].map(sheet => (counts.get(sheet.label) ?? 0) > 1
    ? { ...sheet, label: `${sheet.label} - feuille ${sheet.id.slice(0, 8)}` } : sheet);

  return (
    <section aria-label="Bases des surfaces par page" className="max-h-44 shrink-0 space-y-2 overflow-auto px-4 py-2">
      {sheets.map(sheet => {
        const declaration = sheet.basis?.declaration;
        return (
          <div key={sheet.id} className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border bg-surface px-4 py-2 text-sm">
            <div className="min-w-0 break-words">
              <p className="font-medium">{sheet.label}</p>
              {declaration ? (
                <p className="text-muted-foreground">{SURFACE_BASES[declaration.basis]} - {SURFACE_BASIS_SOURCES[declaration.source]} - {declaration.reference}</p>
              ) : (
                <p>Quelle est la base des surfaces imprimées ? <span className="text-muted-foreground">
                  {sheet.pending === 1 ? "1 ligne attend la déclaration." : `${sheet.pending} lignes attendent la déclaration.`}
                </span></p>
              )}
            </div>
            {!readOnly && <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(sheet)}>
              {declaration ? "Modifier la déclaration" : "Déclarer la base"}
              <span className="sr-only"> - {sheet.label}</span>
            </Button>}
          </div>
        );
      })}
      {editing && <SurfaceBasisDialog key={editing.id} sheet={editing} busy={busy} onSave={onSave} onClose={() => setEditing(null)} />}
    </section>
  );
}

function SurfaceBasisDialog({ sheet, busy, onSave, onClose }: Readonly<{ sheet: Sheet; busy: boolean; onSave: Save; onClose: () => void }>) {
  const prefix = useId();
  const declaration = sheet.basis?.declaration;
  const [basis, setBasis] = useState<string>(declaration?.basis ?? "");
  const [source, setSource] = useState<string>(declaration?.source ?? "");
  const [reference, setReference] = useState(declaration?.reference ?? "");
  const [error, setError] = useState<string | null>(null);
  const expectedRevision = sheet.basis?.revision ?? null;
  const removing = basis === "remove";
  const pending = savePageSurfaceBasisSchema.safeParse({ expected_revision: expectedRevision,
    declaration: removing ? null : { basis, source, reference } });

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Base des surfaces imprimées</DialogTitle>
          <DialogDescription>{sheet.label} - La déclaration s&apos;applique aux étiquettes qui n&apos;indiquent pas leur base.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={async event => {
          event.preventDefault();
          if (busy || !pending.success) return;
          setError(null);
          try {
            await onSave(sheet.id, expectedRevision, pending.data.declaration);
            onClose();
          } catch (caught) {
            setError(userErrorMessage(caught, "Impossible d'enregistrer la base des surfaces."));
          }
        }}>
          <Field>
            <FieldLabel htmlFor={`${prefix}-basis`}>Base des surfaces</FieldLabel>
            <NativeSelect id={`${prefix}-basis`} value={basis} onChange={event => setBasis(event.target.value)} disabled={busy}>
              <option value="">Choisir une base</option>
              {Object.entries(SURFACE_BASES).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              {declaration && <option value="remove">Retirer la déclaration</option>}
            </NativeSelect>
          </Field>
          {removing ? <p className="text-sm text-muted-foreground">Les lignes sans base explicite reviendront en relecture.</p> : <>
            <Field>
              <FieldLabel htmlFor={`${prefix}-source`}>Source</FieldLabel>
              <NativeSelect id={`${prefix}-source`} value={source} onChange={event => setSource(event.target.value)} disabled={busy}>
                <option value="">Choisir une source</option>
                {Object.entries(SURFACE_BASIS_SOURCES).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${prefix}-reference`}>Référence de la source</FieldLabel>
              <Input id={`${prefix}-reference`} value={reference} onChange={event => setReference(event.target.value)} maxLength={500} required disabled={busy} />
            </Field>
          </>}
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={busy} />}>Annuler</DialogClose>
            <Button type="submit" disabled={busy || !pending.success}>{busy ? "Enregistrement…" : "Enregistrer la déclaration"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
