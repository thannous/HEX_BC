"use client";

import { useId, useState, type RefObject } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  SURFACE_DEDUCTION_LIMITS,
  type SurfaceDeductionReport,
} from "@/lib/takeoff/surface-deduction-contracts";
import { QUANTITY_FORMAT } from "@/lib/format/fr";

import type { useSurfaceDeductionEditor } from "./useSurfaceDeductionEditor";

/** An area in square metres, its unit after a non-breaking space: « 12,5 m² ». */
export const squareMetres = (value: number) => `${QUANTITY_FORMAT.format(value)}\u00a0m²`;

export function SurfaceTotals({ gross, net, deducted }: { gross: number; net: number; deducted: number }) {
  return <dl aria-label="Bilan de surface" className="grid gap-1 tabular-nums">
    {([
      ["Surface brute", gross],
      ["Déductions", deducted],
      ["Surface nette", net],
    ] as const).map(([label, amount]) => <div key={label} className="flex items-baseline justify-between gap-2 last:font-semibold">
      <dt>{label}</dt>
      <dd>{squareMetres(amount)}</dd>
    </div>)}
  </dl>;
}

export type MeasuredSurface = {
  pageId: string;
  itemId: string;
  title: string;
  sheetLabel: string;
  scaleUsable: boolean;
  gross: number;
  report: SurfaceDeductionReport | null;
};

function ZoneAmounts({ zone }: { zone: SurfaceDeductionReport["zones"][number] }) {
  return <span className="block text-xs text-muted-foreground">
    {squareMetres(zone.inside_m2)} dans la surface · {squareMetres(zone.deducted_m2)} déduits
  </span>;
}

export function SurfaceDeductionPanel({ surface, zoneId, canEdit, editor, selectZone, reload, reportTarget }: {
  surface: MeasuredSurface;
  zoneId: string | null;
  canEdit: boolean;
  editor: ReturnType<typeof useSurfaceDeductionEditor>;
  selectZone: (id: string) => void;
  reload: () => void;
  reportTarget?: { answerId: string; contributionId: string };
}) {
  const reasonId = useId();
  const [removingId, setRemovingId] = useState<string | null>(null);
  const { report } = surface;
  const { draft, pending, stale } = editor;
  const zones = report?.zones ?? [];
  const selectedZone = zones.find((zone) => zone.id === zoneId);
  const removing = zones.find((zone) => zone.id === removingId);

  return <section aria-label="Sur la feuille" className="space-y-2 rounded-control border border-border p-2 text-sm">
    <p className="font-medium">{surface.title}</p>
    <p className="text-xs text-muted-foreground">{surface.sheetLabel}</p>
    {!surface.scaleUsable && <p className="text-xs font-medium text-warning">Échelle à revoir · bilan antérieur</p>}
    <SurfaceTotals gross={surface.gross} net={report?.net_m2 ?? surface.gross} deducted={report?.deducted_m2 ?? 0} />
    {zones.length > 0 && <ul aria-label="Zones déduites" className="space-y-1">
      {zones.map((zone) => <li key={zone.id}>
        <Button type="button" className="h-auto w-full justify-start whitespace-normal text-left" size="sm"
          aria-pressed={zone.id === zoneId} variant={zone.id === zoneId ? "secondary" : "outline"}
          disabled={draft !== null || pending} onClick={() => selectZone(zone.id)}>
          <span className="min-w-0 break-words"><span className="block">{zone.reason}</span><ZoneAmounts zone={zone} /></span>
        </Button>
      </li>)}
    </ul>}
    {!draft && canEdit && <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" disabled={pending || stale || zones.length >= SURFACE_DEDUCTION_LIMITS.zones}
        onClick={() => editor.start("find")}>Déduire une zone</Button>
      {reportTarget && report && report.net_m2 > 0 && <Button type="button" size="sm" variant="outline"
        disabled={pending || stale || editor.linked} onClick={() => void editor.linkNet(reportTarget.answerId, reportTarget.contributionId)}>Reporter la surface nette au poste</Button>}
      {selectedZone && <>
        <Button type="button" size="sm" variant="outline" disabled={pending || stale} onClick={() => editor.edit(selectedZone)}>Modifier la zone</Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending || stale} onClick={() => setRemovingId(selectedZone.id)}>Retirer la zone</Button>
      </>}
    </div>}
    {draft && draft.mode !== "edit" && <>
      <p role="status" className="text-xs">{pending
        ? "Recherche du contour…"
        : draft.mode === "find" ? "Cliquez à l’intérieur de la zone à déduire."
          : "Cliquez sur le plan pour poser les sommets du contour."}</p>
      <div className="flex flex-wrap gap-2">
        {draft.mode === "find" ? <Button type="button" size="sm" variant="outline" disabled={pending || stale} onClick={editor.trace}>Tracer le contour</Button>
          : <>
            <Button type="button" size="sm" disabled={draft.outline.length < 3 || stale} onClick={editor.closeOutline}>Fermer le contour</Button>
            <Button type="button" size="sm" variant="ghost" disabled={draft.outline.length === 0} onClick={editor.undoVertex}>Annuler le dernier sommet</Button>
          </>}
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={editor.clear}>Annuler</Button>
      </div>
    </>}
    {draft?.mode === "edit" && <form className="space-y-2" onSubmit={(event) => {
      event.preventDefault();
      if (canEdit && draft.reason.trim()) void editor.save();
    }}>
      <p className="text-xs text-muted-foreground">Glissez les sommets ou déplacez-les avec les flèches du clavier.</p>
      <div className="grid gap-1">
        <label htmlFor={reasonId}>Motif de la déduction</label>
        <Input id={reasonId} value={draft.reason} maxLength={SURFACE_DEDUCTION_LIMITS.reason} required
          disabled={pending} onChange={(event) => editor.reason(event.target.value)} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={pending || stale || !canEdit || !draft.reason.trim()}>Valider la déduction</Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={editor.clear}>Annuler</Button>
      </div>
    </form>}
    {editor.linked && <p role="status">Surface nette reportée. Revenez au poste pour vérifier et retenir la mesure.</p>}
    {editor.error && <p role="alert" className="text-xs text-danger">{editor.error}</p>}
    {stale && <Button type="button" size="sm" variant="outline" onClick={reload}>Recharger les déductions</Button>}
    <Dialog open={removing !== undefined} onOpenChange={(open) => { if (!open) setRemovingId(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Retirer cette déduction ?</DialogTitle>
          <DialogDescription>« {removing?.reason} » sera retirée de la surface. Les zones restantes seront recalculées.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setRemovingId(null)}>Annuler</Button>
          <Button type="button" variant="danger-solid" disabled={!canEdit} onClick={() => {
            if (canEdit && removing) void editor.remove(removing.id);
            setRemovingId(null);
          }}>Retirer la déduction</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>;
}

export function SurfaceDeductionsReport({ surfaces, zoneHref, locate, container }: {
  /** Renders the report in this element instead of `<body>`: the workshop it is opened from. */
  container?: RefObject<HTMLElement | null>;
  surfaces: MeasuredSurface[];
  zoneHref: (itemId: string, zoneId: string) => string;
  locate: (surface: MeasuredSurface, zone: SurfaceDeductionReport["zones"][number]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [element, setElement] = useState<HTMLElement>();
  return <Dialog open={open} container={element} onOpenChange={(next) => {
    if (next) setElement(container?.current ?? undefined);
    setOpen(next);
  }}>
    <DialogTrigger render={<Button type="button" size="sm" variant="outline" />}>Rapport des surfaces</DialogTrigger>
    <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>Rapport des surfaces</DialogTitle>
        <DialogDescription>Surfaces mesurées hors pertes d’achat. Les recouvrements sont comptés une seule fois.</DialogDescription>
      </DialogHeader>
      {open && surfaces.map((surface) => <section key={surface.itemId} aria-label={`${surface.title} · ${surface.sheetLabel}`}
        className="space-y-2 rounded-control border border-border p-4 text-sm">
        <h3 className="font-medium">{surface.title}</h3>
        <p className="text-xs text-muted-foreground">{surface.sheetLabel}</p>
        {!surface.scaleUsable && <p className="text-xs font-medium text-warning">Échelle à revoir · bilan antérieur</p>}
        <SurfaceTotals gross={surface.gross} net={surface.report?.net_m2 ?? surface.gross} deducted={surface.report?.deducted_m2 ?? 0} />
        {Boolean(surface.report?.zones.length) && <ul aria-label="Justificatifs des déductions" className="divide-y divide-border">
          {surface.report?.zones.map((zone) => <li key={zone.id} className="flex min-w-0 items-center justify-between gap-2 py-2">
            <span className="min-w-0 break-words">{zone.reason}<ZoneAmounts zone={zone} /></span>
            <a className={buttonVariants({ variant: "outline", size: "sm" })} href={zoneHref(surface.itemId, zone.id)}
              aria-label={`Voir « ${zone.reason} » sur le plan`} onClick={(event) => {
                if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                window.history.replaceState(null, "", zoneHref(surface.itemId, zone.id));
                locate(surface, zone);
                setOpen(false);
              }}>Voir sur le plan</a>
          </li>)}
        </ul>}
      </section>)}
    </DialogContent>
  </Dialog>;
}
