import { useState, type ReactNode } from "react";
import { Check, ChevronRight, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ReadingGuide } from "./DceReadingTools";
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
  const purpose = guide.main ? guide.reasons.get(primary.index) : primary.advice?.label;
  return (
    <div className={"border-t border-border-subtle" + (selected ? " bg-primary/5" : "")}>
      <div className="flex flex-wrap items-center gap-2 px-4 py-2">
        <Button type="button" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}
          className="h-auto min-h-12 min-w-0 flex-1 basis-64 justify-start px-0 text-left whitespace-normal"
          aria-label={(open ? "Masquer" : "Détailler") + " les deux fichiers · " + primary.name}>
          <ChevronRight className={"shrink-0 " + (open ? "rotate-90" : "")} aria-hidden />
          <span className="min-w-0 wrap-anywhere">
            <span className="block font-semibold text-foreground">{primary.title}</span>
            <span className="block text-xs font-normal text-muted-foreground">
              {link.uncertain ? <strong className="text-warning">Lien à vérifier</strong> : "Indice " + link.index}
              {purpose && " · " + purpose}
            </span>
          </span>
        </Button>
        {selected > 0 && <span className="text-xs">{selected} / 2 sélectionnés</span>}
        <div className="ml-auto flex gap-2">
          {files.map(row => {
            const role = row.index === link.source ? "source" : "impression";
            const label = twoPdfs ? row.name + " · " + role : row.name;
            return (
              <Button key={row.index} type="button" variant="outline" size="sm"
                aria-label={"Aperçu de " + label} title={label} onClick={() => preview(row)}>
                {favorites.has(row.index) && <Star aria-label="Favori" className="fill-current text-warning" />}
                {read.has(row.index) && <Check aria-label="Lu" className="text-success" />}
                {row.name.split(".").at(-1)?.toUpperCase()}{twoPdfs && " " + role}
              </Button>
            );
          })}
        </div>
      </div>
      {open && <div className="bg-surface-subtle pl-4">
        <p className="px-4 pb-2 text-xs text-muted-foreground">
          {link.uncertain ? "Les noms se correspondent. Vérifiez le contenu et les indices." : "Même nom et même indice."}
          {" "}Chaque fichier garde ses propres décisions.
        </p>
        {children}
      </div>}
    </div>
  );
}
