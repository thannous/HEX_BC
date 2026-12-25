"use client";

import { ScanSearch } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import useSWR from "swr";

import { useToast } from "@/components/feedback/toast-provider";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Spinner } from "@/components/ui/spinner";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { euroInputFromCents } from "@/lib/money";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import type { TakeoffPreparation, TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { fetchSheetLooks, launchSheetCard, previewSheetCards } from "@/lib/takeoff/sheet-look/client";
import { SHEET_LOOK_FAILURES, SHEET_LOOK_REFUSALS, type SheetCardHold, type SheetCardPreview, type SheetLookView } from "@/lib/takeoff/sheet-look/contracts";
import { cn } from "@/lib/utils";
import { sheetKey, sheetsToRead } from "./sheets-to-read";

/** How often a card under way is asked for: it takes minutes. */
const FOLLOW_MS = 5_000;
/** The most sheets of one gesture (sheetLookRequestSchema). */
const MAX_SHEETS = 3;
/** How long the amount stays on screen before a press pays: an impatient second press comes sooner, a person who read it later. */
const READ_MS = 800;
/** How long a refusal stays in a notice, when its line is gone: a few names and a sentence to read. */
const GONE_MS = 15_000;

/** `seen`: the card this screen showed when the price was asked. */
type Price = SheetCardPreview["sheets"][number] & { seen?: string };
const PROFILE = "/dashboard/profile#section-cle-api-claude";
const isRunning = (look?: SheetLookView) => look?.state === "preparing" || look?.state === "sent";
const isClosed = (error: unknown) => isTakeoffApiError(error) && error.status === 404;
/** Refused, the prices shown no longer hold. Without an answer, they still do. */
const isRefused = (error: unknown) => isTakeoffApiError(error) && error.status >= 400 && error.status < 500;
const sentence = (error: unknown) => userErrorMessage(error, "La réponse n’est pas arrivée : réessayez.");
const euros = (cents: number) => `${euroInputFromCents(cents)}\u00a0€`;
const penTypes = (count: number) => (count > 1 ? `${count} types de traits` : "1 type de trait");

/** What the last card of a sheet became. The pens it names are not counted: the takeoff may still set one aside. */
function lookText(look: SheetLookView) {
  if (isRunning(look)) return "Claude regarde la feuille…";
  const end = look.costEuroCents ? ` (${euros(look.costEuroCents)}).` : ".", held = look.held ?? 0;
  if (look.state === "failed") return SHEET_LOOK_FAILURES[look.failure ?? "FAILED"].replace(/\.$/, end);
  return `${look.named ? "Fiche prête" : "Rien de sûr à proposer"}${end}${
    held > 1 ? ` ${penTypes(held)} semblent existants ou d’un autre lot : ils restent en question.` : held ? ` ${penTypes(held)} semble existant ou d’un autre lot : il reste en question.` : ""}`;
}

/** What the price adds, on one line: the row keeps room for no more. `beside`: the amount is beside the button, which asks for this sheet alone. */
function priceText(price: Price, look: SheetLookView | undefined, isAsked: boolean, beside: boolean) {
  if (price.status !== "ready") return SHEET_LOOK_REFUSALS[`TAKEOFF_LOOKS_${price.status.toUpperCase() as Uppercase<SheetCardHold>}`];
  return [price.hasCard && look?.state !== "done" && "Cette feuille a déjà sa fiche.", !beside && `Environ ${euros(price.estimateEuroCents)}, ${euros(price.ceilingEuroCents)} au plus.`,
    isAsked && price.leftOut > 0 && `${penTypes(price.pens)} sur ${price.pens + price.leftOut}, les plus présents.`].filter(Boolean).join(" ");
}

/** The sheets of a press whose card was never asked. */
const unaskedText = (sheets: ReadonlyArray<{ name: string }>) => sheets.length > 0 && `${sheets.map(({ name }) => name).join(", ")} : ${sheets.length > 1 ? "fiches pas encore demandées" : "fiche pas encore demandée"}.`;

/** « Mon profil » leads there, in the sentence that sends to it. */
function Said({ text }: { text: string }) {
  const [before, after] = text.split("Mon profil");
  // The hit area grows on touch, the line does not.
  return after === undefined ? text : <>{before}<Link href={PROFILE} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline underline-offset-2 pointer-coarse:py-2">
    Mon profil<span className="sr-only"> (nouvel onglet)</span></Link>{after}</>;
}

/**
 * Whether the amount was on screen long enough to be read when the button was pressed, `at`. Pressed too soon, it counts from
 * there at the latest, whatever the observer said: a member who insists is served as soon as one who waited. Read once, it stays read.
 */
function useAmountRead(amount: string | null, place: RefObject<HTMLElement | null>) {
  /** Since when it is on screen: Infinity while it is not, -Infinity once read. */
  const since = useRef(Infinity);
  const isRead = useCallback((shown: boolean, at = Infinity) => {
    // A press handled late, the page being busy, is no older for it.
    const now = performance.now(), read = Math.min(at, now) - since.current >= READ_MS;
    since.current = read ? -Infinity : shown ? Math.min(since.current, now) : Infinity;
    return read;
  }, []);
  useEffect(() => {
    since.current = Infinity;
    if (!amount || !place.current) return;
    // Behind the bar along the bottom edge, it is not on screen.
    const bar = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0;
    // Three quarters of its line hold all its text.
    const observer = new IntersectionObserver((entries) => isRead(entries.at(-1)!.intersectionRatio >= 0.75), { threshold: 0.75, rootMargin: `0px 0px -${bar}px` });
    observer.observe(place.current);
    return () => observer.disconnect();
  }, [amount, place, isRead]);
  return isRead;
}

/**
 * « Fiche de l’IA »: a look of Claude at whole sheets before the launch, asked and paid by the member. One closed line, drawn
 * only where the company has it; nothing here holds the launch.
 */
export function SheetCardOffer({ projectId, preparation, sources, takeoffRunning }: {
  projectId: string; preparation: TakeoffPreparation;
  /** As the launch reads them. */
  sources: readonly TakeoffPreparationSource[];
  /** A card asked now is for the next one. */
  takeoffRunning: boolean;
}) {
  const id = useId();
  const { data, error: unread, mutate } = useSWR<SheetLookView[], unknown>(["sheet-looks", projectId], () => fetchSheetLooks(projectId), {
    refreshInterval: (latest) => (latest?.some(isRunning) ? FOLLOW_MS : 0), shouldRetryOnError: (error) => !isClosed(error),
  });
  const [open, setOpen] = useState(false);
  /** With the card each sheet had when it was ticked: another one since, asked here or not, ends the tick, as it ends a price. */
  const [picked, setPicked] = useState<ReadonlyMap<string, string | undefined> | null>(null);
  const [prices, setPrices] = useState<ReadonlyMap<string, Price>>(new Map());
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"price" | "launch" | null>(null);
  /** The sheets whose price was asked lead the list from the press on: none changes place when the price comes. */
  const [first, setFirst] = useState<readonly string[]>([]);
  /** Of a price, or of a request: then `key` is its sheet, `seen` its card then, and `rest` the sheets of the same press, never asked. */
  const [refusal, setRefusal] = useState<{ text: string; key?: string; seen?: string; rest?: readonly string[] } | null>(null);
  /** By sheet, ceiling and card shown, until it is answered, be it by a refusal: sent again after a lost answer, a request is the same card. */
  const intents = useRef(new Map<string, string>());
  /** Whether this line is still there: a takeoff launched while the requests leave takes the whole panel away. */
  const isThere = useRef(true), toast = useToast();
  useEffect(() => {
    isThere.current = true;
    return () => { isThere.current = false; };
  }, []);
  const section = useRef<HTMLElement>(null), list = useRef<HTMLUListElement>(null), answer = useRef<HTMLParagraphElement>(null), notice = useRef<HTMLParagraphElement>(null);

  const looks = new Map(data?.map((look) => [sheetKey(look), look]));
  // A long list scrolls: the sheets with something to say come first. Another card since, asked here or not, ends a price.
  const rank = ({ key, look }: { key: string; look?: SheetLookView }) => (first.includes(key) ? 0 : look ? 1 : 2);
  const sheets = sheetsToRead(preparation, sources).map((sheet) => {
    const look = looks.get(sheet.key), price = prices.get(sheet.key);
    return { ...sheet, look, price: price?.seen === look?.id ? price : undefined };
  }).sort((a, b) => rank(a) - rank(b));
  // The only sheet is the one asked for, unless it already has its card.
  const asked = sheets.filter(({ key, look, price }) => (picked ? picked.has(key) && picked.get(key) === look?.id : data && sheets.length === 1 && !look) && (!price || price.status === "ready"));
  const ticked = asked.map(({ key }) => key), pick = (keys: readonly string[]) => setPicked(new Map(keys.map((key) => [key, looks.get(key)?.id])));
  const offered = asked.flatMap(({ key, name, price }) => (price?.status === "ready" ? [{ ...price, key, name }] : [])), total = (key: "estimateEuroCents" | "ceilingEuroCents") => euros(offered.reduce((sum, price) => sum + price[key], 0));
  const known = asked.length > 0 && offered.length === asked.length, payer = known && !isClosed(unread) ? connectionId : null;
  const amount = payer && `${offered.length > 1 ? "En tout, environ" : "Environ"} ${total("estimateEuroCents")}, ${total("ceilingEuroCents")} au plus.`;
  const isAmountRead = useAmountRead(amount, answer);
  // Closed since the page was opened: as if it had never been there.
  if (!sheets.length || isClosed(unread)) return null;

  const running = sheets.filter(({ look }) => isRunning(look)).length, ready = sheets.filter(({ look }) => look?.state === "done" && look.named).length;
  const has = (state: SheetLookView["state"]) => sheets.some(({ look }) => look?.state === state);
  // A refusal goes once its sheet has another card, one of a price once there is a price. The sheets it left unasked stay said.
  const said = [refusal && (refusal.key ? looks.get(refusal.key)?.id === refusal.seen : !payer) && refusal.text,
    unaskedText(asked.filter(({ key }) => refusal?.rest?.includes(key)))].filter(Boolean).join(" ");

  /** Moves the keyboard to what was waited for, never the page, unless the person went on, to the launch for one. */
  const read = (place: RefObject<HTMLElement | null>) => {
    if (document.activeElement === document.body || section.current?.contains(document.activeElement)) place.current?.focus({ preventScroll: true });
  };

  async function price() {
    setBusy("price");
    setRefusal(null);
    setFirst([...first, ...ticked]);
    if (list.current) list.current.scrollTop = 0;
    try {
      const priced = await previewSheetCards(projectId, asked.map(({ planFileId, page }) => ({ planFileId, page })));
      // Of the whole affaire: no sheet of it has a price.
      if (priced.sheets.some(({ status }) => status === "masked")) return setRefusal({ text: SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_MASKED });
      flushSync(() => {
        setConnectionId(priced.connectionId);
        setPrices(new Map([...prices, ...priced.sheets.map((sheet) => [sheetKey(sheet), { ...sheet, seen: looks.get(sheetKey(sheet))?.id }] as const)]));
        // A sheet without a price is not asked for, nor again, without a word, one whose card this screen did not show.
        pick(priced.sheets.filter((sheet) => sheet.status === "ready" && (!sheet.hasCard || looks.get(sheetKey(sheet))?.state === "done")).map(sheetKey));
      });
      read(answer);
    } catch (error) {
      setRefusal({ text: sentence(error) });
      if (isRefused(error)) setPrices(new Map());
      // The company may have been closed since: read again, the cards say so and the line goes.
      if (isClosed(error)) await mutate();
    } finally {
      setBusy(null);
    }
  }

  async function launch(expectedConnectionId: string, pressedAt: number) {
    // Too soon, the press shows the amount and pays nothing.
    if (!isAmountRead(true, pressedAt)) {
      read(answer);
      answer.current?.scrollIntoView({ block: "nearest" });
      return;
    }
    setBusy("launch");
    setRefusal(null);
    for (const [index, { key, name, planFileId, page, ceilingEuroCents, hasCard, seen }] of offered.entries()) {
      const intent = `${key}:${ceilingEuroCents}:${seen ?? ""}`, intentKey = intents.current.get(intent) ?? crypto.randomUUID();
      intents.current.set(intent, intentKey);
      try {
        const look = await launchSheetCard(projectId, { planFileId, page, intentKey, expectedConnectionId, ceilingEuroCents, hasCard });
        await mutate((now = []) => [look, ...now.filter((other) => sheetKey(other) !== key)], { revalidate: false });
      } catch (error) {
        // Its answer may be all that was lost, or a colleague asked first: a card that came since is what was wanted.
        // The cards are read again through this line, or without it once it is gone.
        const now = await (isThere.current ? mutate() : fetchSheetLooks(projectId).catch(() => undefined)), came = now?.find((look) => sheetKey(look) === key);
        if (!came || !(isRunning(came) || (data && came.id !== seen))) {
          const text = `${offered.length > 1 ? `${name} : ` : ""}${sentence(error)}`, rest = offered.slice(index + 1);
          // Nobody would read it on a line that is gone.
          if (!isThere.current) toast.error({ title: "Fiche de l’IA : demande arrêtée", description: [text, unaskedText(rest)].filter(Boolean).join(" "), durationMs: GONE_MS });
          setRefusal({ text, key, seen: came?.id, rest: rest.map((other) => other.key) });
          if (isRefused(error)) {
            setPrices(new Map());
            intents.current.delete(intent);
          }
          setBusy(null);
          return;
        }
      }
      // Answered: asked once more, it is another card.
      intents.current.delete(intent);
    }
    flushSync(() => setBusy(null));
    read(notice);
  }

  const summary = [running > 0 && "en cours", ready > 0 ? (ready > 1 ? `${ready} prêtes` : "prête") : has("done") && "rien de sûr", has("failed") && "sans résultat",
    busy === "price" ? "calcul du prix" : known && !busy && "prix prêt"].filter(Boolean).join(", ");
  const isPriceRefused = said !== "" && !refusal?.key && running < sheets.length;
  const waiting = running > 0 || busy === "launch", isNextLaunch = !asked.length && !waiting && ready > 0 && !takeoffRunning, next = "La fiche servira au prochain métré : celui en cours a pu partir sans elle.";
  return (
    <section ref={section} aria-label="Fiche de l’IA" className="takeoff-sheet-card">
      <Disclosure open={open} onOpenChange={setOpen} count={open ? null : summary || null} label={<span className="flex items-center gap-4 font-medium text-primary">
        <ScanSearch className="size-4" aria-hidden="true" />Fiche de l’IA (facultatif)
      </span>} contentClassName="grid gap-4 border-t-0 pt-0 pb-4 text-sm">
        <p>Claude regarde la feuille entière et propose un réseau pour les traits que la lecture laisse en question. La fiche est payée avec votre clé Claude.{sheets.length > MAX_SHEETS && ` ${MAX_SHEETS}\u00a0feuilles au plus à la fois.`}</p>
        <ul ref={list} aria-label="Feuilles" className="takeoff-prep-choices max-h-72 overflow-y-auto">
          {sheets.map(({ key, name, look, price }) => {
            const isAsked = ticked.includes(key), became = look && lookText(look), cost = price && priceText(price, look, isAsked, payer !== null && offered.length === 1 && isAsked);
            return <li key={key}><label className="takeoff-prep-choice">
              {isRunning(look) ? <Spinner aria-hidden="true" className="shrink-0 text-muted-foreground" />
                : <input type="checkbox" className="size-4 shrink-0" aria-label={name} aria-describedby={became || cost ? `${id}-${key}` : undefined} checked={isAsked}
                  disabled={busy !== null || (ticked.length >= MAX_SHEETS && !isAsked)}
                  onChange={(event) => {
                    pick(event.target.checked ? [...ticked, key] : ticked.filter((other) => other !== key));
                    // What refused a sheet may be gone, saved since for one: ticked again, its price is asked again.
                    if (price && price.status !== "ready") setPrices(new Map([...prices].filter(([other]) => other !== key)));
                  }} />}
              <span className={cn("takeoff-prep-choice-text", isAsked && !cost && "takeoff-sheet-card-room")}><span className="wrap-anywhere">{name}</span>
                {(became || cost) && <span id={`${id}-${key}`} className="takeoff-prep-choice-help">
                  {became && <span className={cn("block", look.state === "failed" && "text-warning")}><Said text={became} /></span>}{became && cost && " "}{cost && <span className="block">{cost}</span>}</span>}</span>
            </label></li>;
          })}
        </ul>
        {running < sheets.length && <>
          {/* Said from the first tick on, and one in the room of the other: a price that unticks every sheet moves nothing below. */}
          <div className="grid empty:hidden *:[grid-area:1/1]">
            {(picked || asked.length > 0) && <div className={cn("grid gap-4", isNextLaunch && "invisible")}>
              {takeoffRunning && !waiting && <p className={cn(!asked.length && "invisible")}>{next}</p>}
              <p className="takeoff-prep-note">La demande envoie à Anthropic, qui édite Claude, l’image de la feuille entière, cartouche compris, et tous ses textes, même recouverts ou invisibles. Anthropic les conserve 30 jours aux États-Unis, plus longtemps en cas de signalement.</p>
            </div>}
            {isNextLaunch && <p>Lancez le métré : ce que la fiche propose y sera à part, à vérifier.</p>}
          </div>
          {/* One line from the start, two where the amount and the button do not fit in one. The amount takes the place of « Voir le prix » and the
              keyboard; what pays comes beside it, where there was nothing to press. */}
          <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-2 @max-md:min-h-24 @max-md:content-start">
            {payer && <p ref={answer} tabIndex={-1} className="flex min-h-11 scroll-m-0! items-center font-medium outline-none">{amount}</p>}
            <Button type="button" variant="outline" disabled={busy !== null || !asked.length} focusableWhenDisabled leftIcon={busy && <Spinner aria-hidden="true" />}
              onClick={(event) => void (payer ? launch(payer, event.timeStamp) : price())}>
              {busy === "price" ? "Calcul du prix…" : busy ? "Demande en cours…" : !known ? "Voir le prix" : !payer ? "Actualiser" : offered.length > 1 ? `Demander les ${offered.length} fiches` : "Demander la fiche"}</Button>
            {busy === "price" && <p className="text-muted-foreground">Parfois quelques minutes.</p>}
            {isPriceRefused && open && <p role="alert" className="grow basis-60 text-danger"><Said text={said} /></p>}
            {known && !payer && <><p ref={answer} tabIndex={-1} className="outline-none">Pour demander la fiche, ajoutez ou vérifiez votre clé Claude.</p>
              <Link href={PROFILE} target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center font-medium text-primary underline-offset-2 hover:underline pointer-coarse:min-h-11">Ouvrir Mon profil<span className="sr-only"> (nouvel onglet)</span></Link></>}
          </div>
        </>}
      </Disclosure>
      {/* On the closed line too. Opened, what refused a price is said beside its button. */}
      {said && !(isPriceRefused && open) && <p role="alert" className="pb-4 text-sm text-danger"><Said text={said} /></p>}
      <p ref={notice} role="status" tabIndex={-1} className="pb-4 text-sm text-muted-foreground outline-none empty:hidden">
        {/* A request that stopped on its way asks for one more gesture: the page is not one to leave. */}
        {waiting && `${busy === "launch" ? "Gardez cette page ouverte : la demande n’est pas finie. " : said && refusal?.key ? "" : "Comptez quelques minutes : vous pouvez quitter cette page, mais laissez MergeOne ouvert. "}${takeoffRunning ? next : "Un métré lancé avant la fin peut partir sans la fiche."}`}</p>
    </section>
  );
}
