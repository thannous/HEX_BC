"use client";

import { useContext, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { readEstimateSendBlockersFromPage, readSelectedEstimateLineFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import { assistantActionChips, type AssistantActionChip } from "@/lib/assistant/dock-presentation";
import type { EstimateLineDetail } from "@/lib/assistant/line-card";
import type { SendBlockersReading } from "@/lib/estimates/send-blockers";

import { ReadingLine, USER_BUBBLE } from "./AssistantAnswer";
import { AssistantCctpCard } from "./AssistantCctpCard";
import { AssistantLineCard } from "./AssistantLineCard";
import { AssistantPricingRoundCard } from "./AssistantPricingRoundCard";
import { AssistantSendBlockersCard } from "./AssistantSendBlockersCard";
import { AssistantTakeoffReviewCard } from "./AssistantTakeoffReviewCard";
import { cctpCardMemoryKey, createCctpCardMemories, createCctpCardMemory } from "./cctp-card-memory";
import { AssistantInteractionContext } from "./interaction-context";
import { usePricingRoundView } from "./pricing-round-state";
import { useTakeoffReviewState } from "./takeoff-review-state";

const EXPLAIN_QUESTION = "Explique le calcul de cette ligne";
const READ_FAILED = "Le calcul de cette ligne n’a pas pu être lu.";
const SEND_QUESTION = "Qu’est-ce qui bloque l’envoi ?";
const SEND_READ_FAILED = "Le contrôle d’envoi n’a pas pu être lu.";

/**
 * A card asked from the page's action (a line calculation, what blocks the send): the question bubble and its card.
 * It lives in memory for its page only, after the message it followed, in the conversation it was asked in; it is
 * neither saved nor sent to the model, so an amount or a blocker is never read back stale.
 */
type CardEntry = {
  id: string; pathname: string; conversation: string; after: string | null; versionId: string;
} & (
  | { kind: "line"; lineId: string; result: null | { ok: true; detail: EstimateLineDetail } | { ok: false; message: string } }
  | { kind: "send"; result: null | { ok: true; reading: SendBlockersReading } | { ok: false; message: string } }
);
/**
 * The CCTP requirements to arbitrate, asked from the page's action: one card per page and conversation, in memory
 * only, after the message it followed. Asking again replaces it instead of stacking a second one; its place and its
 * suggestions stay in the CCTP memory.
 */
type CctpEntry = { id: string; pathname: string; conversation: string; after: string | null; versionId: string; memoryKey: string };
/** The takeoff page's guided review or the editor's pricing round: one card per page, after the message it followed. */
type FollowedEntry = { id: string; pathname: string; conversation: string; after: string | null };

/** A card of the conversation, placed after the message it followed (`null`: before any message). */
export type ConversationCardItem = {
  key: string; assistant: boolean; after: string | null; node: ReactNode;
  /** A card of the page's running workflow shown in another conversation than its own: after its last message. */
  trailing?: true;
};

/**
 * The cards the page's actions draw in the conversation, without the model: a line's saved calculation, what blocks
 * the send, the CCTP requirements to arbitrate, the takeoff page's guided review and the editor's pricing round. Each
 * belongs to its page and to the conversation it was asked in, for this member and company.
 */
export function useConversationCards({ userId, tenantId, pathname, conversation, contextVersion, lastMessageId }: {
  userId: string; tenantId: string; pathname: string;
  /** The conversation shown: its key. */
  conversation: string;
  /** The page's open estimate, by the server's own rule. */
  contextVersion: string | undefined;
  lastMessageId: string | null;
}) {
  const interaction = useContext(AssistantInteractionContext);
  const [entries, setEntries] = useState<CardEntry[]>([]);
  const [cctpCard, setCctpCard] = useState<CctpEntry | null>(null);
  const [takeoffCard, setTakeoffCard] = useState<FollowedEntry | null>(null);
  const [roundCard, setRoundCard] = useState<FollowedEntry | null>(null);
  /** What the CCTP card of each estimate page showed: kept across its redraws, never stored in the tab. */
  const [cctpMemories] = useState(createCctpCardMemories);
  /** The card being read, with the page and conversation it was asked in: one reading at a time there. */
  const explaining = useRef<{ id: string; pathname: string; conversation: string } | null>(null);

  // A card belongs to its member and company: another account starts without them.
  useEffect(() => {
    setEntries([]);
    setCctpCard(null);
    setTakeoffCard(null);
    setRoundCard(null);
    cctpMemories.clear();
    explaining.current = null;
  }, [userId, tenantId, cctpMemories]);
  // A card belongs to its page: leaving the page drops it, and a reading whose card is gone no longer holds the chip.
  useEffect(() => {
    setEntries((current) => current.filter((entry) => entry.pathname === pathname));
    setCctpCard((current) => current?.pathname === pathname ? current : null);
    setTakeoffCard((current) => current?.pathname === pathname ? current : null);
    setRoundCard((current) => current?.pathname === pathname ? current : null);
    if (explaining.current && explaining.current.pathname !== pathname) explaining.current = null;
  }, [pathname]);

  /** The engine reading of the selected line, drawn as a card: no model call. */
  async function explainSelectedLine() {
    const line = interaction?.selection;
    // One reading at a time per page and conversation: each one reads the whole draft through the engine.
    const running = explaining.current;
    if (!line?.lineId || (running && running.pathname === pathname && running.conversation === conversation)) return;
    const entry: CardEntry & { kind: "line" } = {
      kind: "line", id: crypto.randomUUID(), pathname, conversation, after: lastMessageId, versionId: line.versionId,
      lineId: line.lineId, result: null,
    };
    explaining.current = { id: entry.id, pathname, conversation };
    setEntries((current) => [...current.filter((item) => item.pathname === pathname), entry]);
    const read = await readSelectedEstimateLineFromPage({ userId, tenantId }, line.versionId, line.lineId)
      .catch(() => ({ ok: false as const, message: READ_FAILED }));
    const result: typeof entry.result = read.ok ? { ok: true, detail: read.data } : { ok: false, message: read.message || READ_FAILED };
    if (explaining.current?.id === entry.id) explaining.current = null;
    setEntries((current) => current.map((item) => item.id === entry.id ? { ...entry, result } : item));
  }

  /** What blocks the send of the open draft, read at the click (a preloaded check may be stale), drawn as a card: no model call. */
  async function readSendBlockers() {
    const versionId = interaction?.estimateTools?.versionId;
    const running = explaining.current;
    if (!versionId || (running && running.pathname === pathname && running.conversation === conversation)) return;
    const entry: CardEntry & { kind: "send" } = {
      kind: "send", id: crypto.randomUUID(), pathname, conversation, after: lastMessageId, versionId, result: null,
    };
    explaining.current = { id: entry.id, pathname, conversation };
    setEntries((current) => [...current.filter((item) => item.pathname === pathname), entry]);
    const read = await readEstimateSendBlockersFromPage({ userId, tenantId }, versionId)
      .catch(() => ({ ok: false as const, message: SEND_READ_FAILED }));
    const result: typeof entry.result = read.ok ? { ok: true, reading: read.data } : { ok: false, message: read.message || SEND_READ_FAILED };
    if (explaining.current?.id === entry.id) explaining.current = null;
    setEntries((current) => current.map((item) => item.id === entry.id ? { ...entry, result } : item));
  }

  // The page reads the list again (coming back, after an arbitrage): the card's memory follows it.
  const cctpRead = interaction?.cctp;
  useEffect(() => {
    if (cctpRead) cctpMemories.get(cctpCardMemoryKey({ userId, tenantId }, pathname, cctpRead.versionId))?.refresh(cctpRead.report);
  }, [cctpRead, cctpMemories, userId, tenantId, pathname]);

  /** The requirements the page already read, drawn as a card: no model call. */
  function showCctpCard() {
    if (!cctpRead?.report.items.length) return;
    const memoryKey = cctpCardMemoryKey({ userId, tenantId }, pathname, cctpRead.versionId);
    const memory = cctpMemories.take(memoryKey, () => createCctpCardMemory(memoryKey, { userId, tenantId }, cctpRead.versionId, cctpRead.report));
    memory.refresh(cctpRead.report);
    setCctpCard({ id: crypto.randomUUID(), pathname, conversation, after: lastMessageId, versionId: cctpRead.versionId, memoryKey });
  }

  // A review started on the takeoff page (its chip, a written or spoken request) draws its card after the last message.
  const takeoff = interaction?.takeoffReview ?? null;
  const takeoffState = useTakeoffReviewState(takeoff);
  const seenReview = useRef(takeoffState.reviewId);
  const showTakeoffCard = useEffectEvent(() => {
    setTakeoffCard({ id: crypto.randomUUID(), pathname, conversation, after: lastMessageId });
  });
  useEffect(() => {
    if (!takeoffState.reviewId || takeoffState.reviewId === seenReview.current) return;
    seenReview.current = takeoffState.reviewId;
    showTakeoffCard();
  }, [takeoffState.reviewId]);

  // The estimate editor's pricing round (TI-746): its card follows the last message each time the round moves to a line
  // or shows a proposal, so the member reads it where the conversation is.
  const round = interaction?.pricingRound ?? null;
  const roundView = usePricingRoundView(round);
  const roundAnchor = roundView ? [roundView.runId, roundView.step, roundView.lineId, roundView.proposal?.id].join("|") : null;
  // A round already waiting when the conversation first mounts (a proposal the browser's agent prepared) shows its card too.
  const seenRound = useRef<string | null>(null);
  const showRoundCard = useEffectEvent(() => {
    setRoundCard({ id: crypto.randomUUID(), pathname, conversation, after: lastMessageId });
  });
  useEffect(() => {
    if (!roundAnchor || roundAnchor === seenRound.current) return;
    seenRound.current = roundAnchor;
    showRoundCard();
  }, [roundAnchor]);

  function run(kind: AssistantActionChip["kind"]) {
    if (kind === "explain") void explainSelectedLine();
    else if (kind === "takeoff_review") void takeoff?.start();
    // TI-746, decision 1: where the page has a pricing round, the chip starts it (its card, the preselection first, the
    // grid filtered on « Lignes à chiffrer »); otherwise it filters the grid.
    else if (kind === "missing_prices") {
      if (round) round.start();
      else interaction?.estimateTools?.showMissingPrices();
    }
    else if (kind === "send_blockers") void readSendBlockers();
    else showCctpCard();
  }

  const selected = interaction?.selection?.lineId ? interaction.selection : null;
  const tools = interaction?.estimateTools ?? null;
  const chips = assistantActionChips({
    explainable: Boolean(selected),
    missingPrices: tools?.missingPrices ?? null,
    cctp: interaction?.cctp ? { count: interaction.cctp.report.items.length, more: interaction.cctp.report.nextAfterId !== null } : null,
    sendBlockers: tools?.sendBlockers ?? null,
    takeoffGaps: takeoff ? { count: takeoffState.gaps } : null,
  });

  const shownEntries = entries.filter((entry) => entry.pathname === pathname && entry.conversation === conversation);
  const reading = shownEntries.find((entry) => entry.result === null);
  const cctpMemory = cctpCard ? cctpMemories.get(cctpCard.memoryKey) : undefined;
  const shownCctp = cctpCard?.pathname === pathname && cctpCard.conversation === conversation && cctpCard.versionId === contextVersion
    && cctpMemory ? cctpCard : null;
  // The take-off review and the pricing round are the page's workflows: their card shows in whichever conversation is on
  // screen while they run, in its place in its own conversation, after the last message in another.
  const shownTakeoff = takeoff && takeoffCard?.pathname === pathname ? takeoffCard : null;
  const shownRound = round && roundCard?.pathname === pathname ? roundCard : null;
  const placed = (card: FollowedEntry) => card.conversation === conversation ? { after: card.after } : { after: null, trailing: true as const };

  /** The cards to draw, each after the message it followed; `askAside` writes a card's question without the draft. */
  function items({ canAsk, askAside }: { canAsk: boolean; askAside(question: string): void }): ConversationCardItem[] {
    const entryItems = (entry: CardEntry): ConversationCardItem[] => {
      const question: ConversationCardItem = { key: entry.id + ":question", assistant: false, after: entry.after,
        node: <div className={USER_BUBBLE}><p className="m-0 whitespace-pre-wrap break-words">{entry.kind === "line" ? EXPLAIN_QUESTION : SEND_QUESTION}</p></div> };
      if (!entry.result) return [question, { key: entry.id, assistant: false, after: entry.after,
        node: <div className="px-2"><ReadingLine text={entry.kind === "line" ? "Lecture du calcul enregistré…" : "Lecture du contrôle d’envoi…"} /></div> }];
      if (!entry.result.ok) return [question, { key: entry.id, assistant: true, after: entry.after,
        node: <p role="alert" className="text-sm leading-reading">{entry.result.message}</p> }];
      if (entry.kind === "send") return [question, { key: entry.id, assistant: true, after: entry.after, node: (
        <AssistantSendBlockersCard reading={entry.result.reading}
          showLine={tools?.versionId === entry.versionId ? tools.showLine : undefined} />
      ) }];
      const { detail } = entry.result;
      const compare = tools && tools.versionId === entry.versionId && tools.canCompareSuppliers(entry.lineId)
        ? () => tools.compareSuppliers(entry.lineId) : undefined;
      return [question, { key: entry.id, assistant: true, after: entry.after, node: (
        <AssistantLineCard detail={detail} versionId={entry.versionId} compareSuppliers={compare}
          askCctp={canAsk ? () => askAside(`Que dit le CCTP sur « ${detail.designation} » ?`) : null} />
      ) }];
    };
    return [
      ...shownEntries.flatMap(entryItems),
      ...(shownCctp && cctpMemory ? [{ key: shownCctp.id, assistant: true, after: shownCctp.after, node: (
        <AssistantCctpCard key={shownCctp.id} owner={{ userId, tenantId }} versionId={shownCctp.versionId} memory={cctpMemory}
          openReview={(report, focus) => interaction?.showWorkflow({ kind: "cctp", versionId: shownCctp.versionId, report, openFirst: false, focus })} />
      ) }] : []),
      ...(shownTakeoff && takeoff ? [{ key: shownTakeoff.id, assistant: true, ...placed(shownTakeoff),
        node: <AssistantTakeoffReviewCard controller={takeoff} /> }] : []),
      ...(shownRound && round ? [{ key: shownRound.id, assistant: true, ...placed(shownRound),
        node: <AssistantPricingRoundCard controller={round} /> }] : []),
    ];
  }

  /** A question's local id became its saved one: the cards drawn after it keep their place. */
  function rename(from: string, to: string) {
    const moved = <Card extends { after: string | null }>(card: Card): Card => card.after === from ? { ...card, after: to } : card;
    setEntries((current) => current.map(moved));
    setCctpCard((current) => current && moved(current));
    setTakeoffCard((current) => current && moved(current));
    setRoundCard((current) => current && moved(current));
  }

  return {
    chips, run, items, rename, round, takeoff, takeoffItemId: takeoffState.itemId, takeoffPlanRef: takeoffState.planRef,
    busy: reading ? (reading.kind === "line" ? "explain" as const : "send_blockers" as const) : null,
    /** Changes whenever a card is drawn, moved or read: the conversation scrolls to it. */
    anchor: [shownEntries.map(({ id, result }) => id + (result ? "+" : "")).join(","), shownCctp?.id, shownTakeoff?.id, shownRound?.id].join("|"),
  };
}
