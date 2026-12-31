"use client";

import { ArrowRight, CircleDot, Crosshair, FileText, PenLine, Search, SquareDashed, Spline, X } from "lucide-react";
import { useId, type ReactNode, type RefObject } from "react";

import type { ItemListSnapshotItem } from "./AddManualPosteDialog";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Disclosure } from "@/components/ui/disclosure";
import { posteMeasure } from "@/lib/takeoff/manual-poste-contracts";
import { foldWords } from "@/lib/text/fold";
import { cn } from "@/lib/utils";

/** What a poste of the plan is measured in, with the icon the list of postes shows too. */
export const measures = [
  { unit: "u", label: "Pièce", Icon: CircleDot },
  { unit: "m", label: "Longueur", Icon: Spline },
  { unit: "m²", label: "Surface", Icon: SquareDashed },
];

/** Where a poste stands in the quote: the last section alone does not tell one building from the next. */
export function sectionPath(item: ItemListSnapshotItem) {
  return (item.sections ?? []).map((section) => section.title).filter(Boolean).join(" / ");
}

/** A suggestion is never selected implicitly. Numbers distinguish diameters, even in otherwise identical labels. */
export function nearbyPostes(items: readonly ItemListSnapshotItem[], label: string, unit: string) {
  const name = foldWords(label);
  const measure = posteMeasure(unit);
  if (!name || !measure) return [];
  const tokens = name.split(" ");
  return items.flatMap((item) => {
    if (posteMeasure(item.expectedUnit) !== measure) return [];
    const other = foldWords(item.label);
    if (name === other) return [{ item, exact: true, score: 2 }];
    if (name.length < 3) return [];
    const words = other.split(" ");
    if (tokens.some((word) => /\d/.test(word) && !words.includes(word))) return [];
    const common = tokens.filter((word) => words.some((candidate) =>
      candidate === word || (Math.min(word.length, candidate.length) >= 3 &&
        (candidate.startsWith(word) || word.startsWith(candidate))))).length;
    const score = common / Math.max(tokens.length, words.length);
    return score >= 0.5 || other.startsWith(name) ? [{ item, exact: false, score }] : [];
  }).sort((a, b) => b.score - a.score);
}

type Props = {
  planName?: string;
  input: RefObject<HTMLInputElement | null>;
  label: string;
  onLabel: (value: string) => void;
  unit: string;
  onUnit: (unit: string) => void;
  details: ReactNode;
  loading: boolean;
  canWrite: boolean;
  allowed: boolean;
  loadError: string | null;
  retry: () => void;
  error: string | null;
  pending: boolean;
  suggestions: ReturnType<typeof nearbyPostes>;
  duplicate: boolean;
  onUse: (item: ItemListSnapshotItem) => void;
  onClose: () => void;
  onSubmit: () => void;
};

export function PosteOnPlanForm({ planName, input, label, onLabel, unit, onUnit, details, loading, canWrite,
  allowed, loadError, retry, error, pending, suggestions, duplicate, onUse, onClose, onSubmit }: Props) {
  const id = useId();
  const active = posteMeasure(unit);
  const canMeasure = allowed && active !== null;
  const count = suggestions.length;
  return (
    <form aria-labelledby={id} className="space-y-2 border-t border-border px-2 pt-2 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending && !loading && canWrite && !loadError && !duplicate) onSubmit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          if (!pending) onClose();
        }
      }}>
      <div className="flex items-center gap-2">
        <h3 id={id} className="shrink-0 text-sm font-semibold">Nouveau poste</h3>
        {planName && <span className="flex min-w-0 items-center gap-1 text-primary" title={planName}>
          <FileText className="size-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{planName}</span>
        </span>}
        <Button type="button" aria-label="Annuler" variant="ghost" size="icon-xs" className="ml-auto" disabled={pending} onClick={onClose}>
          <X aria-hidden="true" />
        </Button>
      </div>
      {loadError ? <><Alert variant="danger">{loadError}</Alert>
        <Button type="button" size="sm" onClick={retry}>Réessayer</Button></> :
        loading ? <Spinner aria-label="Chargement des postes" /> :
        !canWrite ? <Alert variant="info">Vous avez accès à la liste en lecture seule.</Alert> :
        <fieldset className="min-w-0 space-y-2" disabled={pending}>
          <div className="relative">
            <PenLine className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input ref={input} name="label" aria-label="Désignation du poste" className="h-10 pl-8 text-sm" required maxLength={300}
              value={label} onChange={(event) => onLabel(event.target.value)} placeholder="Nom du poste" />
          </div>
          <div role="group" aria-label="Mesure" className="grid grid-cols-3 gap-1 rounded-control bg-muted p-1">
            {measures.map(({ unit: value, label: title, Icon }) =>
              <Button variant="ghost" size="xs" key={value} type="button" aria-pressed={active === value} onClick={() => onUnit(value)}
                className={cn("flex min-h-9 items-center justify-center gap-1 rounded-control border px-0 font-medium pointer-coarse:min-h-11",
                  active === value ? "aria-pressed:border-primary aria-pressed:bg-surface aria-pressed:text-primary" : "border-transparent text-muted-foreground hover:text-foreground")}>
                <Icon className="size-3.5 shrink-0" aria-hidden="true" />{title}
              </Button>)}
          </div>
          {count > 0 && <Disclosure defaultOpen className="text-primary" contentClassName="border-0 p-0"
            label={<span className="text-xs font-medium text-primary">
              <Search className="mr-1 inline size-3.5" aria-hidden="true" />
              {count === 1 ? "1 poste proche dans l’affaire" : `${count} postes proches dans l’affaire`}
            </span>}>
            <div className="mt-1 max-h-32 divide-y divide-border overflow-auto rounded-control border border-border">
              {suggestions.map(({ item }) => <Button variant="ghost" size="xs" key={item.id} type="button" onClick={() => onUse(item)}
                className="flex h-auto min-h-10 w-full items-center gap-2 whitespace-normal px-2 py-1 text-left hover:bg-muted pointer-coarse:min-h-11">
                <span className="min-w-0 flex-1 break-words text-foreground">
                  {item.label} · {item.expectedUnit}
                  <span className="block text-muted-foreground">{[sectionPath(item), item.qualifiers?.network,
                    item.qualifiers?.material, item.qualifiers?.diameter].filter(Boolean).join(" · ")}</span>
                </span>
                <span className="flex items-center gap-1 font-medium">Utiliser <ArrowRight className="size-3" aria-hidden="true" /></span>
              </Button>)}
            </div>
          </Disclosure>}
          <Disclosure contentClassName="pt-1" label={<span className="text-xs">Précisions{unit ? ` · ${unit}` : ""}</span>}>
            <div className="space-y-2 py-2">{details}</div>
          </Disclosure>
          {error && <Alert variant="danger">{error}</Alert>}
          {duplicate && <p role="status">Ce poste existe déjà. Utilisez-le ou précisez sa désignation.</p>}
          {!canMeasure && <p data-testid="poste-manuel-liste-seule" className="text-muted-foreground">
            {allowed ? "Cette unité ne se mesure pas sur le plan." : "Ce plan ne permet pas de rattacher un poste."} Retrouvez-le dans « Toute l’affaire ».
          </p>}
          <Button type="submit" className="h-10 w-full bg-foreground text-background hover:bg-foreground/90"
            disabled={pending || duplicate || !label.trim()}>
            {pending ? <Spinner /> : canMeasure ? <Crosshair aria-hidden="true" /> : null}
            {pending ? "Enregistrement…" : canMeasure ? "Créer et mesurer" : "Ajouter à la liste de l’affaire"}
          </Button>
        </fieldset>}
    </form>
  );
}
