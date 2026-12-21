import { validatedBase } from "@/lib/affaires/dce-basis";
import { DceBasis } from "./DceBasis";
import { Fragment, useMemo, useState } from "react";
import { conflictingRetention, selectRevision } from "@/lib/affaires/dce-selection";
import { DceRevisionCompare } from "./DceRevisionCompare";
import dynamic from "next/dynamic";
import { Bookmark, BookOpen, Check, ChevronRight, Download, Eye, Star, Undo2 } from "lucide-react";
import { previewKind } from "@/lib/affaires/dce-preview";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { usable } from "@/lib/affaires/dce";
import { endpoint, type Triage } from "@/lib/affaires/dce-client";
import { labels, type Decision } from "@/lib/affaires/dce-triage";
import { counts, decisions, formats, headingLabel, searchText, type PresentedRow } from "./dce-presentation";
import { adviseReading, roleName } from "./dce-study-advice";
import { planHints, planReadingOrder } from "./dce-plan-reading";
import { principalPieces } from "./dce-principales";
import { formatLines, formatLinks, type FormatLine } from "./dce-format-links";
import { DceFormatLine } from "./DceFormatLine";
import { ReadingError, ReadingButtons, ReadingToggle, type ReadingGuide } from "./DceReadingTools";

const DcePreview = dynamic(() => import("./DcePreview"), { ssr: false });
const readings = { empty: "Lecture impossible", path: "Chemin seul", excerpt: "Extrait lu" };
const hints: Record<string, string> = {
  ...planHints,
  "Doublons exacts": "Même contenu · Empreintes SHA-256 identiques",
  "Pièces communes": "Vérifier le lien avec les lots sélectionnés",
  "Lecture impossible": "Consulter l’original pour décider",
  "Indices à comparer": "Vérifier la révision à utiliser",
  "Originaux seuls": "Copie de travail indisponible",
};

type Props = {
  reviewRequest: number;
  reading: ReadingGuide["reading"];
  active: boolean;
  project: string;
  id: string;
  version?: {id: string; number: number};
  partial?: boolean;
  onBusy?: (busy: boolean) => void;
  positions?: {id:string; index:number}[];
  rows: PresentedRow[];
  selection: Triage;
  saving: boolean;
  recorded: boolean;
  pendingAdvice?: boolean;
  error: React.ReactNode;
  stats: ReturnType<typeof counts>;
  onEdit: () => void;
  onChange: (next: Triage) => Promise<boolean>;
  undo?: () => void;
  submit: () => void;
};

function Piece({
  guide,
  inBasis,
  row,
  preview,
  url,
  value,
  checked,
  toggle,
  decide,
}: {
  guide: ReadingGuide;
  inBasis: boolean;
  row: PresentedRow;
  preview: () => void;
  url: (index: number) => string;
  value: Decision;
  checked: boolean;
  toggle: () => void;
  decide: (state: Decision) => void;
}) {
  const [open, setOpen] = useState(false);
  const reason = guide.main ? guide.reasons.get(row.index) : undefined;
  const explanation = reason && <span className="block text-xs font-normal text-muted-foreground">{reason}</span>;
  const ext = row.name.match(/\.([a-z0-9]{1,6})$/i)?.[1].toUpperCase();
  const tone =
    ext === "PDF"
      ? "bg-danger-subtle text-danger"
      : ext?.startsWith("XLS")
        ? "bg-success-subtle text-success"
        : "bg-primary/10 text-primary";
  return (
    <div
      className={
        "flex flex-wrap items-start gap-x-2 gap-y-1 border-t border-border-subtle px-4 py-2 " +
        (checked ? "bg-primary/5" : "")
      }
    >
      {!guide.main && !guide.personal && <input
        type="checkbox"
        className="mt-4 size-4 shrink-0 accent-primary"
        checked={checked}
        aria-label={"Sélectionner " + row.file.path}
        onChange={toggle}
      />}
      <div className="mt-2"><ReadingButtons guide={guide} row={row} retained={value === "keep"} /></div>
      <span className={"mt-2 min-w-11 rounded-tag px-1 py-1 text-center text-xs font-semibold " + tone}>
        {ext ?? "Fichier"}
      </span>
      {previewKind(row.name) ? (
        <Button
          variant="ghost"
          type="button"
          onClick={preview}
          aria-haspopup="dialog"
          className="group h-auto min-h-12 min-w-0 flex-1 shrink basis-36 justify-start px-0 py-0 text-left whitespace-normal @lg:basis-48"
        >
          {!guide.main && <Eye aria-hidden className="size-4 shrink-0 text-muted-foreground group-hover:text-primary" />}
          <span className="sr-only">Aperçu de </span>
          <span className="min-w-0 flex-1">
            <PieceTitle row={row} open={false} value={value} />
            {explanation || (row.advice && (
              <span className="block wrap-anywhere pb-1 text-xs font-normal text-muted-foreground">
                <strong>{roleName[row.advice.role]}</strong> · {row.advice.label}
              </span>
            ))}
          </span>
          {guide.main && <ChevronRight aria-hidden className="shrink-0 text-muted-foreground group-hover:text-primary" />}
        </Button>
      ) : (
        <Disclosure
          className="min-w-0 flex-1 basis-36 @lg:basis-48 [&>button>span]:flex-1"
          open={open}
          onOpenChange={setOpen}
          contentClassName="space-y-2 py-2 text-sm text-muted-foreground"
          label={<span className="min-w-0"><PieceTitle row={row} open={open} value={value} />{explanation}</span>}
        >
          <Details row={row} url={url} />
        </Disclosure>
      )}
      {guide.main ? (
        (!previewKind(row.name) || guide.reading.choices.read.has(row.index)) && (
          <div className="mt-2"><ReadingToggle compact row={row} reading={guide.reading} /></div>
        )
      ) : value === "keep" && (
        <span className={"mt-2 text-xs " + (inBasis ? "text-success" : "text-muted-foreground")}>
          {inBasis ? "Validée" : "Proposition"}
        </span>
      )}
      {(!guide.main || !previewKind(row.name)) && <div className="flex w-full pl-6 @lg:w-40 @lg:shrink-0 @lg:pt-1 @lg:pl-0">
        <NativeSelect
          wrapperClassName="max-w-40"
          aria-label={"Décision pour " + row.file.path}
          value={value}
          className={value === "review" ? "border-warning-border bg-warning-subtle text-warning" : undefined}
          onChange={(e) => decide(e.target.value as Decision)}
        >
          {decisions.map((key) => (
            <option key={key} disabled={key === "keep" && (!usable(row.file) || row.retainedBy !== undefined)} value={key}>
              {labels[key]}
            </option>
          ))}
        </NativeSelect>
      </div>}
    </div>
  );
}

function PieceTitle({ row, open, value }: {
  row: PresentedRow; open: boolean; value: Decision;
}) {
  return (
    <span className="block min-w-0 py-1 @3xl:flex @3xl:items-baseline @3xl:gap-2">
      <span className="block wrap-anywhere font-semibold text-foreground @3xl:max-w-[52%] @3xl:shrink-0">
        {row.title}
        {row.heading && <span className="block text-xs font-normal text-muted-foreground">{headingLabel(row)}</span>}
        {value === "skip" && row.copy !== undefined && (
          <span className="ml-2 text-xs font-normal text-muted-foreground">Écartée (doublon exact) · pièce {row.copy + 1}</span>
        )}
        {row.retainedBy !== undefined && (
          <span className="ml-2 text-xs font-normal text-muted-foreground">Pièce {row.retainedBy + 1} déjà retenue</span>
        )}
      </span>
      <span className="sr-only">Nom d’origine</span>
      <span
        className={
          "min-w-0 text-sm font-normal italic text-muted-foreground " +
          (open ? "block wrap-anywhere" : "flex whitespace-nowrap")
        }
      >
        <span className={open ? "" : "truncate"}>{row.stem}</span>
        <span className="shrink-0 whitespace-nowrap pr-1">{row.suffix}</span>
      </span>
    </span>
  );
}

function Details({ row, url }: { row: PresentedRow; url: (index: number) => string }) {
  return (
    <>
      <p className="wrap-anywhere">
        <strong>Dossier</strong> · {row.folder || "Racine du dépôt"}
      </p>
      <p className="wrap-anywhere">
        Pièce {row.index + 1} · {readings[row.reading]} · {row.reason}
      </p>
      {row.passage && <p className="wrap-anywhere">« {row.passage} »</p>}
      <a
        className="inline-flex items-center gap-1 font-medium text-primary underline"
        href={url(row.index)}
        download
      >
        <Download aria-hidden className="size-4" /> Télécharger l’original
        <span className="sr-only"> {row.name}</span>
      </a>
      {row.copy !== undefined && (
        <a className="ml-4 text-primary underline" href={url(row.copy)} download>
          Télécharger la pièce {row.copy + 1}
        </a>
      )}
    </>
  );
}

type GroupProps = {
  compare: (row: PresentedRow) => React.ReactNode;
  guide: ReadingGuide;
  baseIndices: Set<number>;
  step?: number;
  preview: (row: PresentedRow) => void;
  name: string;
  lines: FormatLine[];
  initial: boolean;
  url: (index: number) => string;
  values: Decision[];
  checked: Set<number>;
  select: (indices: Set<number>) => void;
  change: (indices: Set<number>, state: Decision) => void;
};
function Group({
  compare,
  guide,
  baseIndices,
  name,
  step,
  lines,
  initial,
  url,
  values,
  checked,
  select,
  change,
  preview,
}: GroupProps) {
  const [open, setOpen] = useState(initial);
  const [page, setPage] = useState(0);
  const rows = lines.flatMap(({ primary, other }) => other ? [primary, other] : [primary]);
  const current = Math.min(page, Math.ceil(lines.length / 20) - 1);
  const start = current * 20;
  function renderFile(row: PresentedRow) {
    return (
      <Fragment key={row.index}>
        <Piece
          guide={guide}
          inBasis={baseIndices.has(row.index)}
          row={row}
          preview={() => preview(row)}
          url={url}
          value={values[row.index]}
          checked={checked.has(row.index)}
          toggle={() => {
            const next = new Set(checked);
            if (!next.delete(row.index)) next.add(row.index);
            select(next);
          }}
          decide={(state) => change(new Set([row.index]), state)}
        />
        {row.match && compare(row)}
      </Fragment>
    );
  }
  return (
    <Disclosure
      className="rounded-card border border-border [&>button]:px-4 [&>button>span]:flex-1"
      label={
        <span className="flex min-h-12 flex-wrap items-center gap-2">
          <strong className="text-foreground">
            {step ? step + ". " : ""}
            {name}
          </strong>
          <span className="rounded-tag bg-primary/10 px-2 py-1 text-xs font-semibold text-primary">
            {lines.length === rows.length ? rows.length : lines.length + (lines.length === 1 ? " ligne" : " lignes") + " · " + rows.length + " fichiers"}
          </span>
          {hints[name] && (
            <span
              className={
                step || name === "Doublons exacts"
                  ? "basis-full text-xs font-normal text-muted-foreground @3xl:ml-auto @3xl:basis-auto"
                  : "ml-auto hidden @3xl:inline"
              }
            >
              {hints[name]}
            </span>
          )}
        </span>
      }
      contentClassName="py-0"
      open={open}
      onOpenChange={setOpen}
    >
      {open && (
        <>
          {!guide.main && !guide.personal && <div className="px-4 py-1">
            <Button
              type="button"
              variant="link"
              size="sm"
              onClick={() => select(new Set(rows.map((r) => r.index)))}
            >
              Sélectionner ce groupe ({rows.length})
            </Button>
          </div>}
          {lines.slice(start, start + 20).map(line => line.other ? (
            <DceFormatLine key={line.primary.index} line={line} guide={guide} preview={preview} checked={checked}>
              {renderFile(line.primary)}
              {renderFile(line.other)}
            </DceFormatLine>
          ) : renderFile(line.primary))}
          {lines.length > 20 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border p-4">
              <Button
                type="button"
                variant="outline"
                disabled={!current}
                onClick={() => setPage(current - 1)}
              >
                Précédent
              </Button>
              <span>
                {start + 1} à {Math.min(start + 20, lines.length)} sur {lines.length}
              </span>
              <Button
                type="button"
                variant="outline"
                disabled={start + 20 >= lines.length}
                onClick={() => setPage(current + 1)}
              >
                Suivant
              </Button>
            </div>
          )}
        </>
      )}
    </Disclosure>
  );
}

export function DceReview({
  reviewRequest,
  reading,
  active,
  project,
  id,
  positions,
  partial,
  version,
  onBusy,
  rows: inputRows,
  selection,
  saving,
  recorded,
  pendingAdvice,
  error,
  stats,
  onEdit,
  onChange,
  undo,
  submit,
}: Props) {
  const [reader, setReader] = useState<{ items: PresentedRow[]; position: number; draft: Decision | null } | null>(null);
  // Hide the portalled sheet on history navigation. Reopen it only when a
  // decision still needs confirmation, on the same piece and in the same list.
  if (!active && reader && !reader.draft) setReader(null);
  const url = (i: number) => {
    const target = positions?.[i] ?? {id, index:i};
    return endpoint(project) + "?id=" + target.id + "&index=" + target.index;
  };
  const basis = useMemo(() => validatedBase(inputRows.map(row => row.file), selection), [inputRows, selection]);
  const baseIndices = new Set(basis.map(item => item.index));
  const [search, setSearch] = useState("");
  const [checked, select] = useState(new Set<number>());
  const [conflict, setConflict] = useState(false);
  const conflictMessage = conflict && <p role="alert" className="text-sm text-warning">
    Plusieurs versions de la même pièce seraient retenues. Utilisez « Comparer les indices » pour confirmer votre choix.
  </p>;
  const { decisions: values, lots } = selection;
  const query = searchText(search.trim());
  const { rows, plans, books } = useMemo(() => {
    const ordered = planReadingOrder(inputRows, lots, values);
    const rows = adviseReading(inputRows, ordered, values);
    const plans = ordered.map((p) => ({ ...p, advice: rows[p.index].advice }));
    const books = rows
      .filter((r) => previewKind(r.name) === "excel")
      .map((r) => ({
        ...r,
        group:
          r.study?.kind !== "excel"
            ? "Lecture à compléter"
            : r.study.tables.length
              ? "Tableaux repérés"
              : "Autres classeurs",
      }));
    books.sort((a, b) => Number(b.group === "Tableaux repérés") - Number(a.group === "Tableaux repérés"));
    return { rows, plans, books };
  }, [inputRows, lots, values]);
  const priorities = useMemo(
    () =>
      new Map(plans.map(row => [row.index, row.group])),
    [plans],
  );
  const principal = useMemo(() => principalPieces(rows, priorities, lots, values, reading.choices, selection.confirmed),
    [rows, priorities, lots, values, reading.choices, selection.confirmed]);
  const favorites = rows.filter(row => reading.choices.favorites.has(row.index));
  // Start with the essential documents if the retained documents exceed one page.
  const [filter, setFilter] = useState<Decision | "all" | "plans" | "books" | "basis" | "main" | "favorites">(
    stats.keep > 20 && principal.items.length ? "main"
      : basis.length && version ? "basis" : stats.review ? "review" : stats.keep && rows.length > 20 ? "keep" : "all",
  );
  // The explicit overview action "Vérifier les pièces" takes precedence
  // over the normal landing filter. Browser history preserves the current view.
  const [handledRequest, setHandledRequest] = useState(0);
  if (handledRequest !== reviewRequest) {
    setHandledRequest(reviewRequest);
    if (!reader?.draft) {
      setFilter("review");
      setSearch("");
      select(new Set());
    }
  }
  const main = filter === "main";
  const personal = filter === "favorites";
  const guide = { reading, main, personal, reasons: principal.reasons };
  const [groupFormats, setGroupFormats] = useState(true);
  const links = useMemo(() => formatLinks(rows), [rows]);
  const study = filter === "plans";
  const excel = filter === "books";
  const relevant = (main ? principal.items : personal ? favorites : study ? plans : excel ? books : rows).filter(
    (row) =>
      (main || personal || study || excel || filter === "all" || (filter === "basis" ? baseIndices.has(row.index) : values[row.index] === filter)) && row.search.includes(query),
  );
  const canGroup = main || filter === "all" || filter === "keep" || filter === "reference";
  const compact = formatLines(relevant, canGroup ? links : [], values);
  const hasLinks = compact.length < relevant.length;
  const lines: FormatLine[] = groupFormats || !hasLinks ? compact : relevant.map(primary => ({ primary }));
  const groups = new Map<string, FormatLine[]>();
  for (const line of lines) {
    const name = line.primary.group;
    const group = groups.get(name);
    if (group) group.push(line);
    else groups.set(name, [line]);
  }
  const first = groups.has("Lecture impossible") ? "Lecture impossible" : lines[0]?.primary.group;
  const route = Array.from(groups.values()).flat().filter(line => previewKind(line.primary.name));
  const isRead = ({ primary, other }: FormatLine) =>
    reading.choices.read.has(primary.index) || !!other && reading.choices.read.has(other.index);
  const next = main ? route.find(line => !isRead(line))?.primary : undefined;
  const start = next ?? (main ? route[0]?.primary : undefined);
  const done = main ? lines.filter(isRead).length : 0;
  function preview(row: PresentedRow) {
    // Visit one format per line, keeping the actual file chosen by the reader.
    const items = route.map(line => line.other === row ? row : line.primary);
    setReader({ items, position: items.indexOf(row), draft: null });
  }
  const actionable = new Set(relevant
    .filter(row => checked.has(row.index) && usable(row.file) && row.retainedBy === undefined)
    .map(row => row.copy ?? row.index)).size;
  async function choose(index: number, mode?: "only" | "also") {
    const next = selectRevision(rows, selection, index, mode);
    if (next && await onChange(next)) {
      select(new Set());
      setConflict(false);
    }
  }
  async function change(indices: Set<number>, state: Decision) {
    const confirmed = new Set(selection.confirmed);
    // A group action retains at most one new copy per identity. An explicit
    // choice of another copy supersedes automatic retention of its sibling.
    const retained = new Map<number, number>();
    if (state === "keep") {
      for (const index of indices) {
        const row = rows[index];
        if (!usable(row.file) || row.retainedBy !== undefined) continue;
        const key = row.copy ?? index;
        if (!retained.has(key) || key === index) retained.set(key, index);
      }
    }
    const next = values.map((v, i) => {
      if (state === "keep") {
        const winner = retained.get(rows[i].copy ?? i);
        if (winner === undefined) return v;
        if (winner !== i) return confirmed.has(i) ? v : "skip";
      } else if (!indices.has(i)) return v;
      confirmed.add(i);
      return state;
    });
    if (state === "keep" && conflictingRetention(rows, values, next)) {
      setConflict(true);
      return false;
    }
    setConflict(false);
    // Explicitly accepting the proposed value is a manual choice too.
    if (confirmed.size !== selection.confirmed.length || next.some((v, i) => v !== values[i])) {
      if (!await onChange({ lots, decisions: next, confirmed: [...confirmed].sort((a, b) => a - b) }))
        return false;
    }
    select(new Set());
    return true;
  }
  return (
    <div className="@container space-y-4 pb-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="text-xl font-semibold">{positions && positions.at(-1)?.id !== positions[0]?.id ? "Dossier de travail" : "Tri des pièces"}</h2>
          <p className="mt-1 wrap-anywhere">
            <strong>{lots.join(" · ")}</strong> · {rows.length} fichiers conservés
          </p>
          <Button type="button" variant="link" size="sm" onClick={onEdit}>
            Revoir les lots
          </Button>
          <span role="status" className="ml-2 text-xs text-muted-foreground">
            {saving || reading.busy ? "Enregistrement…" : pendingAdvice ? "Prétri actualisé · classement proposé" : recorded && !error ? "Tri enregistré" : null}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground" role="status">
            {stats.review
              ? <Button type="button" size="sm" variant="link"
                  onClick={() => { setFilter("review"); setSearch(""); select(new Set()); }}>
                  {stats.review} à vérifier avant validation
                </Button>
              : stats.keep
                ? "Tri terminé"
                : "Retenez au moins une pièce"}
          </span>
          <Button type="button" disabled={partial || !!stats.review || !stats.keep} onClick={submit}>
            Ajouter la sélection ({stats.keep})
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Filtrer les pièces" className="flex w-full flex-wrap items-center gap-1">
          <Button type="button" size="sm" variant={main ? "primary" : "outline"}
            aria-pressed={main} onClick={() => { setFilter("main"); setSearch(""); select(new Set()); }}>
            <Bookmark aria-hidden className="fill-current" /> Principales ({principal.items.length})
          </Button>
          <Button type="button" size="sm" variant={personal ? "primary" : "outline"}
            aria-pressed={personal} onClick={() => { setFilter("favorites"); setSearch(""); select(new Set()); }}>
            <Star aria-hidden className="fill-current" /> Mes favoris ({favorites.length})
          </Button>
          <Button type="button" size="sm" variant={filter === "basis" ? "primary" : "outline"}
            aria-pressed={filter === "basis"} onClick={() => { setFilter("basis"); setSearch(""); select(new Set()); }}>
            Base du chiffrage ({basis.length})
          </Button>
          {([...decisions, "all"] as const).map((f) => (
            <Button
              type="button"
              key={f}
              variant={filter === f ? "primary" : "ghost"}
              size="sm"
              className="px-2"
              aria-pressed={filter === f}
              onClick={() => {
                setFilter(f);
                select(new Set());
              }}
            >
              {f === "all" ? "Toutes" : formats[f]} ({f === "all" ? rows.length : stats[f]})
            </Button>
          ))}
          {books.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant={excel ? "primary" : "outline"}
              aria-pressed={excel}
              onClick={() => {
                setFilter("books");
                select(new Set());
              }}
            >
              Classeurs ({books.length})
            </Button>
          )}
          {(plans.length > 0 || study) && (
            <Button
              type="button"
              size="sm"
              variant={study ? "primary" : "outline"}
              aria-pressed={study}
              onClick={() => {
                setFilter("plans");
                select(new Set());
              }}
            >
              <BookOpen aria-hidden />
              Plans à étudier ({plans.length})
            </Button>
          )}
          <div className="w-full @3xl:ml-auto @3xl:w-64">
            <Input
              aria-label="Rechercher une pièce"
              placeholder={main ? "Dans les principales…" : personal ? "Dans mes favoris…" : "Titre, fichier, feuille ou dossier…"}
              type="search"
              value={search}
              onChange={(e) => {
                if (e.target.value.trim() && !search.trim() && !main && !personal && !study && !excel && positions && positions[0]?.id !== positions.at(-1)?.id)
                  setFilter("all");
                setSearch(e.target.value);
                select(new Set());
              }}
            />
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {reading.lastIndex !== undefined && reading.lastAction ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1 text-sm" role="status">
            <span className="max-w-60 truncate font-medium">{rows[reading.lastIndex].title}</span>
            {reading.lastAction === "favorite" ? " ajoutée aux favoris." : reading.lastAction === "unfavorite"
              ? " retirée des favoris." : reading.lastAction === "pin" ? " ajoutée aux principales." : " retirée des principales."}
            <Button type="button" size="sm" variant="link" onClick={reading.undoStar}>Annuler</Button>
          </div>
        ) : main ? (
          <p className="max-w-prose text-sm text-muted-foreground">
            {hasLinks && groupFormats
              ? "Ouvrez un format ou dépliez le titre pour gérer les fichiers séparément. Un format marqué comme lu suffit pour avancer d’une ligne."
              : "Le signet ajuste les principales parmi les pièces retenues. L’étoile ajoute une pièce à vos favoris."}
          </p>
        ) : personal ? (
          <p className="text-sm text-muted-foreground">Vos étoiles restent visibles ici, même après un changement de classement.</p>
        ) : <p className="max-w-prose text-sm text-muted-foreground">
          Validez les pièces retenues pour constituer la base du chiffrage.
          {version && " Ouvrez « Références du devis » pour vérifier et figer la liste."}
          {" "}Seules les pièces cochées et validées dans les références seront citées.
        </p>}
        {version && positions && onBusy && (
          <DceBasis key={version.id + id} project={project} positions={positions}
            version={version} selection={selection} rows={rows} principal={principal.items} onBusy={onBusy}/>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <ReadingError reading={reading} />
        {hasLinks && <Button type="button" size="sm" variant={groupFormats ? "secondary" : "outline"} aria-pressed={groupFormats}
          onClick={() => setGroupFormats(!groupFormats)}>
          {groupFormats && <Check aria-hidden />} Grouper les formats
        </Button>}
        {hasLinks && groupFormats && <span className="text-sm text-muted-foreground">
          {lines.length} {lines.length === 1 ? "ligne" : "lignes"} pour {relevant.length} fichiers
        </span>}
        {main && relevant.length > 0 && (
          <>
            {start && <Button type="button" size="sm" onClick={() => preview(start)}>
              <BookOpen aria-hidden />
              {!next ? "Relire les principales" : done ? "Reprendre la lecture" : "Commencer la lecture"}
            </Button>}
            <span className="text-sm text-muted-foreground" role="status">
              {done} / {lines.length} {lines.length === 1 ? "lue" : "lues"}
            </span>
          </>
        )}
        {excel && !checked.size && (
          <span className="text-sm text-muted-foreground">
            Ouvrez un classeur pour retrouver les feuilles et les lignes repérées. Aucune quantité ajoutée au
            métré.
          </span>
        )}
        {study && !checked.size && relevant.length > 0 && (
          <>
            <Button type="button" size="sm" variant="outline" onClick={() => preview(relevant[0])}>
              <Eye aria-hidden /> Commencer la lecture
            </Button>
            <span className="text-sm text-muted-foreground">
              Ordre et rôles suggérés selon le lot, les noms et les extraits. Aucune échelle validée.
            </span>
          </>
        )}
        {checked.size ? (
          <>
            <span>
              {checked.size} / {relevant.length}
            </span>
            <Button
              type="button"
              variant="outline"
              disabled={!actionable}
              onClick={() => change(checked, "keep")}
            >
              Retenir{actionable !== checked.size ? " (" + actionable + " exploitables)" : ""}
            </Button>
            <Button type="button" variant="outline" onClick={() => change(checked, "reference")}>
              Garder pour information
            </Button>
            <Button type="button" variant="outline" onClick={() => change(checked, "skip")}>
              Écarter
            </Button>
            <Button type="button" variant="ghost" onClick={() => select(new Set())}>
              Désélectionner
            </Button>
          </>
        ) : (
          !main &&
          !personal &&
          !study &&
          !excel &&
          relevant.length > 0 && (
            <Button
              type="button"
              variant="link"
              onClick={() => select(new Set(relevant.map((r) => r.index)))}
            >
              Sélectionner {relevant.length === 1 ? "la pièce" : "les " + relevant.length + " pièces"}
            </Button>
          )
        )}
        {undo && (
          <Button
            type="button"
            className="ml-auto"
            variant="ghost"
            onClick={() => {
              select(new Set());
              undo();
            }}
          >
            <Undo2 aria-hidden />
            Annuler le dernier tri
          </Button>
        )}
      </div>
      {!reader && conflictMessage}
      {Array.from(groups, ([name, items], index) => (
        <Group
          compare={row => <DceRevisionCompare row={row} inventory={rows} selection={selection} url={url} choose={choose} disabled={partial} />}
          guide={guide}
          baseIndices={baseIndices}
          key={JSON.stringify([filter, query, name, groupFormats])}
          step={study ? index + 1 : undefined}
          name={name}
          lines={items}
          initial={main || personal || !!query || filter === "basis" || first === name}
          url={url}
          preview={preview}
          values={values}
          checked={checked}
          select={select}
          change={change}
        />
      ))}
      {!relevant.length && (
        <p className="py-4 text-muted-foreground" role="status">
          {personal && !query ? (
            <>Aucun favori. <Button type="button" variant="link" onClick={() => setFilter("all")}>
              Voir toutes les pièces pour ajouter une étoile
            </Button></>
          ) : main && !query ? (
            <>Aucune pièce principale. <Button type="button" variant="link" onClick={() => setFilter("keep")}>
              Voir les retenues pour ajouter un signet
            </Button></>
          ) : !query && filter === "review" && !stats.review
            ? "Toutes les pièces ont été vérifiées."
            : filter === "basis" && !query ? "Dans Retenues, sélectionnez les pièces à citer puis cliquez sur Retenir pour les valider."
              : query && filter !== "all" && rows.some(row => row.search.includes(query))
                ? <Button type="button" variant="link" onClick={() => { setFilter("all"); select(new Set()); }}>Voir les résultats dans tout le dossier</Button>
                : "Aucune pièce dans cette vue."}
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        Cliquez sur le titre pour consulter la pièce ou ses détails. Tous les originaux sont conservés.
      </p>
      {active && reader && (
        <DcePreview
          guide={guide}
          inventory={rows}
          items={reader.items}
          position={reader.position}
          draft={reader.draft}
          update={(position, draft) => setReader({ items: reader.items, position, draft })}
          url={url}
          values={values}
          confirmedIndices={selection.confirmed}
          saving={saving || reading.busy}
          error={<>{error}{conflictMessage}</>}
          decide={(i, value) => change(new Set([i]), value)}
          close={() => setReader(null)}
        />
      )}
    </div>
  );
}
