import { Bookmark, Check, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ReadingControl } from "./useDceReading";
import type { PresentedRow } from "./dce-presentation";

export type ReadingGuide = { reading: ReadingControl; reasons: Map<number, string>; main: boolean; personal: boolean };

export function ReadingError({ reading }: { reading: ReadingControl }) {
  if (!reading.error) return null;
  if (reading.changedAccount) return (
    <p role="alert" className="text-sm text-danger">Le compte a changé. Rechargez la page pour retrouver vos priorités.</p>
  );
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger">
      Priorités de lecture non confirmées. Rechargez-les avant de réessayer.
      <Button type="button" size="sm" variant="outline" onClick={reading.reload} disabled={reading.busy}>
        Recharger mes priorités
      </Button>
    </div>
  );
}

export function ReadingButtons({ guide, row, retained }: { guide: ReadingGuide; row: PresentedRow; retained: boolean }) {
  const { reading } = guide;
  const favorite = reading.choices.favorites.has(row.index);
  const label = favorite ? "Retirer des favoris" : "Ajouter aux favoris";
  return (
    <div className="flex items-center">
      <Button type="button" variant="ghost" size="icon-sm"
        className={favorite ? "text-warning" : "text-muted-foreground"}
        aria-label={label + " · " + row.file.path} title={label} aria-pressed={favorite}
        disabled={reading.busy || reading.error}
        onClick={() => void reading.change(row.index, favorite ? "unfavorite" : "favorite")}>
        <Star aria-hidden className={favorite ? "fill-current" : undefined} />
      </Button>
      {retained && row.copy === undefined && <PriorityButton guide={guide} row={row} />}
    </div>
  );
}

function PriorityButton({ guide, row }: { guide: ReadingGuide; row: PresentedRow }) {
  const { reading, reasons } = guide;
  const marked = reasons.has(row.index);
  const title = marked ? "Retirer des principales" : "Ajouter aux principales";
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className={marked ? "text-primary" : "text-muted-foreground"}
      aria-label={title + " · " + row.file.path}
      title={title}
      aria-pressed={marked}
      disabled={reading.error || reading.busy}
      onClick={() => void reading.change(row.index, marked ? "dismiss" : "pin")}
    >
      <Bookmark aria-hidden className={marked ? "fill-current" : undefined} />
    </Button>
  );
}

export function ReadingToggle({ reading, row, compact }: { reading: ReadingControl; row: PresentedRow; compact?: boolean }) {
  const read = reading.choices.read.has(row.index);
  const title = read ? "Marquer comme non lue" : "Marquer comme lue";
  return (
    <Button
      type="button"
      variant={read || compact ? "ghost" : "outline"}
      size="sm"
      className={read ? "text-success" : compact ? "text-muted-foreground" : undefined}
      aria-label={compact ? title + " · " + row.file.path : title}
      title={title}
      aria-pressed={read}
      disabled={reading.error || reading.busy}
      onClick={() => void reading.change(row.index, read ? "unread" : "read")}
    >
      {read && <Check aria-hidden />}
      {read ? "Lue" : compact ? "À lire" : title}
    </Button>
  );
}
