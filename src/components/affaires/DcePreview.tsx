"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download, Maximize, Minimize, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { labels, type Decision } from "@/lib/affaires/dce-triage";
import { usable } from "@/lib/affaires/dce";
import { AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES } from "@/lib/affaires/intake";
import { previewKind } from "@/lib/affaires/dce-preview";
import { formatFileSize } from "@/lib/file-validation";
import { decisions, matchingPdf, type PresentedRow } from "./dce-presentation";
import { IntakePdfPreview } from "./IntakePdfPreview";
import { roleName } from "./dce-study-advice";
import { ImageView, OfficeView } from "./DcePreviewContent";
import "./AffaireDocumentDesk.css";

const DceCadPreview = dynamic(() => import("./DceCadPreview"), {
  ssr: false,
  loading: () => <p className="m-auto p-4">Ouverture du lecteur…</p>,
});

export default function DcePreview({
  inventory,
  items,
  initial,
  url,
  values,
  decide,
  close,
}: {
  inventory: PresentedRow[];
  items: PresentedRow[];
  initial: number;
  url: string;
  values: Decision[];
  decide: (index: number, value: Decision) => void;
  close: () => void;
}) {
  const [position, setPosition] = useState(initial);
  const [compare, setCompare] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const selected = items[position];
  const pdf = useMemo(() => matchingPdf(selected.name, inventory), [selected.name, inventory]);
  const row = compare && pdf ? pdf : selected;
  const source = url + row.index;
  const kind = previewKind(row.name);
  const advice = inventory[row.index]?.advice;
  function navigate(next: number) {
    setCompare(false);
    setPosition(next);
  }
  const fullLabel = expanded ? "Quitter le plein écran" : "Plein écran";
  useEffect(() => {
    const sync = () => setExpanded(!!panel.current && document.fullscreenElement === panel.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  function resize() {
    if (expanded) {
      if (document.fullscreenElement === panel.current && document.fullscreenElement)
        void document.exitFullscreen().catch(() => {});
      setExpanded(false);
    } else {
      // Embedded browsers can deny native fullscreen. The panel still fills the viewport.
      setExpanded(true);
      if (document.fullscreenEnabled && panel.current?.requestFullscreen)
        void panel.current.requestFullscreen().catch(() => {});
    }
  }
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent
        ref={panel}
        showCloseButton={false}
        className={
          "gap-0 overflow-hidden data-[side=right]:w-full " +
          (expanded ? "data-[side=right]:sm:max-w-none" : "data-[side=right]:sm:max-w-[min(74vw,80rem)]")
        }
        onKeyDown={(e) => {
          if (expanded && e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            resize();
          }
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-1 border-b border-border px-2 py-2 sm:px-4">
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Pièce précédente"
              disabled={position === 0}
              onClick={() => navigate(position - 1)}
            >
              <ChevronLeft />
            </Button>
            <span className="tabular-nums text-muted-foreground" aria-live="polite">
              {compare ? "PDF homonyme" : `Aperçu ${position + 1} / ${items.length}`}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Pièce suivante"
              disabled={position + 1 === items.length}
              onClick={() => navigate(position + 1)}
            >
              <ChevronRight />
            </Button>
          </div>
          <div className="flex items-center gap-1">
            <a
              className="flex min-h-8 items-center gap-2 rounded-control px-2 hover:bg-surface-subtle"
              href={source}
              download
              aria-label="Télécharger l’original"
              title="Télécharger l’original"
            >
              <Download className="size-4" aria-hidden />
              <span className="hidden lg:inline">Télécharger</span>
            </a>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={fullLabel}
              title={fullLabel}
              onClick={resize}
            >
              {expanded ? <Minimize /> : <Maximize />}
              <span className="hidden md:inline">{fullLabel}</span>
            </Button>
            <Button type="button" variant="ghost" size="sm" aria-label="Fermer l’aperçu" onClick={close}>
              <X />
            </Button>
          </div>
        </div>
        <div className="max-h-[25dvh] shrink-0 overflow-auto border-b border-border px-4 py-2">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <SheetTitle className="min-w-0 wrap-anywhere text-lg">{row.title}</SheetTitle>
            <SheetDescription className="min-w-0 wrap-anywhere italic">{row.name}</SheetDescription>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="min-w-0 wrap-anywhere text-xs text-muted-foreground">
              {formatFileSize(row.file.size)} · {row.folder || "Racine du dépôt"}
            </p>
            {pdf && pdf.file.size > 0 && pdf.file.size <= AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES && (
              <Button type="button" size="sm" variant="outline" onClick={() => setCompare(!compare)}>
                {compare ? "Revenir au DWG" : "Voir le PDF homonyme"}
              </Button>
            )}
          </div>
        </div>
        <div key={source} className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-subtle">
          {kind === "dwg" || kind === "ifc" ? (
            <DceCadPreview url={source} name={row.name} size={row.file.size} kind={kind} />
          ) : row.file.size > AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES ? (
            <p className="m-auto p-4 text-center" role="status">
              Cette pièce dépasse 50 Mio. Téléchargez l’original pour la consulter.
            </p>
          ) : kind === "pdf" ? (
            <IntakePdfPreview url={source} name={row.name} />
          ) : kind === "image" ? (
            <ImageView url={source} name={row.name} />
          ) : (
            <OfficeView url={source} tables={row.study?.kind === "excel" ? row.study.tables : undefined} />
          )}
        </div>
        <div className="max-h-[30dvh] shrink-0 space-y-2 overflow-auto border-t border-border p-4">
          <div className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
            <strong className="text-foreground">Pièce {row.index + 1}</strong>
            <span>
              {row.reading === "empty"
                ? "Prétri sans texte lisible"
                : row.reading === "excerpt"
                  ? "Extrait lu"
                  : "Chemin seul"}{" "}
              ·{" "}
              {kind === "ifc" && row.copy === undefined && row.file.size > AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES
                ? "Original seul · Plus de 50 Mio, aucune copie de travail"
                : row.reason}
            </span>
            {row.copy !== undefined && (
              <a className="underline" href={url + row.copy} download>
                Télécharger la pièce {row.copy + 1}
              </a>
            )}
          </div>
          {advice && (
            <div className="space-y-1 text-sm">
              <p><strong>{roleName[advice.role]}</strong> · {advice.detail}</p>
              {advice.sources.map((line, i) => <p className="wrap-anywhere text-muted-foreground" key={i}>{line}</p>)}
            </div>
          )}
          {row.passage && (
            <p className="wrap-anywhere text-sm italic text-muted-foreground">« {row.passage} »</p>
          )}
          {compare ? (
            <p className="text-sm">Vérifiez que l’indice du PDF correspond à celui du DWG.</p>
          ) : (
            <div role="group" aria-label="Décision pour cette pièce" className="flex flex-wrap gap-2">
              {decisions.map((d) => (
                <Button
                  key={d}
                  type="button"
                  size="sm"
                  variant={values[row.index] === d ? "primary" : "outline"}
                  aria-pressed={values[row.index] === d}
                  disabled={d === "keep" && !usable(row.file)}
                  onClick={() => decide(row.index, d)}
                >
                  {labels[d]}
                </Button>
              ))}
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
