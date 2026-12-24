"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, Loader2, LocateFixed } from "lucide-react";
import Link from "next/link";

import { Button, buttonVariants } from "@/components/ui/button";
import { StateSign } from "@/components/ui/state-sign";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkspaceNarrow } from "@/components/workspace";
import { COUNT_FORMAT } from "@/lib/format/fr";
import { cn } from "@/lib/utils";
import { NETWORKS } from "@/lib/takeoff/trade-keys";
import type { ReviewAnswerCommand, ReviewQuestionsView } from "@/lib/takeoff/vectors/review-questions-contracts";
import { pluralCount } from "@/lib/text/plural";

import { NETWORK_GROUPS, penColour, penDashes, questionEntries, type AnswersLeft, type QuestionAnswer, type QuestionEntry, type QuestionPen } from "./review-questions-model";
import type { QuestionsBlocker } from "./useReviewQuestions";

// « Réseaux à nommer »: the question shown, its proof in a few words and its answers, then what is left to name, what was
// answered and what the sorting set aside. No answer is ever preselected, set apart or focused: the member alone knows the plan.
// How many sheets an entry is drawn on is said once, where they are turned (« Page 3 · 2 sur 6 »).

const NOT_COUNTED = "Ne pas compter";
/** What the plan says nobody has to lay, first of what is set aside. */
const EXISTING = "Existant ou hors lot";
const BLOCKED: Record<QuestionsBlocker, string> = {
  room: "Terminez ou annulez la pièce en cours pour voir ces traits.",
  trace: "Terminez ou annulez le tracé en cours pour voir ces traits.",
  surface: "Terminez ou annulez la déduction en cours pour voir ces traits.",
  scale: "Terminez ou annulez le contrôle d’échelle en cours pour voir ces traits.",
};
const STROKES_MISSING = {
  unread: "Traits non chargés.",
  all: "Ces traits ne peuvent pas être montrés sur cette feuille.",
  some: "Une partie seulement de ces traits est montrée.",
} as const;
/** Whether the strokes of the entry shown are on the plan. */
export type StrokesState = { state: "ready" | "loading" } | { state: "missing"; what: "all" | "some" } | { state: "missing"; what: "unread"; retry: () => void };
const TABS = [["question", "À nommer"], ["answered", "Répondues"], ["aside", "Écartés"]] as const;
/** Rows a list shows at once: past them, a stroke is found on the plan. */
const ROWS = 200;
/** The answers show no hover: after a click, the next question's own answer comes under the pointer and would look chosen. */
const ANSWER = "hover:border-border hover:bg-surface hover:text-foreground-secondary";

const sheets = (count: number) => pluralCount(count, "feuille");
const answerWord = (answer: ReviewAnswerCommand["answer"]) => answer === null ? "réponse annulée" : answer === "autre" ? "non compté" : answer;
const capital = (words: string) => words.charAt(0).toLocaleUpperCase("fr") + words.slice(1);

/** How the pen draws: its colours, its width and its dashes. */
function PenSample({ pen, className }: Readonly<{ pen: QuestionPen; className?: string }>) {
  const colours = penColour(pen) ? pen.colors.filter((colour) => colour.startsWith("#")).slice(0, 3) : [];
  const width = Math.max(2, Math.min(6, 1.5 + pen.width * 2));
  const lines = colours.length ? colours : ["var(--muted-foreground)"];
  return (
    <svg aria-hidden="true" viewBox="0 0 56 20" className={cn("shrink-0", className)}>
      {lines.map((colour, index) => (
        <line key={colour} x1={3} x2={53} y1={(20 / (lines.length + 1)) * (index + 1)} y2={(20 / (lines.length + 1)) * (index + 1)}
          stroke={colour} strokeWidth={width} strokeDasharray={penDashes(pen)} />
      ))}
    </svg>
  );
}

/** « Relire le plan » or « Ouvrir les postes »: what the answers are for. A reading opens on its own price and confirmation. */
function Go({ to, primary = false }: Readonly<{ to: AnswersLeft; primary?: boolean }>) {
  return <Link href={to.href} className={buttonVariants({ variant: primary ? "primary" : "outline", className: "h-11 px-4" })}>{to.go}</Link>;
}

/** Every pipe network but those already offered, by its code and its name, in the question's own place: no key answers
 *  before the member chooses. */
function NetworkPicker({ offered, answer, close }: Readonly<{ offered: readonly string[]; answer: (value: QuestionAnswer) => void; close: () => void }>) {
  return NETWORK_GROUPS.map(({ label, codes }) => {
    const others = codes.filter((code) => !offered.includes(code));
    return others.length ? (
      <section key={label} aria-label={label} className="flex flex-col gap-1">
        <h4 className="m-0 text-xs font-medium text-muted-foreground">{label}</h4>
        <div className="grid grid-cols-2 gap-1 @xl:grid-cols-3 @3xl:grid-cols-5">
          {others.map((code) => (
            <Button key={code} variant="outline" size="lg" className={cn("h-auto min-h-11 justify-start gap-2 px-2 py-1 text-start text-sm whitespace-normal", ANSWER)}
              title={NETWORKS[code].label} onClick={() => { close(); answer(code); }}>
              <span className="w-13 shrink-0">{code}</span>{" "}<span className="line-clamp-2 min-w-0 text-xs font-normal">{NETWORKS[code].label}</span>
            </Button>
          ))}
        </div>
      </section>
    ) : null;
  });
}

type Failure = { message: string; retry: (() => void) | null; reload: (() => void) | null };

/**
 * At the same place whatever the question, so that nothing moves under the member's finger: the answer to this question that
 * was not kept, else the way back to the question a tap on the plan left, else the last answer kept and its undo, else how to
 * find what is not listed. `head`: a wide panel under the plan has room for it in the band of its title, and leaves the rest
 * to the plan; anywhere else it stands under the panel.
 */
export function AnswersBar({ head = false, failure, back, kept, several, busy, undo }: Readonly<{
  head?: boolean; failure: Failure | null; back: { name: string; go: () => void } | null;
  kept: { name: string; pen: QuestionPen; command: ReviewAnswerCommand } | null; several: boolean; busy: boolean; undo: () => void;
}>) {
  const narrow = useWorkspaceNarrow();
  if (head && !narrow) return null;
  return (
    <div className={cn("flex min-h-11 min-w-0 items-center gap-2 text-sm", head ? "mr-6 max-w-100 @max-xl:hidden" : "shrink-0 border-t border-border-subtle px-4 py-2", !head && narrow && "@xl:hidden")}>
      {failure ? <div role="alert" className="flex min-w-0 flex-1 items-center gap-2 text-danger">
        <StateSign kind="blocking" />
        <span className="min-w-0 flex-1">{failure.message}</span>
        {failure.retry ? <Button variant="outline" className="h-11" disabled={busy} onClick={failure.retry}>Réessayer</Button> : null}
        {failure.reload ? <Button variant="outline" className="h-11" disabled={busy} onClick={failure.reload}>Recharger</Button> : null}
      </div> : back ? <Button variant="outline" className="h-11" disabled={busy} onClick={back.go}>Revenir à {back.name}</Button> : kept ? <>
        <PenSample pen={kept.pen} className="h-5! w-10!" />
        <span className="min-w-0 flex-1">{kept.name} : <strong className="font-semibold">{answerWord(kept.command.answer)}</strong>
          {several && kept.command.answer !== null ? `, ${sheets(kept.command.targets.length)}` : null}</span>
        <Button variant="outline" className="h-11" disabled={busy} onClick={undo}>{kept.command.answer === null ? "Rétablir" : "Annuler"}</Button>
      </> : <span className="text-xs text-muted-foreground">Un tuyau manque ? Touchez-le sur le plan.</span>}
    </div>
  );
}

export function ReviewQuestionsPanel({ view, unread, open, entry, nameOf, pageId, spared, spare, turnTo, locate, blocked, strokes, ready, choose, answer,
  sending, busy, answered, kept, failed, left }: Readonly<{
  view: ReviewQuestionsView | null;
  /** The list could not be read. */
  unread: { message: string; busy: boolean; retry: () => void } | null;
  open: boolean;
  /** The entry shown: null once nothing is left to ask. */
  entry: QuestionEntry | null;
  nameOf: (pen: QuestionPen) => string;
  pageId: string | null;
  /** The entry's sheets its answer leaves out. */
  spared: ReadonlySet<string>;
  spare: (page: string) => void;
  /** Turns the plan to a sheet, and brings the entry's strokes into view; null while something else holds the plan. */
  turnTo: ((page: string) => void) | null;
  locate: (() => void) | null;
  blocked: QuestionsBlocker | null;
  strokes: StrokesState;
  /** The member saw the strokes, or was told they cannot be shown: they may answer. */
  ready: boolean;
  choose: (entry: QuestionEntry) => void;
  answer: (value: QuestionAnswer | null) => void;
  /** The answer on its way for the entry shown; `busy`: any, one taken back included. */
  sending: ReviewAnswerCommand | null;
  busy: boolean;
  /** How many answers were kept since the panel was drawn, and the last one. */
  answered: number;
  kept: ReviewAnswerCommand | null;
  /** An answer to this entry was not kept. */
  failed: (entry: QuestionEntry) => boolean;
  /** What is left to do with the answers this takeoff does not count. */
  left: AnswersLeft | null;
}>) {
  const heading = useRef<HTMLHeadingElement>(null), others = useRef<HTMLButtonElement>(null);
  const named = useId(), scope = useId();
  /** The list the member turned to, and the networks they opened, while the same entry shows. */
  const [turnedTo, setTurnedTo] = useState<{ entry: string | undefined; tab: QuestionEntry["kind"] } | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const picks = entry !== null && picking === entry.id && ready && !busy;
  // Another entry shows: it is read from its top, its row in sight beside it, and the focus the former one's buttons held
  // goes to its heading, never to one of its answers.
  const shown = useRef({ id: entry?.id, answered, open: false, picks });
  useEffect(() => {
    const was = shown.current;
    if (was.id === entry?.id && was.answered === answered && was.open === open && was.picks === picks) return;
    shown.current = { id: entry?.id, answered, open, picks };
    const title = heading.current, focus = document.activeElement;
    if (!open || !title) return;
    const panel = title.closest("[data-review-questions]");
    panel?.querySelector("li [aria-current]")?.scrollIntoView?.({ block: "nearest" });
    title.scrollIntoView?.({ block: "nearest" });
    // The networks folded, the focus is back on what opened them.
    if (was.picks && !picks && was.id === entry?.id && was.answered === answered && others.current) others.current.focus({ preventScroll: true });
    else if (!focus || focus === document.body || !focus.isConnected || panel?.contains(focus)) title.focus({ preventScroll: true });
  }, [answered, entry?.id, open, picks]);

  if (!view) return unread ? <div role="alert" className="flex flex-wrap items-center gap-4 p-4 text-sm text-danger">
    <p className="m-0 min-w-0 flex-1 basis-48">{unread.message}</p>
    <Button variant="outline" className="h-11" loading={unread.busy} onClick={unread.retry}>Réessayer</Button>
  </div> : null;

  const several = view.sheets.length > 1;
  const can = view.can_answer && (entry?.kind !== "aside" || entry.answerable);
  const pages = entry?.targets.map(({ page }) => page) ?? [], at = pageId ? pages.indexOf(pageId) : -1;
  const here = at >= 0 ? pages[at] : null, out = pages.filter((page) => spared.has(page));
  const step = (by: 1 | -1) => turnTo?.(pages[at < 0 ? (by === 1 ? 0 : pages.length - 1) : (at + by + pages.length) % pages.length]);
  const numberOf = (page: string) => view.sheets.find(({ id }) => id === page)?.page;
  // Where the plan names the network of strokes it does not say to lay, the member only says whether they count.
  const count = entry && entry.kind !== "answered" ? entry.named : undefined;
  const choices = entry && entry.kind !== "answered" && !count ? entry.choices : [];
  // A question that only asks whether the strokes count is as tall as the others.
  const full = can && (choices.length > 0 || (count !== undefined && entry?.kind === "question"));
  const offered: readonly string[] = entry?.kind === "answered" ? [entry.answer] : count ? [count] : choices;
  const elsewhere = sending?.answer != null && sending.answer !== "autre" && sending.answer !== count && !choices.some((code) => code === sending.answer);
  const entries = questionEntries(view), tabbed = (tab: QuestionEntry["kind"]) => entries.filter(({ kind }) => kind === tab);
  const wanted = (turnedTo && turnedTo.entry === entry?.id ? turnedTo.tab : null) ?? entry?.kind;
  const tab = TABS.find(([kind]) => kind === wanted && tabbed(kind).length > 0)?.[0] ?? TABS.find(([kind]) => tabbed(kind).length > 0)?.[0] ?? "question";

  const rows = (list: readonly QuestionEntry[]) => (
    <ul className="flex flex-col">
      {list.map((candidate) => {
        const current = candidate.id === entry?.id, name = nameOf(candidate.pen), lost = failed(candidate);
        const says = candidate.kind === "answered" ? answerWord(candidate.answer) : null, why = candidate.kind === "aside" && candidate.existing ? capital(candidate.reason) : null;
        return (
          <li key={candidate.id}>
            <Button variant="ghost" size="lg" aria-current={current || undefined} title={candidate.pen.layer ?? undefined}
              aria-label={[name, says, why, lost ? "réponse non enregistrée" : null].filter(Boolean).join(", ")} onClick={() => choose(candidate)} disabled={busy}
              className={cn("relative h-auto min-h-9 w-full justify-start gap-2 rounded-none border-0 px-4 text-sm font-normal text-foreground pointer-coarse:min-h-11 hover:bg-muted/50",
                current && "bg-muted font-semibold before:absolute before:inset-y-0 before:left-0 before:w-1 before:bg-foreground hover:bg-muted")}>
              <PenSample pen={candidate.pen} className="h-5! w-10!" />
              <span className="min-w-0 flex-1 truncate text-start">{name}</span>
              {lost ? <StateSign kind="blocking" /> : null}
              {says ? <span className="shrink-0 font-semibold">{says}</span> : why ? <span className="shrink-0 text-xs text-muted-foreground">{why}</span> : null}
            </Button>
          </li>
        );
      })}
    </ul>
  );
  const listed = view.aside.length > ROWS ? new Set(view.aside.slice(0, ROWS).map(({ id }) => id)) : null;
  const unlisted = view.left_out + Math.max(0, view.aside.length - ROWS);
  const unsorted = view.sheets.filter(({ sorted }) => !sorted).length;
  const note = (words: string) => <p className="m-0 px-4 py-2 text-xs text-muted-foreground">{words}</p>;
  const onPages = (on: readonly string[]) => on.length > 3 ? sheets(on.length) : `page${on.length > 1 ? "s" : ""} ${on.map(numberOf).join(", ")}`;
  // A sign says where it is read, when it is not on every sheet the question is about.
  const signs = entry?.kind !== "question" ? [] : entry.evidence.length === 0 ? ["Aucun indice trouvé sur le plan."]
    : entry.evidence.map(({ text, pages: on }) => pages.every((page) => on.includes(page)) ? text : `${text} (${onPages(on)})`);

  // What an answer does not reach: the sheets left out, and the strokes a label names, which keep its network.
  const besides = [out.length === 0 ? null : onPages(out),
    entry?.kind === "question" && entry.shared ? "les tracés étiquetés" : null].filter(Boolean).join(" et ");
  const scopeWords = besides && `Sauf ${besides}`;
  // The buttons keep their place from a question to the next: on the last line when stacked, on the first beside the question.
  const answers = entry && can ? <div className="flex flex-col @3xl:flex-col-reverse">
    <div aria-live="polite">{scopeWords ? <p id={scope} className="m-0 mb-2 text-sm @3xl:mt-2 @3xl:mb-0">{scopeWords}</p> : null}</div>
    <div role="group" aria-label={several ? `Réponse pour ${sheets(pages.length - out.length)}` : "Réponses"} aria-describedby={scopeWords ? scope : undefined} className="flex flex-col gap-2">
      {choices.length > 0 ? (
        <div className="grid grid-cols-3 gap-2">
          {choices.map((code) => (
            <Button key={code} variant="outline" size="xl" className={cn("h-14 min-w-0 px-1", ANSWER)} disabled={busy || !ready} loading={sending?.answer === code}
              title={NETWORKS[code].label} aria-label={`${code} — ${NETWORKS[code].label}`} onClick={() => answer(code)}>{code}</Button>
          ))}
        </div>
      ) : null}
      {count ? <div className="flex gap-2">
        <Button variant="outline" size="xl" className={cn("h-14 min-w-0 flex-1 px-2", ANSWER)} disabled={busy || !ready} loading={sending?.answer === count}
          title={NETWORKS[count].label} onClick={() => answer(count)}>Compter en {count}</Button>
        {entry.kind === "question" ? <Button variant="outline" size="xl" className={cn("h-14 min-w-0 flex-1 px-2", ANSWER)} disabled={busy || !ready}
          loading={sending?.answer === "autre"} onClick={() => answer("autre")}>{NOT_COUNTED}</Button> : null}
      </div> : null}
      <div className="flex flex-wrap gap-2">
        <Button ref={others} variant="outline" size="lg" className={cn("h-11 min-w-fit flex-1 px-2 pointer-coarse:min-w-fit text-sm", ANSWER)} disabled={busy || !ready} loading={elsewhere}
          onClick={() => setPicking(entry.id)}>{offered.some((code) => code !== "autre") ? "Autre réseau" : "Choisir un réseau"}</Button>
        {(entry.kind === "question" && !count) || (entry.kind === "answered" && entry.answer !== "autre") ? <Button variant="outline" size="lg" className={cn("h-11 min-w-fit flex-1 px-2 pointer-coarse:min-w-fit text-sm", ANSWER)}
          disabled={busy || !ready} loading={sending?.answer === "autre"} onClick={() => answer("autre")}>{NOT_COUNTED}</Button> : null}
        {entry.kind === "answered" ? <Button variant="outline" size="lg" className="h-11 min-w-fit flex-1 px-2 pointer-coarse:min-w-fit text-sm" disabled={busy || !ready} loading={sending?.answer === null}
          onClick={() => answer(null)}>Annuler la réponse</Button> : null}
      </div>
    </div>
  </div> : null;

  return (
    // The height of a full question is kept from one to the next, so that neither the plan nor the list jumps. An answer given
    // is shorter: no hole is left in it.
    <div data-review-questions="" className={cn("flex min-h-0 flex-auto flex-col @max-xl:overflow-y-auto @xl:grid", picks ? null : "@xl:grid-cols-[minmax(0,1fr)_18rem]", entry && view.can_answer && "@3xl:min-h-45", full && "@xl:min-h-81")}>
      <p role="status" className="sr-only">{kept ? `${capital(answerWord(kept.answer))}, enregistré pour ${sheets(kept.targets.length)}.` : answered > 0 ? "Réponse annulée." : ""}</p>
      <section aria-labelledby={named} className={cn("flex min-w-0 shrink-0 flex-col p-4 @xl:relative @xl:min-h-0 @xl:overflow-y-auto", full && "@max-xl:min-h-81", picks && "@max-xl:shrink")}
        onKeyDown={picks ? (event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          event.preventDefault();
          event.stopPropagation();
          setPicking(null);
        } : undefined}>
        {!entry ? <>
          <h3 id={named} ref={heading} tabIndex={-1} className="m-0 text-md font-semibold outline-none not-last:mb-4">
            {left ? left.end : "Plus rien à nommer."}</h3>
          {left ? <div><Go to={left} primary /></div> : null}
        </> : <div className={cn("grid flex-1 gap-x-6 gap-y-2", !picks && "@3xl:grid-cols-[minmax(0,11fr)_minmax(0,10fr)]")}>
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex items-start gap-2">
              <h3 id={named} ref={heading} tabIndex={-1} className="m-0 flex min-w-0 flex-1 scroll-mt-4 flex-col gap-1 text-md font-semibold outline-none">
                <span>{picks ? "Autre réseau" : entry.kind === "question" ? count ? "Ce réseau est-il à compter ?" : "Quel est ce réseau ?"
                  : entry.kind === "aside" ? entry.existing ? EXISTING : "Tracé écarté" : entry.answer === "autre" ? "Non compté" : `${entry.answer} — ${NETWORKS[entry.answer].label}`}</span>{" "}
                <span className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 text-sm font-normal text-foreground">
                  <PenSample pen={entry.pen} className="h-6! w-14!" />{nameOf(entry.pen)}{" "}
                  {picks ? <span className="text-muted-foreground">{scopeWords}</span> : entry.pen.layer ? <span className="min-w-0 truncate text-xs text-muted-foreground" title={entry.pen.layer}>calque {entry.pen.layer}</span> : null}
                </span>
              </h3>
              {picks ? <Button variant="outline" className="h-11" leftIcon={<ArrowLeft />} onClick={() => setPicking(null)}>Retour</Button>
                : <Button variant="outline" size="icon-lg" className="size-11" aria-label="Montrer ces traits sur le plan" title="Montrer ces traits sur le plan"
                  disabled={!locate} onClick={() => locate?.()}><LocateFixed /></Button>}
            </div>
            {picks ? null : <>
              {pages.length > 1 ? (
                <div className="-ml-2 flex flex-wrap items-center gap-1">
                  <Button variant="ghost" size="icon-lg" className="size-11" aria-label="Feuille précédente" disabled={!turnTo} onClick={() => step(-1)}><ChevronLeft /></Button>
                  <span className="min-w-24 text-center text-sm tabular-nums" aria-live="polite">{here ? `Page ${numberOf(here)} · ${at + 1} sur ${pages.length}` : "Autre feuille"}</span>
                  <Button variant="ghost" size="icon-lg" className="size-11" aria-label="Feuille suivante" disabled={!turnTo} onClick={() => step(1)}><ChevronRight /></Button>
                  {can && entry.kind !== "answered" ? <Button variant="outline" size="lg" aria-pressed={here !== null && spared.has(here)}
                    className="ml-auto h-11 px-2 text-sm aria-pressed:border-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
                    disabled={busy || !here || (!spared.has(here) && out.length === pages.length - 1)} onClick={() => here && spare(here)}>
                    {here && spared.has(here) ? "Feuille exclue" : "Exclure cette feuille"}</Button> : null}
                </div>
              ) : null}
              <div className="flex flex-col gap-1 text-sm text-foreground-secondary empty:hidden">
                {blocked ? <p className="m-0">{BLOCKED[blocked]}</p>
                  : strokes.state === "loading" && !ready ? <p className="m-0 flex items-center gap-2 text-muted-foreground"><Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />Chargement des traits…</p>
                    : <>
                      {signs.map((sentence) => <p key={sentence} className="m-0">{sentence}</p>)}
                      {entry.kind === "aside" && !entry.existing ? <p className="m-0">{capital(entry.reason)}</p> : null}
                      {strokes.state === "missing" ? <p className="m-0 flex items-center gap-2">{STROKES_MISSING[strokes.what]}
                        {strokes.what === "unread" ? <Button variant="outline" className="h-11" onClick={strokes.retry}>Réessayer</Button> : null}</p> : null}
                    </>}
              </div>
            </>}
          </div>
          {picks ? <div className="flex flex-col gap-4">
            <NetworkPicker offered={offered} answer={answer} close={() => setPicking(null)} />
          </div> : <div className="flex flex-col justify-end @3xl:justify-start">{answers}</div>}
        </div>}
      </section>
      <div className={cn("flex min-h-32 min-w-0 flex-auto flex-col border-t border-border-subtle @xl:relative @xl:border-t-0 @xl:border-l", picks && "hidden")}>
        <Tabs value={tab} onValueChange={(value) => setTurnedTo({ entry: entry?.id, tab: value as QuestionEntry["kind"] })} className="min-h-0 flex-1 gap-0 @xl:absolute @xl:inset-0">
          <TabsList variant="line" className="h-auto! w-full shrink-0 gap-0 border-b border-border-subtle px-2 py-0">
            {TABS.map(([kind, label]) => <TabsTrigger key={kind} value={kind} disabled={tabbed(kind).length === 0} className="h-11 px-1 text-sm group-data-horizontal/tabs:after:bottom-0">
              {label}{" "}<span className="font-normal tabular-nums">{COUNT_FORMAT.format(tabbed(kind).length)}</span></TabsTrigger>)}
          </TabsList>
          <TabsContent value={tab} className="min-h-0 overflow-y-auto overscroll-contain">
            {tab === "answered" && left && entry ? <div className="flex items-center gap-2 border-b border-border-subtle px-4 py-2">
              <p className="m-0 min-w-0 flex-1 text-xs text-foreground-secondary">{left.words}</p><Go to={left} />
            </div> : null}
            {tab === "aside" ? [...new Set([...(view.aside.some(({ existing }) => existing) ? [EXISTING] : []), ...view.aside.flatMap(({ existing, reason }) => existing ? [] : reason)])].map((reason) => {
              const group = tabbed("aside").filter((candidate) => candidate.kind === "aside" && (candidate.existing ? EXISTING : candidate.reason) === reason && (!listed || listed.has(candidate.id)));
              return group.length > 0 ? <section key={reason} aria-label={capital(reason)}>
                <h4 className="m-0 px-4 pt-2 pb-1 text-xs font-medium text-muted-foreground">{capital(reason)}</h4>
                {rows(group)}
              </section> : null;
            }) : rows(tabbed(tab))}
            {tab === "aside" && unlisted > 0 ? note(`${pluralCount(unlisted, "autre tracé", "autres tracés")} non ${unlisted > 1 ? "listés" : "listé"}.`) : null}
            {tab === "question" && unsorted > 0 ? note(`${sheets(unsorted)} ${unsorted > 1 ? "n’ont pas été triées" : "n’a pas été triée"}.`) : null}
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
