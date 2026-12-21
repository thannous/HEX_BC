import { Bookmark, Check, Star, Undo2 } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ReadingControl } from "./useDceReading";
import type { PresentedRow } from "./dce-presentation";

export type ReadingGuide = { reading: ReadingControl; reasons: Map<number, string>; main: boolean; personal: boolean };

const changes = {
  favorite: "ajoutée aux favoris", unfavorite: "retirée des favoris",
  pin: "ajoutée aux principales", dismiss: "retirée des principales",
  read: "marquée comme lue", unread: "marquée comme non lue",
};

export function ReadingUndo({ reading, row }: { reading: ReadingControl; row: PresentedRow }) {
  if (!reading.last) return null;
  const action = changes[reading.last.action];
  const target = "Pièce " + (row.index + 1);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm" role="status">
      <ReadingButton hint={row.file.path} size="sm" variant="link" disabled={reading.busy || reading.error}
        aria-description={target + " · " + row.file.path + " · " + action} onClick={reading.undo}>
        <Undo2 aria-hidden /> Annuler
      </ReadingButton>
      <span>{target} ·</span>
      <span className="max-w-60 truncate font-medium">{row.title}</span>
      <span>{row.name.match(/\.([a-z0-9]{1,6})$/i)?.[1].toUpperCase()} · {action}</span>
      {reading.undoCount > 1 && <span className="text-xs text-muted-foreground">({reading.undoCount} annulations possibles)</span>}
    </div>
  );
}

export function ReadingButton({ hint, children, ...props }: ButtonProps & { hint: string }) {
  return (
    <Tooltip delay={0}>
      <TooltipTrigger render={<Button type="button" {...props} />}>{children}</TooltipTrigger>
      <TooltipContent className="wrap-anywhere">{hint}</TooltipContent>
    </Tooltip>
  );
}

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

export function ReadingButtons({ guide, row, retained, inList }: {
  guide: ReadingGuide; row: PresentedRow; retained: boolean; inList?: boolean;
}) {
  const { reading } = guide;
  const favorite = reading.choices.favorites.has(row.index);
  const label = favorite ? "Retirer des favoris" : "Ajouter aux favoris";
  return (
    <div className={inList ? "grid grid-cols-2 items-center justify-items-center @2xl:grid-cols-[3rem_4rem]" : "flex items-center"}>
      <ReadingButton hint={label} variant="ghost" size="icon-sm"
        className={favorite ? "text-warning" : "text-muted-foreground"}
        aria-label={label + " · " + row.file.path} aria-pressed={favorite}
        disabled={reading.busy || reading.error}
        onClick={() => void reading.change(row.index, favorite ? "unfavorite" : "favorite")}>
        <Star aria-hidden className={favorite ? "fill-current" : undefined} />
      </ReadingButton>
      {retained && row.copy === undefined && <PriorityButton guide={guide} row={row} />}
    </div>
  );
}

function PriorityButton({ guide, row }: { guide: ReadingGuide; row: PresentedRow }) {
  const { reading, reasons } = guide;
  const marked = reasons.has(row.index);
  const title = marked ? "Retirer des principales" : "Ajouter aux principales";
  return (
    <ReadingButton
      hint={title}
      variant="ghost"
      size="icon-sm"
      className={marked ? "text-primary" : "text-muted-foreground"}
      aria-label={title + " · " + row.file.path}
      aria-pressed={marked}
      disabled={reading.error || reading.busy}
      onClick={() => void reading.change(row.index, marked ? "dismiss" : "pin")}
    >
      <Bookmark aria-hidden className={marked ? "fill-current" : undefined} />
    </ReadingButton>
  );
}

export function ReadingToggle({ reading, row, compact }: { reading: ReadingControl; row: PresentedRow; compact?: boolean }) {
  const read = reading.choices.read.has(row.index);
  const title = read ? "Marquer comme non lue" : "Marquer comme lue";
  return (
    <ReadingButton
      hint={title}
      variant={read || compact ? "ghost" : "outline"}
      size="sm"
      className={read ? "text-success" : compact ? "text-muted-foreground" : undefined}
      aria-label={compact ? title + " · " + row.file.path : title}
      aria-pressed={read}
      disabled={reading.error || reading.busy}
      onClick={() => void reading.change(row.index, read ? "unread" : "read")}
    >
      {read && <Check aria-hidden />}
      {read ? "Lue" : compact ? "À lire" : title}
    </ReadingButton>
  );
}
