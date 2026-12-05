"use client";

import Link from "next/link";
import { ArrowUp, Paperclip, Square, X } from "lucide-react";
import { useCallback, useContext, useEffect, useEffectEvent, useRef, useState, type FormEvent, type ReactNode } from "react";
import { z } from "zod";

import { readEstimateSendBlockersFromPage, readSelectedEstimateLineFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import { AssistantAiSettingsMenu, assistantTurnSettings, useAssistantAiSettings } from "@/components/ai/AssistantAiSettings";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Textarea } from "@/components/ui/textarea";
import { defaultAiRequestSettings, AI_REQUEST_SOURCE_LABELS } from "@/lib/ai/request-settings";
import { readAssistantStream } from "@/lib/assistant/client-stream";
import { assistantActionChips, assistantContextChip, type AssistantActionChip } from "@/lib/assistant/dock-presentation";
import type { EstimateLineDetail } from "@/lib/assistant/line-card";
import { ASSISTANT_TAKEOFF_DECISION_TOOL } from "@/lib/assistant/takeoff-decision-contract";
import { assistantPageForPath, assistantPageTool } from "@/lib/assistant/page-context";
import { ASSISTANT_CEILING_MESSAGE, ASSISTANT_KEY_CEILING } from "@/lib/assistant/request-settings";
import { formatUsdCeiling } from "@/lib/ai/access/openai-pricing";
import type { SendBlockersReading } from "@/lib/estimates/send-blockers";
import { ASSISTANT_HISTORY_LIMIT, ASSISTANT_HISTORY_MESSAGE_LIMIT, type AssistantSessionContext, type AssistantSourceLink, type WorkbookSnapshot } from "@/lib/assistant/session-context";
import { voiceWorkflowEventSchema, type VoiceStart } from "@/lib/assistant/voice-contract";
import { assistantWorkflowScope } from "@/lib/assistant/workflow-contract";
import { isZeroReliabilityCriterion } from "@/lib/catalogue/workbook-reliability-filter";
import {
  ASSISTANT_FILE_ACCEPT, ASSISTANT_FILE_FORMAT_MESSAGE, ASSISTANT_FILE_LIMIT_MESSAGE, ASSISTANT_MAX_FILE_BYTES, ASSISTANT_MAX_FILES,
  assistantFileName, assistantFileType,
} from "@/lib/assistant/session-files";
import { cn } from "@/lib/utils";
import { AssistantCctpCard } from "./AssistantCctpCard";
import { cctpCardMemoryKey, createCctpCardMemories, createCctpCardMemory } from "./cctp-card-memory";
import { AssistantActionChips, AssistantContextChip } from "./AssistantChips";
import { AssistantLineCard } from "./AssistantLineCard";
import { AssistantSendBlockersCard } from "./AssistantSendBlockersCard";
import { AssistantTakeoffReviewCard } from "./AssistantTakeoffReviewCard";
import { useTakeoffReviewState } from "./takeoff-review-state";
import { AssistantPricingRoundCard } from "./AssistantPricingRoundCard";
import { usePricingRoundView } from "./pricing-round-state";
import { AnswerText } from "./AssistantPanel";
import { ROUND_CONTROL, useAssistantVoice, type VoiceAnswer, type VoiceControls } from "./AssistantVoice";
import { AssistantInteractionContext } from "./interaction-context";
import { type HomeAssistantAnswer, useHomeAssistantTool } from "./use-home-assistant-tool";

const storedMessage = z.object({
  id: z.string(), role: z.enum(["user", "assistant"]), text: z.string().max(60_000), contextKey: z.string().max(500),
  sources: z.array(z.object({ label: z.string(), href: z.string().regex(/^\/dashboard(?:\/|$)/) })).max(8).optional(),
  projectId: z.uuid().optional(), interrupted: z.boolean().optional(), planProof: z.literal(true).optional(), pageGuide: z.literal(true).optional(),
  fileNames: z.array(z.string().max(180)).max(ASSISTANT_MAX_FILES).optional(),
  /** A written answer of the voice: shown in the conversation, never sent back to the model as history. */
  voice: z.boolean().optional(),
  /** The readings the voice made for that answer. */
  activities: z.array(z.string().max(200)).max(24).optional(),
});
type Message = z.infer<typeof storedMessage>;
const MAX_SAVED_MESSAGES = 24;
const EXPLAIN_QUESTION = "Explique le calcul de cette ligne";
const READ_FAILED = "Le calcul de cette ligne n’a pas pu être lu.";
const SEND_QUESTION = "Qu’est-ce qui bloque l’envoi ?";
const SEND_READ_FAILED = "Le contrôle d’envoi n’a pas pu être lu.";

/**
 * A card asked from the page's action (a line calculation, what blocks the send):
 * the question bubble and its card. It lives in memory for its page only, after
 * the message it followed; it is neither saved in the tab's memory nor sent to
 * the model, so an amount or a blocker is never read back stale.
 */
type CardEntry = {
  /** The conversation it was asked in: the card and its question stay there. */
  id: string; pathname: string; conversation: CardConversation; after: string | null; versionId: string;
} & (
  | { kind: "line"; lineId: string; result: null | { ok: true; detail: EstimateLineDetail } | { ok: false; message: string } }
  | { kind: "send"; result: null | { ok: true; reading: SendBlockersReading } | { ok: false; message: string } }
);
/**
 * The CCTP requirements to arbitrate, asked from the page's action: one card per page and conversation, in memory
 * only, after the message it followed. Asking again replaces it instead of stacking a second one; its place and its
 * suggestions stay in the panel's CCTP memory.
 */
type CctpEntry = { id: string; pathname: string; conversation: CardConversation; after: string | null; versionId: string; memoryKey: string };

/**
 * The conversation a card is drawn in: the page's or general help's. On the estimate editor the page's conversation
 * is named first by the route's estimate, then by the affaire the editor registers once it has read the estimate; a
 * card asked in between stays in it instead of vanishing when the editor registers.
 */
type CardConversation = "page" | "help";
const cardConversation = (context: AssistantSessionContext): CardConversation => context.kind === "help" ? "help" : "page";
/** The takeoff page's guided review of the gaps: one card per page, after the message it followed; the page's views fill it. */
type TakeoffEntry = { id: string; pathname: string; conversation: CardConversation; after: string | null };

function encodeFile(file: File): Promise<{ name: string; base64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      if (comma === -1) reject(new Error("Le fichier n’a pas pu être lu."));
      else resolve({ name: assistantFileName(file.name), base64: result.slice(comma + 1) });
    };
    reader.onerror = () => reject(new Error("Le fichier n’a pas pu être lu."));
    reader.readAsDataURL(file);
  });
}

function readMessages(key: string): Message[] {
  try {
    const parsed = z.array(storedMessage).max(MAX_SAVED_MESSAGES).safeParse(JSON.parse(sessionStorage.getItem(key) ?? "[]"));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

const userBubble = "w-fit max-w-[85%] space-y-1 self-end rounded-control bg-(--workbook-composer-control) px-2 py-2 text-sm leading-reading";

export default function AssistantSessionPanel({ context, userId, tenantId, visible, pathname, onHome, openHome, workbookSnapshot, onWorkbookExclusion, onWorkbookReliabilityZero, onVoiceActiveChange }: {
  context: AssistantSessionContext; userId: string; tenantId: string; visible: boolean; pathname: string;
  onHome: boolean; openHome(): void;
  workbookSnapshot?: WorkbookSnapshot;
  onWorkbookExclusion(snapshot: WorkbookSnapshot, criterion: string): void;
  onWorkbookReliabilityZero(snapshot: WorkbookSnapshot): boolean;
  /** The chatbox folds its header while this conversation's voice is active. */
  onVoiceActiveChange?(active: boolean): void;
}) {
  const storageKey = "mergeone:assistant:v1:" + userId + ":" + tenantId;
  const shared = useAssistantAiSettings();
  const interaction = useContext(AssistantInteractionContext);
  const options = shared?.options;
  const defaultSelection = options ? defaultAiRequestSettings(options.defaultSource, options.sources) : undefined;
  const selection = shared?.choice ?? defaultSelection;
  const textSettings = assistantTurnSettings(selection, options);
  const ready = Boolean(textSettings && !shared?.pending);
  const [messages, setMessages] = useState<Message[]>([]);
  const [entries, setEntries] = useState<CardEntry[]>([]);
  const [cctpCard, setCctpCard] = useState<CctpEntry | null>(null);
  const [takeoffCard, setTakeoffCard] = useState<TakeoffEntry | null>(null);
  const [roundCard, setRoundCard] = useState<TakeoffEntry | null>(null);
  /** What the CCTP card of each estimate page showed: kept across its redraws, never stored in the tab. */
  const [cctpMemories] = useState(createCctpCardMemories);
  const [restored, setRestored] = useState(false);
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [pending, setPending] = useState<{ text: string; activity?: string } | null>(null);
  const [workbookAction, setWorkbookAction] = useState<{ messageId: string; snapshot: WorkbookSnapshot; criterion: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  /** The card being read, with the page and conversation it was asked in: one reading at a time there. */
  const explaining = useRef<{ id: string; pathname: string; conversation: CardConversation } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const registerCardSlot = interaction?.materialCardSlot;
  const materialCardSlot = useCallback((element: HTMLElement | null) => registerCardSlot?.("page", element), [registerCardSlot]);
  const contextKey = JSON.stringify(context);
  const conversation = cardConversation(context);
  const history = messages.filter(({ text, contextKey: previous, interrupted, voice: spoken }) => previous === contextKey && !interrupted && !spoken && text.trim())
    .slice(-ASSISTANT_HISTORY_LIMIT).map(({ role, text }) => ({ role, content: text.trim().slice(0, ASSISTANT_HISTORY_MESSAGE_LIMIT) }));
  const directWorkbookFilter = context.kind === "workbook" && isZeroReliabilityCriterion(input);
  useHomeAssistantTool(onHome, userId, tenantId, openHome, (question, settings, signal) => runTurn(question, settings, signal));
  // The composer never belongs to the voice session: a new key connection, page or tab ends the session, not the draft.
  const voice = useAssistantVoice({
    enabled: visible, sessionKey: JSON.stringify([pathname, contextKey, options?.keyConnectionId]), options,
    blocked: Boolean(shared?.pending || pending),
    input: { userId, tenantId, scope: { kind: "page", context }, history, page: assistantPageForPath(pathname) },
    root, returnFocus: () => inputRef.current, onAnswer: addVoiceAnswer,
  });

  useEffect(() => {
    setMessages(readMessages(storageKey));
    // A card belongs to its member and company: another account starts without them.
    setEntries([]);
    setCctpCard(null);
    setTakeoffCard(null);
    setRoundCard(null);
    cctpMemories.clear();
    explaining.current = null;
    setRestored(true);
    return () => controller.current?.abort();
  }, [storageKey, cctpMemories]);
  useEffect(() => {
    if (!restored) return;
    try { sessionStorage.setItem(storageKey, JSON.stringify(messages.slice(-MAX_SAVED_MESSAGES))); } catch { /* Keep the conversation in memory. */ }
  }, [messages, restored, storageKey]);
  // A card belongs to its page: leaving the page drops it, and a reading whose card is gone no longer holds the chip.
  useEffect(() => {
    setEntries((current) => current.filter((entry) => entry.pathname === pathname));
    setCctpCard((current) => current?.pathname === pathname ? current : null);
    setTakeoffCard((current) => current?.pathname === pathname ? current : null);
    setRoundCard((current) => current?.pathname === pathname ? current : null);
    if (explaining.current && explaining.current.pathname !== pathname) explaining.current = null;
  }, [pathname]);
  useEffect(() => {
    if (visible && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [visible, messages, entries, cctpCard, takeoffCard, roundCard, pending, voice.active, voice.activities]);
  useEffect(() => {
    if (visible) inputRef.current?.focus({ preventScroll: true });
  }, [visible]);
  useEffect(() => { onVoiceActiveChange?.(voice.active); }, [voice.active, onVoiceActiveChange]);

  function addVoiceAnswer({ id, text, activities }: VoiceAnswer) {
    setMessages((current) => current.some((message) => message.id === "voice:" + id) ? current
      : [...current, { id: "voice:" + id, role: "assistant" as const, text: text.slice(0, 60_000), contextKey, voice: true,
        ...(activities.length ? { activities: activities.slice(0, 24).map((label) => label.slice(0, 200)) } : {}) }].slice(-MAX_SAVED_MESSAGES));
  }

  function addFiles(selected: File[]) {
    const next = [...files, ...selected];
    if (next.length > ASSISTANT_MAX_FILES || next.reduce((sum, file) => sum + file.size, 0) > ASSISTANT_MAX_FILE_BYTES) {
      setError(ASSISTANT_FILE_LIMIT_MESSAGE);
      return;
    }
    if (selected.some((file) => !assistantFileType(assistantFileName(file.name)) || file.size === 0)) {
      setError("Choisissez un fichier lisible et non vide. " + ASSISTANT_FILE_FORMAT_MESSAGE);
      return;
    }
    setError(null);
    setFiles(next);
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    if (controller.current) return;
    if (directWorkbookFilter) {
      if (files.length) {
        setError("Retirez les pièces jointes pour appliquer ce filtre au classeur d’import.");
        return;
      }
      if (!workbookSnapshot || !onWorkbookReliabilityZero(workbookSnapshot)) {
        setError("Ouvrez un classeur prêt à être analysé avant d’appliquer ce filtre.");
        return;
      }
      setMessages((current) => [...current,
        { id: crypto.randomUUID(), role: "user" as const, text: input.trim(), contextKey },
        { id: crypto.randomUUID(), role: "assistant" as const,
          text: "L’aperçu « Fiabilité Excel à zéro » est ouvert.", contextKey },
      ].slice(-MAX_SAVED_MESSAGES));
      setInput("");
      setError(null);
      return;
    }
    const question = input.trim() || (files.length ? "Résume les fichiers joints." : "");
    if (!question || !ready || !textSettings) return;
    await runTurn(question, textSettings);
  }

  /**
   * One written turn. From the composer, it sends the draft and its files; a
   * question asked from a card (`aside`) leaves the draft and the files in place.
   */
  async function runTurn(question: string, aiSettings: VoiceStart["aiSettings"], toolSignal?: AbortSignal, aside = false): Promise<HomeAssistantAnswer> {
    if (controller.current) return { erreur: "Une réponse de l’assistant est déjà en cours." };
    // No written question leaves while the voice runs: its progress would be hidden under the voice bar.
    if (voice.active) return { erreur: "Une session vocale est en cours : arrêtez la voix avant de poser une question écrite." };
    if (toolSignal?.aborted) return { erreur: "La question Web MCP a été interrompue." };
    const request = new AbortController();
    controller.current = request;
    const signal = toolSignal ? AbortSignal.any([request.signal, toolSignal]) : request.signal;
    const turnContext: AssistantSessionContext = toolSignal ? { kind: "home" } : context;
    const turnKey = JSON.stringify(turnContext);
    const analysisSnapshot = turnContext.kind === "workbook" ? workbookSnapshot : undefined;
    const fromComposer = !toolSignal && !aside;
    const attachments = fromComposer ? files : [];
    const userMessage: Message = { id: crypto.randomUUID(), role: "user", text: question, contextKey: turnKey,
      ...(attachments.length ? { fileNames: attachments.map((file) => assistantFileName(file.name)) } : {}) };
    setMessages((current) => [...current, userMessage].slice(-MAX_SAVED_MESSAGES));
    if (fromComposer) {
      setInput("");
      setFiles([]);
    }
    setPending({ text: "" });
    setError(null);
    // The page's pricing round: a line it left before this question may be asked about again.
    if (!toolSignal) round?.asked();
    let text = "";
    let finished = false;
    let accepted = false;
    let outcome: HomeAssistantAnswer | undefined;
    const restoreDraft = () => {
      if (fromComposer) {
        setInput((current) => current || input);
        setFiles(attachments);
      }
      setMessages((current) => current.filter(({ id }) => id !== userMessage.id));
    };
    function addAnswer(id: string, body: string, sources?: AssistantSourceLink[], projectId?: string, interrupted?: boolean, planProof?: true, pageGuide?: true) {
      if (!body && !sources?.length) return;
      setMessages((current) => [...current, { id, role: "assistant" as const, text: body.slice(0, 60_000),
        contextKey: turnKey, sources, projectId, interrupted, planProof, pageGuide }].slice(-MAX_SAVED_MESSAGES));
    }
    try {
      const encoded = await Promise.all(attachments.map(encodeFile));
      signal.throwIfAborted();
      const response = await fetch("/api/assistant/session/messages", {
        method: "POST", credentials: "same-origin", signal,
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ content: question, context: turnContext, history: toolSignal ? [] : history, userId, tenantId,
          ...(toolSignal ? { webMcp: true } : {}),
          ...(toolSignal ? {} : { ...pageRequest, ...materialBlocked() }),
          ...(analysisSnapshot ? { workbookLoaded: true } : {}),
          ...(encoded.length ? { files: encoded } : {}),
          aiSettings }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
        const message = body?.error?.message ?? "La question n’a pas pu être envoyée.";
        setError(message);
        restoreDraft();
        if (response.status === 409) shared?.refresh();
        return { erreur: message };
      }
      await readAssistantStream(response, (part) => {
        if (part.type === "started") {
          accepted = true;
        } else if (part.type === "text") {
          text += part.delta;
          setPending({ text });
        } else if (part.type === "tool_started") {
          setPending({ text, activity: part.activity });
        } else if (part.type === "workflow") {
          // A preview the screen refuses (another one waits for the member) leaves the answer running.
          const preview = voiceWorkflowEventSchema.safeParse(part);
          if (preview.success) interaction?.showWorkflow(preview.data.workflow);
        } else if (part.type === "done") {
          finished = true;
          const answerId = part.message?.id ?? crypto.randomUUID();
          const criterion = analysisSnapshot ? part.workbookExclusion : undefined;
          if (analysisSnapshot && criterion) setWorkbookAction({ messageId: answerId, snapshot: analysisSnapshot, criterion });
          const answer = part.message?.content || text || (criterion ? "Le critère d’exclusion est prêt." : "");
          const planProof = part.message?.activity?.some(({ name, ok }) => ok && name === ASSISTANT_TAKEOFF_DECISION_TOOL) || undefined;
          const pageGuide = part.message?.activity?.some(({ name, ok }) => ok && name === assistantPageTool.name) || undefined;
          addAnswer(answerId, answer, part.sources, part.projectId, part.message?.status === "interrupted", planProof, pageGuide);
          const failure = part.message?.errorCode === "AI_KEY_CEILING" ? ASSISTANT_CEILING_MESSAGE : part.error?.message;
          if (failure) setError(failure);
          outcome = failure ? { erreur: failure } : answer.trim()
            ? { reponse: answer.slice(0, 60_000), liens: part.sources ?? [] }
            : { erreur: "L’assistant n’a renvoyé aucune réponse." };
        }
      });
      if (!finished) throw new Error("Flux interrompu");
      return outcome ?? { erreur: "L’assistant n’a renvoyé aucune réponse." };
    } catch {
      if (text && !finished) addAnswer(crypto.randomUUID(), text, undefined, undefined, true);
      const message = signal.aborted ? "La réponse a été interrompue." : "L’envoi a été interrompu. Réessayez.";
      if (!signal.aborted) setError(message);
      if (!text && (!accepted || !signal.aborted)) restoreDraft();
      return { erreur: message };
    } finally {
      controller.current = null;
      setPending(null);
    }
  }

  /** The engine reading of the selected line, drawn as a card: no model call. */
  async function explainSelectedLine() {
    const line = interaction?.selection;
    // One reading at a time per page and conversation: each one reads the whole draft through the engine.
    const running = explaining.current;
    if (!line?.lineId || (running && running.pathname === pathname && running.conversation === conversation)) return;
    const entry: CardEntry & { kind: "line" } = {
      kind: "line", id: crypto.randomUUID(), pathname, conversation, after: messages.at(-1)?.id ?? null, versionId: line.versionId,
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
      kind: "send", id: crypto.randomUUID(), pathname, conversation, after: messages.at(-1)?.id ?? null, versionId, result: null,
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
    setCctpCard({ id: crypto.randomUUID(), pathname, conversation, after: messages.at(-1)?.id ?? null, versionId: cctpRead.versionId, memoryKey });
  }

  // A review started on the takeoff page (its chip, a written or spoken request) draws its card after the last message.
  const takeoff = interaction?.takeoffReview ?? null;
  const takeoffState = useTakeoffReviewState(takeoff);
  const seenReview = useRef(takeoffState.reviewId);
  const showTakeoffCard = useEffectEvent(() => {
    setTakeoffCard({ id: crypto.randomUUID(), pathname, conversation, after: messages.at(-1)?.id ?? null });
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
  // A round already waiting when the panel first mounts (a proposal the browser's agent prepared) shows its card too.
  const seenRound = useRef<string | null>(null);
  const showRoundCard = useEffectEvent(() => {
    setRoundCard({ id: crypto.randomUUID(), pathname, conversation, after: messages.at(-1)?.id ?? null });
  });
  useEffect(() => {
    if (!roundAnchor || roundAnchor === seenRound.current) return;
    seenRound.current = roundAnchor;
    showRoundCard();
  }, [roundAnchor]);

  function runAction(kind: AssistantActionChip["kind"]) {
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

  const help = context.kind === "help";
  // The chip names the line a written question carries. Only the estimate editor reports a selection, under its own
  // path and the version of this conversation's estimate (found by the server's own rule); the server reads the line
  // in that estimate only.
  const contextVersion = assistantWorkflowScope(context, assistantPageForPath(pathname)).versionId;
  const selected = interaction?.selection?.lineId ? interaction.selection : null;
  const templateEditor = context.kind === "templates" ? interaction?.itemTemplateEditor?.() : undefined;
  const pageRequest = {
    page: assistantPageForPath(pathname),
    ...(contextVersion ? { selectedLineId: selected?.lineId ?? null } : {}),
    ...(interaction?.materialDraftOnPage ? { materialDraftOnPage: true } : {}),
    ...(takeoff ? { takeoffItemId: takeoffState.itemId } : {}),
    // The templates page's editor: the server lets the agent prepare items in it, and nowhere else.
    ...(templateEditor ? { itemTemplateEditor: templateEditor } : {}),
  };
  /** Why this page would refuse a new material draft, and the open draft a correction aims at, read when the question leaves. */
  const materialBlocked = () => {
    const blocked = interaction?.materialDraftOnPage ? interaction.materialDraftBlocked?.() : undefined;
    const draft = blocked === "open" ? interaction?.materialDraftView?.() : undefined;
    return { ...(blocked ? { materialDraftBlocked: blocked } : {}), ...(draft ? { materialDraft: draft } : {}) };
  };
  const tools = interaction?.estimateTools ?? null;
  const chips = help ? [] : assistantActionChips({
    explainable: Boolean(selected),
    missingPrices: tools?.missingPrices ?? null,
    cctp: interaction?.cctp ? { count: interaction.cctp.report.items.length, more: interaction.cctp.report.nextAfterId !== null } : null,
    sendBlockers: tools?.sendBlockers ?? null,
    takeoffGaps: takeoff ? { count: takeoffState.gaps } : null,
  });
  const chip = assistantContextChip({ help, line: selected?.label, page: assistantPageForPath(pathname) });
  const canAsk = ready && !pending && !voice.active && Boolean(textSettings);

  type Item = { key: string; assistant: boolean; node: ReactNode };
  const entryItems = (entry: CardEntry): Item[] => {
    const question: Item = { key: entry.id + ":question", assistant: false,
      node: <div className={userBubble}><p className="whitespace-pre-wrap break-words">{entry.kind === "line" ? EXPLAIN_QUESTION : SEND_QUESTION}</p></div> };
    if (!entry.result) return [question, { key: entry.id, assistant: false,
      node: <p className="text-xs text-muted-foreground">{entry.kind === "line" ? "Lecture du calcul enregistré…" : "Lecture du contrôle d’envoi…"}</p> }];
    if (!entry.result.ok) return [question, { key: entry.id, assistant: true,
      node: <p role="alert" className="text-sm leading-reading">{entry.result.message}</p> }];
    if (entry.kind === "send") return [question, { key: entry.id, assistant: true, node: (
      <AssistantSendBlockersCard reading={entry.result.reading}
        showLine={tools?.versionId === entry.versionId ? tools.showLine : undefined} />
    ) }];
    const { detail } = entry.result;
    const compare = tools && tools.versionId === entry.versionId && tools.canCompareSuppliers(entry.lineId)
      ? () => tools.compareSuppliers(entry.lineId) : undefined;
    return [question, { key: entry.id, assistant: true, node: (
      <AssistantLineCard detail={detail} versionId={entry.versionId} compareSuppliers={compare}
        askCctp={canAsk && textSettings ? () => void runTurn(`Que dit le CCTP sur « ${detail.designation} » ?`, textSettings, undefined, true) : null} />
    ) }];
  };
  const shownEntries = entries.filter((entry) => entry.pathname === pathname && entry.conversation === conversation);
  const reading = shownEntries.find((entry) => entry.result === null);
  const shownIds = new Set(messages.map(({ id }) => id));
  const cctpMemory = cctpCard ? cctpMemories.get(cctpCard.memoryKey) : undefined;
  const shownCctp = cctpCard?.pathname === pathname && cctpCard.conversation === conversation && cctpCard.versionId === contextVersion
    && cctpMemory ? cctpCard : null;
  const cctpItems = (placed: (after: string | null) => boolean): Item[] => shownCctp && cctpMemory && placed(shownCctp.after) ? [{
    key: shownCctp.id, assistant: true, node: (
      <AssistantCctpCard key={shownCctp.id} owner={{ userId, tenantId }} versionId={shownCctp.versionId} memory={cctpMemory}
        openReview={(report, focus) => interaction?.showWorkflow({ kind: "cctp", versionId: shownCctp.versionId, report, openFirst: false, focus })} />
    ),
  }] : [];
  const shownTakeoff = takeoff && takeoffCard?.pathname === pathname && takeoffCard.conversation === conversation ? takeoffCard : null;
  const takeoffItems = (placed: (after: string | null) => boolean): Item[] => shownTakeoff && placed(shownTakeoff.after)
    ? [{ key: shownTakeoff.id, assistant: true, node: <AssistantTakeoffReviewCard controller={takeoff!} /> }] : [];
  const shownRound = round && roundCard?.pathname === pathname && roundCard.conversation === conversation ? roundCard : null;
  const roundItems = (placed: (after: string | null) => boolean): Item[] => shownRound && placed(shownRound.after)
    ? [{ key: shownRound.id, assistant: true, node: <AssistantPricingRoundCard controller={round!} /> }] : [];
  const items: Item[] = [...shownEntries.filter((entry) => entry.after === null || !shownIds.has(entry.after)).flatMap(entryItems),
    ...cctpItems((after) => after === null || !shownIds.has(after)), ...takeoffItems((after) => after === null || !shownIds.has(after)),
    ...roundItems((after) => after === null || !shownIds.has(after))];
  for (const message of messages) {
    items.push(message.role === "user" ? { key: message.id, assistant: false, node: (
      <div className={userBubble}>
        {message.fileNames?.length ? <ul aria-label="Fichiers joints" className="text-xs text-muted-foreground">
          {message.fileNames.map((name, index) => <li key={index} className="flex items-center gap-2 break-all">
            <Paperclip aria-hidden="true" className="size-3 shrink-0" /> {name}
          </li>)}
        </ul> : null}
        <p className="whitespace-pre-wrap break-words">{message.text}</p>
      </div>
    ) } : { key: message.id, assistant: true, node: (
      <div className="space-y-2">
        <AnswerText text={message.text} streaming={false} projectId={message.projectId} verified={Boolean(message.projectId)} planProof={message.planProof} pageGuide={message.pageGuide} />
        {/* While the session runs, its readings are listed live below the conversation. */}
        {message.activities?.length && !voice.active ? <ul aria-label="Lectures de la voix" className="space-y-1 text-xs text-muted-foreground">
          {message.activities.map((activity, index) => <li key={index}>{activity}</li>)}
        </ul> : null}
        {message.sources?.length ? <ul className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {message.sources.map(({ href, label }) => <li key={href}>
            <Link href={href} className="text-xs font-medium text-primary underline underline-offset-2">{label}</Link>
          </li>)}
        </ul> : null}
        {workbookAction?.messageId === message.id && workbookAction.snapshot === workbookSnapshot ? (
          <Button type="button" variant="outline" size="sm"
            className="mt-1 whitespace-normal rounded-full border-(--workbook-composer-border) bg-(--workbook-composer-control) text-(--workbook-composer-text) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text)"
            onClick={() => onWorkbookExclusion(workbookAction.snapshot, workbookAction.criterion)}>
            Préparer l’analyse du classeur
          </Button>
        ) : null}
        {message.interrupted ? <p className="text-xs text-muted-foreground">Réponse interrompue</p> : null}
      </div>
    ) });
    items.push(...shownEntries.filter((entry) => entry.after === message.id).flatMap(entryItems), ...cctpItems((after) => after === message.id),
      ...takeoffItems((after) => after === message.id), ...roundItems((after) => after === message.id));
  }
  // While the voice speaks, the conversation keeps only its latest answer or card.
  const lastAnswer = [...items].reverse().find((item) => item.assistant);
  const shown = voice.active ? (lastAnswer ? [lastAnswer] : []) : items;

  const availability = directWorkbookFilter ? "Filtre direct sur le fichier Excel."
    : options ? ready ? null : "Choisissez une source et un modèle disponibles dans Réglages IA."
    : shared?.error ?? "Chargement des réglages IA…";

  const composer = (controls: VoiceControls) => (
    <form hidden={controls.active} onSubmit={(event) => void send(event)}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = controller.current ? "none" : "copy";
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        const dropped = Array.from(event.dataTransfer.files);
        if (dropped.length && !controller.current) addFiles(dropped);
      }}
      className="mx-4 mb-4 mt-2 space-y-1 rounded-card border border-(--workbook-composer-border) bg-(--workbook-composer-surface) px-2 py-2 text-(--workbook-composer-text) focus-within:border-(--workbook-composer-muted)">
      <AssistantContextChip label={chip} />
      {files.length ? <>
        <ul aria-label="Fichiers à envoyer" className="flex flex-wrap gap-2">
          {files.map((file, index) => (
            <li key={index} className="flex min-w-0 max-w-full items-center gap-1 rounded-control bg-(--workbook-composer-control) pl-2 text-xs text-(--workbook-composer-text)">
              <span className="truncate">{assistantFileName(file.name)}</span>
              <IconButton type="button" size="icon-xs" label={`Retirer ${assistantFileName(file.name)}`} icon={<X aria-hidden="true" />}
                className="shrink-0 text-(--workbook-composer-text) hover:bg-(--workbook-composer-surface) hover:text-(--workbook-composer-text)"
                onClick={() => { setFiles((current) => current.filter((_, position) => position !== index)); setError(null); }} />
            </li>
          ))}
        </ul>
        <p className="px-1 text-xs text-(--workbook-composer-muted)">Les fichiers seront transmis à la source IA choisie avec ce message.</p>
      </> : null}
      <Textarea ref={inputRef} rows={1} value={input} onChange={(event) => setInput(event.target.value)}
        aria-label="Votre message à l’assistant"
        placeholder={context.kind === "workbook" && workbookSnapshot ? "Ex. Écarte les articles en acier galvanisé…" : "Écrivez votre message…"}
        maxLength={4000}
        className="max-h-32 min-h-9 resize-none rounded-none border-0 bg-transparent px-1 pb-2 pt-2 text-sm leading-reading text-(--workbook-composer-text) shadow-none placeholder:text-(--workbook-composer-muted) focus-visible:ring-0"
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }} />
      {error ? <p role="alert" className="px-1 text-sm text-(--workbook-composer-text)">{error}</p> : null}
      {controls.notice}
      <div className="flex items-center gap-2">
        <input type="file" ref={fileInputRef} accept={ASSISTANT_FILE_ACCEPT} multiple hidden
          onChange={(event) => {
            const selectedFiles = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            if (selectedFiles.length && !controller.current) addFiles(selectedFiles);
          }} />
        <IconButton type="button" size="icon" label="Joindre des fichiers" icon={<Paperclip aria-hidden="true" className="size-4" />}
          disabled={Boolean(pending)} onClick={() => fileInputRef.current?.click()} className={ROUND_CONTROL} />
        <p className="min-w-0 flex-1 text-xs text-(--workbook-composer-muted)" role="status">
          {availability ?? (selection?.source === "personal_api_key" ? "Clé API · " + formatUsdCeiling(ASSISTANT_KEY_CEILING) + " au plus par message"
            : selection?.source ? AI_REQUEST_SOURCE_LABELS[selection.source] : null)}
        </p>
        <AssistantAiSettingsMenu docked />
        {controls.mic}
        {pending ? <IconButton label="Arrêter la réponse" icon={<Square aria-hidden="true" className="size-3.5 fill-current" />} size="icon"
          variant="ghost" className={ROUND_CONTROL} onClick={() => controller.current?.abort()} />
          : <Button type="submit" size="icon" disabled={!directWorkbookFilter && (!ready || (!input.trim() && !files.length))} aria-label="Envoyer"
            className="size-[34px] shrink-0 rounded-full border border-(--workbook-composer-send) bg-(--workbook-composer-send) text-(--workbook-composer-send-text) shadow-none hover:bg-(--workbook-composer-send-hover)">
            <ArrowUp aria-hidden="true" className="size-4" />
          </Button>}
      </div>
    </form>
  );

  return (
    <div ref={root} hidden={!visible} className="min-w-0">
      {voice.media}
      <div ref={scroller} hidden={voice.active && !shown.length && !voice.activities.length && !interaction?.materialCardOpen}
        className={cn("flex max-h-[min(42dvh,28rem)] flex-col gap-2 overflow-y-auto px-4 pb-1 pt-4 text-sm leading-reading text-foreground [--foreground:var(--workbook-composer-text)] [--muted-foreground:var(--workbook-composer-muted)] [--primary:var(--workbook-composer-send)]",
          !shown.length && !pending && !voice.activities.length && !interaction?.materialCardOpen && "py-0")}
        aria-label="Conversation" role="log">
        {shown.map((item) => <div key={item.key} className="flex min-w-0 flex-col">{item.node}</div>)}
        {pending && !voice.active ? <div className="space-y-2" aria-live="off">
          {pending.text ? <AnswerText text={pending.text} streaming verified={false} /> : null}
          <p className="text-xs text-muted-foreground">{pending.activity ?? "L’assistant répond…"}</p>
        </div> : null}
        {voice.activities.length ? <ul className="space-y-1 text-xs text-muted-foreground">
          {voice.activities.map((activity, index) => <li key={index}>{activity}</li>)}
        </ul> : null}
        <div ref={materialCardSlot} className="empty:hidden" />
      </div>
      {voice.active ? null : <AssistantActionChips chips={chips} onAction={runAction} busy={reading ? (reading.kind === "line" ? "explain" : "send_blockers") : null} />}
      {voice.bar}
      {composer(voice)}
    </div>
  );
}
