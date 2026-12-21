import { useState, type ReactNode } from "react";
import { Bookmark, Check, ChevronRight, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ReadingButton, type ReadingGuide } from "./DceReadingTools";
import { DceColumns, formatTone } from "./DceColumns";
import { documentNature } from "./dce-principales";
import type { FormatLine } from "./dce-format-links";
import type { PresentedRow } from "./dce-presentation";

export function DceFormatLine({ line, guide, preview, checked, children }: {
  line: FormatLine;
  guide: ReadingGuide;
  preview: (row: PresentedRow) => void;
  checked: Set<number>;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { primary, other, link } = line;
  if (!other || !link) return children;
  const { favorites, read } = guide.reading.choices;
  const files = [primary, other];
  const twoPdfs = files.every(row => /\.pdf$/i.test(row.name));
  const selected = files.filter(row => checked.has(row.index)).length;
  const purpose = guide.main ? primary.selectedSheets.length ? primary.reason : undefined : primary.advice?.label;
  const starred = files.filter(row => favorites.has(row.index)).length;
  const marked = files.filter(row => guide.reasons.has(row.index)).length;
  const nature = documentNature(primary);
  return (
    <div className={"border-t border-border-subtle" + (selected ? " bg-primary/5" : "")}>
      <div className="flex flex-wrap items-center gap-2 px-4 py-2">
        <DceColumns nature={nature} selectable={!guide.main && !guide.personal}
          actions={
            <ReadingButton variant="ghost" size="sm" className="w-full gap-0 px-0 text-xs"
              hint={open ? "Masquer les fichiers" : "Déplier pour modifier chaque fichier séparément"}
              aria-expanded={open} onClick={() => setOpen(!open)}
              aria-label={`Favoris (${starred}/2), principales (${marked}/2) · ${primary.name}`}>
              <span className="flex w-8 items-center justify-center gap-1 @2xl:w-12">
                <Star aria-hidden className={starred ? "fill-current text-warning" : undefined} />{starred}
              </span>
              <span className="flex w-8 items-center justify-center gap-1 @2xl:w-16">
                <Bookmark aria-hidden className={marked ? "fill-current text-primary" : undefined} />{marked}
              </span>
            </ReadingButton>
          }
          format={files.map(row => {
            const role = row.index === link.source ? "source" : "impression";
            const label = twoPdfs ? row.name + " · " + role : row.name;
            const ext = row.name.split(".").at(-1)!.toUpperCase();
            return (
              <ReadingButton key={row.index} variant="ghost" size="sm" hint={label}
                className={"min-w-11 gap-1 px-1 text-xs " + formatTone(ext)}
                aria-description={nature + (read.has(row.index) ? " · Lu" : " · Non lu") + (favorites.has(row.index) ? " · Favori" : "")}
                aria-label={"Aperçu de " + label} onClick={() => preview(row)}>
                {read.has(row.index) && <Check aria-label="Lu" className="text-success" />}
                {ext}{twoPdfs && " " + role}
              </ReadingButton>
            );
          })}
        />
        <Button type="button" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}
          className="h-auto min-h-12 min-w-0 flex-1 basis-full justify-between px-0 text-left whitespace-normal @2xl:basis-40"
          aria-label={(open ? "Masquer" : "Détailler") + " les deux fichiers · " + primary.name}>
          <span className="min-w-0 wrap-anywhere">
            <span className="block font-semibold text-foreground">{primary.title}</span>
            <span className="block text-xs font-normal text-muted-foreground">
              {link.uncertain ? <strong className="text-warning">Lien à vérifier</strong> : "Indice " + link.index}
              {purpose && " · " + purpose}
            </span>
          </span>
          <ChevronRight className={"shrink-0 " + (open ? "rotate-90" : "")} aria-hidden />
        </Button>
        {selected > 0 && <span className="text-xs">{selected} / 2 sélectionnés</span>}
      </div>
      {open && <div className="bg-surface-subtle">
        <p className="px-4 pb-2 text-xs text-muted-foreground">
          {link.uncertain ? "Les noms se correspondent. Vérifiez le contenu et les indices." : "Même nom et même indice."}
          {" "}Chaque fichier garde ses propres décisions.
        </p>
        {children}
      </div>}
    </div>
  );
}
