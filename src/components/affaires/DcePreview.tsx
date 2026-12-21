"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Download, Maximize, Minimize, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { labels, type Decision } from "@/lib/affaires/dce-triage";
import { usable } from "@/lib/affaires/dce";
import { AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES } from "@/lib/affaires/intake";
import { previewKind } from "@/lib/affaires/dce-preview";
import { formatFileSize } from "@/lib/file-validation";
import { decisions, headingLabel, matchingPdf, type PresentedRow } from "./dce-presentation";
import { roleName } from "./dce-study-advice";
import { ImageView, OfficeView } from "./DcePreviewContent";
import { ReadingError, ReadingButtons, ReadingToggle, type ReadingGuide } from "./DceReadingTools";
import "./AffaireDocumentDesk.css";

const ContinuousPdfPreview = dynamic(() => import("@/components/documents/ContinuousPdfPreview"), {
  ssr: false,
  loading: () => <p role="status" className="m-auto p-4">Ouverture du PDF…</p>,
});

const DceCadPreview = dynamic(() => import("./DceCadPreview"), {
  ssr: false,
  loading: () => <p className="m-auto p-4">Ouverture du lecteur…</p>,
});

export default function DcePreview({
  guide,
  inventory,
  items,
  position,
  draft,
  update,
  url,
  values,
  confirmedIndices,
  saving,
  error,
  decide,
  close,
}: {
  guide: ReadingGuide;
  inventory: PresentedRow[];
  items: PresentedRow[];
  position: number;
  draft: Decision | null;
  update: (position: number, draft: Decision | null) => void;
  url: (index: number) => string;
  values: Decision[];
  confirmedIndices: number[];
  saving: boolean;
  error: React.ReactNode;
  decide: (index: number, value: Decision) => Promise<boolean>;
  close: () => void;
}) {
  const [destination, setDestination] = useState<number | "close" | null>(null);
  const [compare, setCompare] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  // Keep the original reading order while refreshing the representative of
  // a duplicate group after a manual choice.
  const selected = inventory[items[position].index];
  const pdf = useMemo(() => matchingPdf(selected.name, inventory), [selected.name, inventory]);
  const row = compare && pdf ? pdf : selected;
  const source = url(row.index);
  const kind = previewKind(row.name);
  const advice = inventory[row.index]?.advice;
  // The homonymous PDF is a consultation aid. Only the original being
  // classified owns the draft, even while the PDF is on screen.
  const current = values[selected.index];
  const canKeep = usable(selected.file) && selected.retainedBy === undefined;
  const choice = draft ?? current;
  const dirty = choice !== current;
  const confirmed = !dirty && current !== "review" && confirmedIndices.includes(selected.index);
  function leave(next: number | "close") {
    setDestination(null);
    setCompare(false);
    if (next === "close") close();
    else update(next, null);
  }
  function navigate(next: number | "close") {
    if (saving) return;
    if (!dirty) return leave(next);
    setCompare(false);
    setDestination(next);
  }
  async function validate() {
    if (saving || (choice === "keep" && !canKeep)) return;
    if (!await decide(selected.index, choice)) return;
    if (destination !== null) return leave(destination);
    update(position, null);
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
        if (!open) navigate("close");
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
              disabled={saving || position === 0}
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
              disabled={saving || position + 1 === items.length}
              onClick={() => navigate(position + 1)}
            >
              <ChevronRight />
            </Button>
          </div>
          {!compare && (
            <fieldset disabled={saving} className="flex min-w-0 items-center gap-1">
              <ReadingButtons guide={guide} row={selected} retained={current === "keep"} />
              {guide.reasons.has(selected.index) && <ReadingToggle reading={guide.reading} row={selected} />}
            </fieldset>
          )}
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
            <Button type="button" variant="ghost" size="sm" aria-label="Fermer l’aperçu" disabled={saving} onClick={() => navigate("close")}>
              <X />
            </Button>
          </div>
        </div>
        <div className="max-h-[25dvh] shrink-0 overflow-auto border-b border-border px-4 py-2">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <SheetTitle className="min-w-0 wrap-anywhere text-lg">{row.title}</SheetTitle>
            {values[row.index] === "skip" && row.copy !== undefined && (
              <span className="text-xs text-muted-foreground">Écartée (doublon exact) · pièce {row.copy + 1}</span>
            )}
            <SheetDescription className="min-w-0 wrap-anywhere italic">{row.name}</SheetDescription>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="min-w-0 wrap-anywhere text-xs text-muted-foreground">
              {row.heading && headingLabel(row) + " · "}{formatFileSize(row.file.size)} · {row.folder || "Racine du dépôt"}
            </p>
            {pdf && pdf.file.size > 0 && pdf.file.size <= AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES && (
              <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => setCompare(!compare)}>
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
            <ContinuousPdfPreview url={source} name={row.name} />
          ) : kind === "image" ? (
            <ImageView url={source} name={row.name} />
          ) : (
            <OfficeView url={source} initialSheet={row.selectedSheets[0]?.sheet}
              tables={row.study?.kind === "excel" ? row.study.tables : undefined} />
          )}
        </div>
        <div key={source + "-notes"} className="max-h-[22dvh] space-y-2 overflow-auto border-t border-border px-4 py-2">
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
              <a className="underline" href={url(row.copy)} download>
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
          ) : null}
        </div>
        {!compare && <fieldset disabled={saving} className="min-w-0 max-h-[45dvh] shrink-0 space-y-2 overflow-auto border-t border-border px-2 py-2 sm:px-4">
          <ReadingError reading={guide.reading} />
          {error}
          {selected.retainedBy !== undefined && (
            <p className="text-sm text-muted-foreground">
              La pièce {selected.retainedBy + 1} est déjà retenue. Modifiez son classement pour retenir cette copie.
            </p>
          )}
          {destination !== null && <div className="flex flex-wrap items-center gap-2 text-sm">
            <span role="alert">Choix non validé pour la pièce {selected.index + 1}.</span>
            <Button type="button" variant="outline" size="sm" onClick={() => leave(destination)}>
              {destination === "close" ? "Fermer sans valider" : "Passer sans valider"}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setDestination(null)}>Rester</Button>
          </div>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div role="group" aria-label="Décision pour cette pièce" className="flex flex-wrap gap-1">
              {decisions.map((d) => (
                <Button
                  key={d}
                  type="button"
                  size="sm"
                  variant={choice === d ? "secondary" : "outline"}
                  aria-pressed={choice === d}
                  disabled={d === "keep" && !canKeep}
                  onClick={() => {
                    update(position, d === current ? null : d);
                    setDestination(null);
                  }}
                >
                  {labels[d]}
                </Button>
              ))}
            </div>
            <div className="ml-auto flex items-center gap-1">
              {dirty && !saving && destination === null && <span role="status" className="mr-1 text-xs text-muted-foreground">À valider</span>}
              <Button type="button" size="icon-sm" variant="outline" aria-label="Fichier précédent"
                title="Fichier précédent" disabled={position === 0} onClick={() => navigate(position - 1)}>
                <ChevronLeft aria-hidden />
              </Button>
              <Button type="button" size="sm" variant={confirmed ? "success" : "primary"}
                disabled={confirmed || (!dirty && choice === "review") || (choice === "keep" && !canKeep)}
                onClick={validate}>
                <Check aria-hidden />
                <span aria-live="polite">{saving ? "Enregistrement…" : confirmed ? "Validé" : destination === "close" ? "Valider et fermer"
                  : destination !== null ? "Valider et passer" : "Valider"}</span>
              </Button>
              <Button type="button" size="icon-sm" variant="outline" aria-label="Fichier suivant"
                title="Fichier suivant" disabled={position + 1 === items.length} onClick={() => navigate(position + 1)}>
                <ChevronRight aria-hidden />
              </Button>
            </div>
          </div>
        </fieldset>}
      </SheetContent>
    </Sheet>
  );
}
