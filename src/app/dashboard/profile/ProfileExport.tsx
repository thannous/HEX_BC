"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import {
  BookMarked, Boxes, ChevronDown, ChevronRight, ChevronUp, Download, FileStack, FileText,
  FolderArchive, ListChecks, SlidersHorizontal, Users,
} from "lucide-react";

import { PageSection } from "@/components/layout/page-section";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  availableSections, groups, optionIds, selectionFor, toggle,
  type ExportOwner, type Inventory, type Section, type Selection,
} from "@/lib/profile-export/selection";
import { cn } from "@/lib/utils";
import { CustomizeExport, ExportFiles } from "./ExportDialogs";
import { useExportRequest } from "./useExportRequest";

const ModelDocument = dynamic(() => import("./document/ModelDocument"), { ssr: false });

const icons = [Boxes, FileStack, SlidersHorizontal, Users, BookMarked];
const colors = [
  "bg-success-light text-success", "bg-info-light text-primary", "bg-warning-light text-warning",
  "bg-violet-subtle text-violet", "bg-danger-light text-danger",
];
const presets = ["Métier", "Métier + devis", "Tout"];

export function ProfileExport({ takeoffEnabled, ...owner }: ExportOwner & { takeoffEnabled: boolean }) {
  const allowed = availableSections(owner.role, takeoffEnabled);
  const [selection, setSelection] = useState<Selection>(() => ({
    items: selectionFor(allowed, 1), extras: optionIds, quoteId: null,
  }));
  const [documentOpen, setDocumentOpen] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [customize, setCustomize] = useState<number | null>(null);
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [review, setReview] = useState(false);
  /** The quotes the archive just sent holds only in part; null before a download. */
  const [sent, setSent] = useState<number | null>(null);
  const action = useExportRequest(owner);
  const { items } = selection;
  const count = items.length;
  const blocked = !count || Boolean(action.busy);
  function change(next: Selection) {
    action.reset();
    setInventory(null);
    setSent(null);
    setSelection({ ...next, quoteId: next.items.includes("quotes") ? next.quoteId : null });
  }
  function select(keys: Section[]) {
    change({ ...selection, items: toggle(items, keys, !keys.every(key => items.includes(key))) });
  }
  function download() {
    setSent(null);
    void action.download(selection, incomplete => { setSent(incomplete); setReview(false); });
  }
  const downloadButton = (
    <Button type="button" disabled={blocked} loading={action.busy === "archive"} onClick={download} rightIcon={<Download aria-hidden />}>
      Télécharger le ZIP
    </Button>
  );
  const byGroup = groups.map(group => group.items.filter(key => allowed.includes(key)));
  return (
    <PageSection className="mb-4 @container" flush title="Exporter mes données"
      description={expanded ? "Choisissez les données à garder dans une archive ZIP." : undefined}
      actions={<>
        {expanded ? (
          <div className="flex flex-wrap gap-1 rounded-control bg-muted p-1" role="group" aria-label="Sélections rapides">
            {presets.map((label, index) => {
              if (index === 1 && !allowed.includes("quotes")) return null;
              const keys = selectionFor(allowed, index);
              const active = !selection.quoteId && keys.length === count && keys.every(key => items.includes(key));
              return <Button key={label} type="button" variant="ghost" size="sm" aria-pressed={active}
                disabled={Boolean(action.busy)} className="px-2 text-xs @xl:px-4 aria-pressed:bg-surface aria-pressed:text-primary aria-pressed:shadow-sm"
                onClick={() => change({ ...selection, items: keys, quoteId: null })}>{label}</Button>;
            })}
          </div>
        ) : null}
        <Button type="button" aria-expanded={expanded} aria-controls="profile-export"
          aria-label={expanded ? "Réduire le bloc d’export" : "Afficher le bloc d’export"}
          size="icon-sm" variant="ghost" onClick={() => setExpanded(!expanded)}>
          {expanded ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
        </Button>
      </>}>
      <div id="profile-export" hidden={!expanded}>
        <div className="grid gap-4 p-card @xl:grid-cols-6">
          {groups.map((group, i) => {
            const keys = byGroup[i];
            if (!keys.length) return null;
            const selected = keys.filter(k => items.includes(k)).length;
            const Icon = icons[i];
            const partial = selected > 0 && selected < keys.length;
            return (
              <div key={group.title} className={cn(
                "flex flex-col rounded-control border p-4",
                selected ? "border-primary/55 bg-info-subtle/80" : "border-border bg-surface",
                i < 2 ? (byGroup[1].length ? "@xl:col-span-3" : "@xl:col-span-6")
                  : "@xl:col-span-3 @xl:last:col-span-6 @3xl:col-span-2 @3xl:last:col-span-2",
              )}>
                <label className="flex flex-1 cursor-pointer flex-col gap-1">
                  <span className="mb-2 flex items-center justify-between gap-2">
                    <span className={cn("grid size-10 place-items-center rounded-control", colors[i])}>
                      <Icon aria-hidden className="size-5" strokeWidth={1.7} />
                    </span>
                    <input type="checkbox" className="size-4.5 accent-primary" aria-label={group.title}
                      checked={selected === keys.length} disabled={Boolean(action.busy)}
                      ref={node => { if (node) node.indeterminate = partial; }} onChange={() => select(keys)} />
                  </span>
                  <span className="text-md leading-snug font-semibold">{group.title}</span>
                  <span className="text-xs text-muted-foreground">
                    {i === 1 && selection.quoteId
                      ? (items.includes("summary") ? "Récapitulatif de toutes les affaires · 1 devis détaillé" : "1 devis détaillé")
                      : i === 4 && !takeoffEnabled ? "Chiffrages et messages" : group.description}
                  </span>
                </label>
                <Button type="button" variant="link" size="xs" className="mt-4 self-start"
                  disabled={Boolean(action.busy)} aria-label={"Personnaliser " + group.title}
                  onClick={() => { action.reset(); setCustomize(i); }}>
                  {selected ? `${selected} sur ${keys.length} · ` : ""}Personnaliser <ChevronRight aria-hidden />
                </Button>
                {keys.some(key => key === "models") && (
                  <Button type="button" variant="link" size="xs" className="mt-2 self-start"
                    disabled={Boolean(action.busy)} aria-haspopup="dialog" onClick={() => setDocumentOpen(true)}>
                    <FileText aria-hidden />Exporter en Word (.docx)
                  </Button>
                )}
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border bg-surface-subtle px-card py-4">
          <div className="flex items-center gap-4" role="status">
            <FolderArchive className="size-5 text-primary" aria-hidden />
            <div>
              <p className="text-sm font-semibold">
                {count ? `${count} rubrique${count === 1 ? "" : "s"}` : "Aucune rubrique"}
                {inventory ? ` · ${inventory.files.length} fichier${inventory.files.length === 1 ? "" : "s"}` : ""}
              </p>
              <p className="text-xs text-muted-foreground">
                {action.busy === "archive" ? "Préparation du ZIP…" : sent !== null ? "Téléchargement lancé" : "Archive ZIP avec inventaire"}
              </p>
            </div>
          </div>
          <div className="flex w-full flex-col gap-2 @lg:w-auto @lg:flex-row @lg:flex-wrap [&>button]:min-h-10">
            {action.busy ? <Button type="button" variant="ghost" onClick={action.reset}>Annuler</Button> : null}
            <Button type="button" variant="outline" disabled={blocked} loading={action.busy === "inventory"}
              leftIcon={<ListChecks aria-hidden />} onClick={() => void action.inventory(selection, data => {
                setInventory(data);
                setReview(true);
              })}>Voir les fichiers</Button>
            {downloadButton}
          </div>
          {sent ? <Alert variant="warning">
            {sent > 1 ? `${sent} devis sont incomplets dans l'archive : voir Inventaire.txt.` : "1 devis est incomplet dans l'archive : voir Inventaire.txt."}
          </Alert> : null}
          {action.error && !review ? <Alert variant="danger">{action.error}</Alert> : null}
        </div>
      </div>
      {documentOpen && <ModelDocument owner={owner} close={() => setDocumentOpen(false)} />}
      {customize !== null ? <CustomizeExport group={groups[customize].title} keys={byGroup[customize]}
        owner={owner} selection={selection} close={() => setCustomize(null)} apply={next => {
          change(next);
          setCustomize(null);
        }} /> : null}
      {review && inventory ? <ExportFiles selection={selection} inventory={inventory} owner={owner}
        close={() => { action.reset(); setReview(false); }} error={action.error}
        busy={Boolean(action.busy)} downloadButton={inventory.files.length > 1 ? downloadButton : null} /> : null}
    </PageSection>
  );
}
