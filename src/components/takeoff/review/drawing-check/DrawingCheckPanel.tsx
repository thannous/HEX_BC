"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { StateSign } from "@/components/ui/state-sign";
import { workspaceContent, WorkspacePanel, type WorkspacePanelControl } from "@/components/workspace";
import { fetchDrawingChecks, launchDrawingCheck, previewDrawingCheck } from "@/lib/takeoff/sheet-look/check-client";
import type { DrawingCheckPreview, DrawingCheckView } from "@/lib/takeoff/sheet-look/check-contracts";
import { DRAWING_CHECK } from "@/lib/takeoff/sheet-look/reader";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
import { cn } from "@/lib/utils";
import { amountText, euros, isClosed, isRefused, isRunning, Said, sentence, useAmountRead } from "../../sheet-look/look-price";
import { coverageText, doubtKey, doubtText, failureText, leftText, lineText, standing, strokesAt, wayOut } from "./drawing-check-model";
import type { OpenedDoubt } from "./opened-doubt";

/** How often a check under way is asked for: it takes minutes, and drawing it alone can take two. */
const FOLLOW_MS = 15_000;

/** What was asked for a sheet from here. It holds while the sheet shows the check it had then, `seen`: another one since, asked here or not, ends it. */
type Ask = { seen: string | undefined; busy?: "price" | "launch" | "started"; price?: DrawingCheckPreview; refusal?: string };
/** By sheet, ceiling and check shown, until it is answered, be it by a refusal: sent again after a lost answer, a request is the same
 *  check. For the life of the page: a tablet that is turned lays the panel out anew. */
const intents = new Map<string, string>();
type Sheet = TakeoffVectorReadingResponse["pages"][number];

/**
 * « Contrôle du dessin »: Claude looks at the measured strokes of the sheet shown and lists its doubts, asked and paid by the
 * member. It changes no quantity: a doubt opens its line, and the member decides there. Loaded apart, only where the company has it.
 */
export function DrawingCheckPanel({ jobId, page, pages, onTurn, items, title, control, itemList, isPlanHeld, opened, onOpen, onDropped }: Readonly<{
  jobId: string;
  /** The sheet shown, among those of the takeoff. */
  page: Sheet; pages: readonly Sheet[]; onTurn: (pageId: string) => void;
  /** The lines as the review holds them: other ones, and the doubts are read again. */
  items: unknown;
  title: string; control: WorkspacePanelControl;
  /** The takeoff is priced by the affaire's list of items, whose quantities no line of the drawing changes. */
  itemList: boolean;
  /** Another gesture holds the plan. */
  isPlanHeld: boolean;
  /** The doubt lit on the plan. */
  opened: string | null;
  onOpen: (doubt: OpenedDoubt) => void;
  /** The doubt lit on the plan no longer holds. */
  onDropped: () => void;
}>) {
  const [asks, setAsks] = useState<ReadonlyMap<string, Ask>>(new Map());
  const [follows, setFollows] = useState(false);
  // Closed since the page was opened: as if it had never been there. Nothing more is asked, and the lines it had folded come back.
  const [isGone, setGone] = useState(false);
  const { data, error, mutate } = useSWR<DrawingCheckView[], unknown>(isGone ? null : ["drawing-checks", jobId], () => fetchDrawingChecks(jobId), {
    refreshInterval: follows ? FOLLOW_MS : 0, shouldRetryOnError: (failure) => !isClosed(failure), revalidateOnFocus: true,
    onError: (failure) => { if (isClosed(failure)) { setGone(true); control.set(false); } },
  });
  const row = useRef<HTMLDivElement>(null), amountAt = useRef<HTMLParagraphElement>(null), note = useRef<HTMLParagraphElement>(null), progress = useRef<HTMLParagraphElement>(null);

  const view = data?.find(({ vectorPageId }) => vectorPageId === page.id), found = view?.found ?? null, isLost = error !== undefined;
  const held = asks.get(page.id), ask = held && held.seen === view?.id ? held : undefined;
  // A price ends when the sheet turns: what is still asked of the other sheets, or was refused there, stays.
  if ([...asks].some(([id, { price }]) => price && id !== page.id)) {
    setAsks(new Map([...asks].flatMap(([id, one]) => (id === page.id ? [[id, one] as const] : one.busy || one.refusal ? [[id, { ...one, price: undefined }] as const] : []))));
  }
  const isFollowed = Boolean(data?.some(isRunning)) || [...asks].some(([id, one]) => one.busy === "started" && data?.find(({ vectorPageId }) => vectorPageId === id)?.id === one.seen);
  if (isFollowed !== follows) setFollows(isFollowed);

  // A line saved since may have settled a doubt.
  const read = useRef(items);
  useEffect(() => {
    if (read.current === items) return;
    read.current = items;
    void mutate();
  }, [items, mutate]);
  // Another sheet is read from its first doubt.
  useEffect(() => { const body = progress.current?.parentElement; if (body) body.scrollTop = 0; }, [page.id]);
  const doubts = (!isLost && found?.doubts.map((doubt) => ({ ...doubt, key: doubtKey(doubt) }))) || [], isDropped = opened !== null && !doubts.some(({ key }) => key === opened);
  useEffect(() => { if (isDropped) onDropped(); }, [isDropped, onDropped]);

  const price = isLost ? undefined : ask?.price, amount = price?.connectionId ? amountText(price.estimateEuroCents, price.ceilingEuroCents) : null;
  // Folded, it is not on screen any more: opened again, the second press of a double click pays nothing. The list read again, doubts go
  // and the panel shrinks: a press aimed at another button pays nothing either.
  const isAmountRead = useAmountRead(control.choice && !control.frameFolded ? amount : null, amountAt, data);
  if (isGone) return null;

  const { id: pageId } = page, seen = view?.id;
  const put = (next: Omit<Ask, "seen"> | null) => setAsks((now) => {
    const others = new Map(now);
    if (next) others.set(pageId, { seen, ...next });
    else others.delete(pageId);
    return others;
  });
  /** Moves the keyboard to what was waited for, never the page, unless the person went on. */
  const goTo = (place: RefObject<HTMLElement | null>) => {
    if (document.activeElement === document.body || row.current?.contains(document.activeElement)) place.current?.focus({ preventScroll: true });
  };
  /** What stands in the way of a check is said under its button, which may be at the end of what scrolls. */
  const say = (next: Omit<Ask, "seen">) => { flushSync(() => put(next)); row.current?.scrollIntoView({ block: "nearest" }); };

  async function askPrice() {
    // What the request sends is under the eyes before its price is, and the button never leaves them for it.
    flushSync(() => put({ busy: "price" }));
    for (const place of [note, row]) place.current?.scrollIntoView({ block: "nearest" });
    try {
      const priced = await previewDrawingCheck(jobId, pageId);
      // A check this screen does not show yet is read, not paid for again.
      if (priced.hasCheck && !found) {
        await mutate();
        return put(null);
      }
      // An amount moves nothing: what pays would come under a finger that still presses.
      if (!priced.connectionId) return say({ price: priced });
      flushSync(() => put({ price: priced }));
      goTo(amountAt);
    } catch (failure) {
      say({ refusal: sentence(failure) });
      // The company may have been closed since: the list says so, and the panel goes.
      if (isClosed(failure)) await mutate();
    }
  }

  async function launch(shown: DrawingCheckPreview, expectedConnectionId: string, pressedAt: number) {
    // Too soon, the press shows the amount and pays nothing.
    if (!isAmountRead(true, pressedAt)) {
      goTo(amountAt);
      amountAt.current?.scrollIntoView({ block: "nearest" });
      return;
    }
    const { ceilingEuroCents, hasCheck } = shown, intent = `${pageId}:${ceilingEuroCents}:${seen ?? ""}`, intentKey = intents.get(intent) ?? crypto.randomUUID();
    intents.set(intent, intentKey);
    put({ busy: "launch", price: shown });
    try {
      // The server refuses to pay for a first check that came meanwhile, not for one more: a colleague's newer one is read here instead.
      if (hasCheck) {
        const now = await fetchDrawingChecks(jobId);
        await mutate(now, { revalidate: false });
        if (now.find(({ vectorPageId }) => vectorPageId === pageId)?.id !== seen) return put(null);
      }
      await launchDrawingCheck(jobId, { vectorPageId: pageId, intentKey, expectedConnectionId, ceilingEuroCents, hasCheck });
      intents.delete(intent);
      flushSync(() => put({ busy: "started" }));
      goTo(progress);
      progress.current?.scrollIntoView({ block: "nearest" });
      await mutate();
    } catch (failure) {
      const refused = isRefused(failure);
      if (refused) intents.delete(intent);
      // Its answer may be all that was lost, or a colleague asked first: a check that came since is what was wanted, and ends this ask.
      await mutate();
      say({ refusal: sentence(failure), ...(refused ? {} : { price: shown }) });
    }
  }

  const isWaiting = isRunning(view) || ask?.busy === "started", isAsking = ask?.busy === "price" || ask?.busy === "launch";
  const coverage = found && coverageText(found);
  // The other sheets speak here too: a check that ends once the sheet was turned, or doubts found when the review is opened again, would not be seen.
  const elsewhere = pages.flatMap((sheet) => {
    const one = sheet.id === pageId ? undefined : data?.find(({ vectorPageId }) => vectorPageId === sheet.id), word = one ? standing(one) : "fait";
    return word === "fait" ? [] : [{ sheet, word }];
  });
  const own = view && standing(view), words = [own, ...elsewhere.map(({ word }) => word)], listed = data?.reduce((sum, one) => sum + (one.found?.doubts.length ?? 0), 0) ?? 0;
  const count = isLost ? undefined : isWaiting || ask?.busy === "launch" ? "en cours"
    : listed > 0 || words.includes("à voir") ? <span className="inline-flex items-center gap-1"><StateSign kind="proposed" />{listed > 0 ? <>{listed} <span className="sr-only">à voir</span></> : "à voir"}</span>
      : words.includes("en cours") ? "en cours" : own;
  // Two lines in a column, one on a sheet along the bottom, from the start: the amount takes the place of « Voir le prix » and the
  // keyboard, and what pays comes where there was only a sentence. Pinned, the row can only go down: what pays is under the amount.
  // After the doubts, in the part that scrolls, it can only go up: what pays is over it. Either way, never under a finger that still presses.
  const askRow = !isLost && data && !isWaiting && <div ref={row} className="@container w-full text-sm">
    <div className={cn("flex items-start gap-x-4 gap-y-1 *:min-h-9 @md:flex-row @md:flex-wrap @md:items-center pointer-coarse:*:min-h-11", doubts.length > 0 ? "flex-col-reverse" : "flex-col")}>
      {amount && <p ref={amountAt} tabIndex={-1} className="m-0 flex items-center font-medium outline-none">{amount}</p>}
      <Button variant="outline" disabled={isAsking} focusableWhenDisabled leftIcon={isAsking && <Spinner aria-hidden="true" />}
        onClick={(event) => void (price?.connectionId ? launch(price, price.connectionId, event.timeStamp) : askPrice())}>
        {ask?.busy === "price" ? "Calcul du prix…" : ask?.busy ? "Demande en cours…" : amount ? "Contrôler cette feuille" : price ? "Actualiser" : found ? "Contrôler de nouveau" : "Voir le prix"}</Button>
      {ask?.refusal ? <p role="alert" className="m-0 flex items-center text-danger"><span><Said text={ask.refusal} /></span></p>
        : !amount && <p role={price && "status"} className="m-0 flex items-center text-muted-foreground"><span>{price ? <Said text="Ajoutez ou vérifiez votre clé Claude dans Mon profil." /> : !ask && "Payant, avec votre clé Claude."}</span></p>}
    </div>
  </div>;
  return (
    // Beside doubts, the button that pays again comes after them: pinned, it would hide what was paid for.
    <WorkspacePanel panelKey="check" title={title} count={count} control={control} footer={(doubts.length === 0 && askRow) || undefined}
      bodyClassName={cn(workspaceContent.body, "gap-2! text-sm")}>
      {isLost ? <>
        <p role="alert" className="m-0 text-danger">{sentence(error)}</p>
        <Button size="sm" variant="outline" className="w-fit" onClick={() => void mutate()}>Réessayer</Button>
      </> : !data ? <p className="m-0 text-muted-foreground">Chargement…</p> : <>
        <p ref={progress} role="status" tabIndex={-1} className="m-0 outline-none empty:hidden">{isWaiting ? "Claude regarde la feuille… Comptez quelques minutes : vous pouvez quitter cette page, mais laissez MergeOne ouvert." : null}</p>
        {!isWaiting && view?.state === "failed" && <p className="m-0 text-warning"><Said text={failureText(view)} /></p>}
        {!isWaiting && !view && <p className="m-0">Claude signale les tracés sans diamètre qui semblent faux : pas du tuyau, en double, ou d’un autre réseau. Il ne change aucune quantité.</p>}

        {doubts.length > 0 && <ul aria-label="Doutes" className="m-0 flex list-none flex-col gap-2 p-0">
          {doubts.map(({ key, ...doubt }) => {
            const { question, sentence: said } = doubtText(page, doubt), at = strokesAt(page, doubt);
            return <li key={key} aria-current={key === opened || undefined} className="flex flex-col gap-1 rounded-control border border-border-subtle p-2 aria-[current]:border-border-chosen aria-[current]:bg-secondary">
              <h3 className="m-0 text-sm font-semibold">{question}</h3>
              <p className="m-0">{said}</p>
              <div className="flex flex-wrap gap-1">{doubt.lines.map((line) => <Button key={line.id} size="sm" variant="outline" disabled={isPlanHeld}
                onClick={() => onOpen({ key, line: line.id, at, said: doubtText(page, { ...doubt, lines: [line] }).sentence })}>{doubt.lines.length > 1 ? lineText(page, line) : "Ouvrir la ligne"}</Button>)}</div>
            </li>;
          })}
        </ul>}
        {doubts.length > 0 && <p className="m-0 text-foreground-secondary">{wayOut(doubts, itemList)}</p>}
        {doubts.length > 0 && itemList && <p className="m-0">Corriger cette ligne ne change pas le prix du poste retenu.</p>}
        {elsewhere.length > 0 && <div role="group" aria-label="Autres feuilles" className="flex flex-wrap gap-1">{elsewhere.map(({ sheet, word }) => (
          <Button key={sheet.id} size="sm" variant="outline" className="h-auto min-h-8 shrink py-1 text-start whitespace-normal wrap-anywhere" disabled={isPlanHeld} onClick={(event) => {
            // The button goes with the turn: the keyboard stays in the panel.
            event.currentTarget.closest<HTMLElement>("[data-workspace-panel]")?.focus({ preventScroll: true });
            onTurn(sheet.id);
          }}>{sheet.plan_file_id === page.plan_file_id ? "" : `${sheet.source_file_name ?? "Plan"} · `}Page {sheet.source_page} : {word}</Button>))}</div>}
        {found && <div className="flex flex-col gap-1 text-foreground-secondary">
          {leftText(found).map((text) => <p key={text} className={cn("m-0", found.tooMany && "text-warning")}>{text}</p>)}
          <p className={cn("m-0", coverage?.isUnsure && "text-warning")}>{coverage?.text}
            {view?.state === "done" && view.costEuroCents ? ` Payé ${euros(view.costEuroCents)}.` : ""}</p>
        </div>}
        {doubts.length > 0 && askRow}
        {/* Said from the press that asks the price on, so that the price moves nothing. Not in what is pinned: on a low screen, it would push out what pays. */}
        {!isWaiting && ask && <p ref={note} className="m-0 text-xs text-muted-foreground">{listed - doubts.length >= DRAWING_CHECK.maxDoubtsOfReading
          && `Ce métré montre déjà ${DRAWING_CHECK.maxDoubtsOfReading} doutes : ceux de cette feuille attendront s’ils sont plus courts. `}Le contrôle se paie avec votre clé Claude. La demande envoie à Anthropic, qui édite Claude, l’image de la feuille entière, cartouche compris, avec le réseau et la longueur des tracés. Anthropic les conserve 30 jours aux États-Unis, plus longtemps en cas de signalement.</p>}
      </>}
    </WorkspacePanel>
  );
}
