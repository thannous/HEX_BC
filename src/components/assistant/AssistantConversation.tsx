"use client";

import type { BusinessActionsHandle } from "./AssistantBusinessActions";
import { PipeConversationResult } from "./PipeConversationResult";
import Link from "next/link";
import { useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";

import { loadAssistantThread } from "@/app/dashboard/_actions/assistant";
import { AssistantKeyLink, assistantTurnSettings, needsKeyRepair, useAssistantAiSettings } from "@/components/ai/AssistantAiSettings";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { aiCeiling, formatAiCeiling } from "@/lib/ai/request-ceilings";
import { AI_REQUEST_SOURCE_LABELS, defaultAiRequestSettings } from "@/lib/ai/request-settings";
import { readAssistantStream } from "@/lib/assistant/client-stream";
import type { AssistantContextLevel } from "@/lib/assistant/context-label";
import type { AssistantActionChip } from "@/lib/assistant/dock-presentation";
import { assistantPageForPath, assistantPageTool } from "@/lib/assistant/page-context";
import { ASSISTANT_CEILING_MESSAGE } from "@/lib/assistant/request-settings";
import { ASSISTANT_HISTORY_LIMIT, ASSISTANT_HISTORY_MESSAGE_LIMIT, type AssistantSessionContext, type WorkbookSnapshot } from "@/lib/assistant/session-context";
import {
  ASSISTANT_FILE_FORMAT_MESSAGE, ASSISTANT_FILE_LIMIT_MESSAGE, ASSISTANT_MAX_FILE_BYTES, ASSISTANT_MAX_FILES,
  assistantFileName, assistantFileType,
} from "@/lib/assistant/session-files";
import { ASSISTANT_TAKEOFF_DECISION_TOOL } from "@/lib/assistant/takeoff-decision-contract";
import { ASSISTANT_THREAD_NOT_FOUND } from "@/lib/assistant/thread-errors";
import { assistantThreadTitle } from "@/lib/assistant/thread-title";
import type { AssistantActivity } from "@/lib/assistant/threads-server";
import { voiceWorkflowEventSchema, type VoiceStart } from "@/lib/assistant/voice-contract";
import { assistantWorkflowScope } from "@/lib/assistant/workflow-contract";
import { isZeroReliabilityCriterion } from "@/lib/catalogue/workbook-reliability-filter";
import { beforeSendQuestion } from "@/lib/assistant/before-send-question";
import { cn } from "@/lib/utils";

import { AnswerText, answerReading, ReadingLine } from "./AssistantAnswer";
import { AssistantActionChips } from "./AssistantChips";
import { AssistantComposer } from "./AssistantComposer";
import { AssistantConversationHeader, CONVERSATION_LOG_ID } from "./AssistantConversationHeader";
import { useAssistantVoice, type VoiceAnswer } from "./AssistantVoice";
import { useConversationCards } from "./conversation-cards";
import { conversationItems, RETRY_WITHOUT_FILES } from "./conversation-items";
import { AssistantInteractionContext } from "./interaction-context";
import { useAssistantThreads } from "./use-assistant-threads";
import { useContextLabel } from "./use-context-label";
import {
  findSavedQuestion, MESSAGE_READINGS_MAX, MESSAGE_TEXT_MAX, savedMessage, useConversationStore, type ConversationMessage,
} from "./use-conversation-store";
import { type HomeAssistantAnswer, useHomeAssistantTool } from "./use-home-assistant-tool";

export type { ConversationMessage } from "./use-conversation-store";
type Failure = { code: string; message: string; retryable: boolean; reread?: () => void };

/** Codes whose fix is in the profile page: the ChatGPT account, its model or its allowance. */
const PROFILE_CODES = new Set(["AI_AUTH_REQUIRED", "AI_NOT_CONFIGURED", "AI_QUOTA", "AI_RATE_LIMIT", "AI_REQUEST_REJECTED"]);
const NEW_CONVERSATION = "Nouvelle conversation";
const SENT_UNANSWERED = "La question est enregistrée, mais sa réponse n’est pas arrivée.";
const GONE = "Cette conversation n’existe plus : une nouvelle conversation est ouverte.";
const STILL_READING = "La conversation de l’affaire se charge : envoyez dans un instant.";
const CHECKING = "L’assistant vérifie si la question a été enregistrée…";
const MAYBE_SAVED = "La question a peut-être été enregistrée : elle est remise dans le champ. Relisez la conversation avant de la poser de nouveau.";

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

const read = (activity: AssistantActivity[] | undefined, name: string) => activity?.some((entry) => entry.ok && entry.name === name) || undefined;

/** A card of the conversation, as drawn. */
const CARD = "[data-slot='assistant-card']";

/** Whether a card's anchor names a card shown: it lists their ids, parted by « | ». */
const holdsCard = (anchor: string) => /[^|,+]/.test(anchor);

/**
 * The assistant's one conversation, anchored in what the member works on. Inside an affaire (its pages, its estimates,
 * its material requests) it is saved with the affaire, the same on all its pages, and the server reads its history; out
 * of an affaire the tab keeps it. The field's label says what the next message is about: the page's selection, the
 * screen, the affaire, or nothing (MergeOne's help); the member removes it to widen the question, and puts it back.
 *
 * A question belongs to the conversation it was asked in: what arrives for it once another conversation is shown is
 * dropped, the server keeping its words. Only what arrives live is announced, once: a conversation read is not.
 *
 * It opens on one question: the last answer held to a few lines above the field. It shows the whole conversation when
 * the member asks for it, or when what arrived cannot be read in a line: a card, a refusal that asks for a gesture.
 * Folded, it opens again on one question.
 */
export default function AssistantConversation({ business, context, userId, tenantId, visible, covered, pathname, onHome, openHome, workbookSnapshot, beforeSend,
  onWorkbookExclusion, onWorkbookReliabilityZero, onCollapse, onAnswered, headerActions, docked, narrow, focusFrom }: {
  /** The page's context: its registration, else its address. */
  context: AssistantSessionContext; userId: string; tenantId: string;
  beforeSend?: { projectId: string; versionId: string };
  business?: RefObject<BusinessActionsHandle | null>;
  /** The chatbox is open on a page that has it. */
  visible: boolean;
  /** The element that held the keyboard when the member asked to open the conversation. */
  focusFrom?: Element | null;
  /** The workbook's controls take the conversation's place; its header stays. */
  covered: boolean;
  pathname: string;
  onHome: boolean; openHome(): void;
  workbookSnapshot?: WorkbookSnapshot;
  onWorkbookExclusion(snapshot: WorkbookSnapshot, criterion: string): void;
  onWorkbookReliabilityZero(snapshot: WorkbookSnapshot): boolean;
  onCollapse(): void;
  /** A written answer ended: the dock says so on its folded entry when the member is elsewhere. */
  onAnswered?(): void;
  /** What the page adds to the header: the workbook's way in and out. */
  headerActions?: ReactNode;
  /** Over a tool screen's canvas. */
  docked: boolean;
  /** A bottom sheet, under 64rem. */
  narrow?: boolean;
}) {
  const storageKey = "mergeone:assistant:v1:" + userId + ":" + tenantId;
  const shared = useAssistantAiSettings();
  const interaction = useContext(AssistantInteractionContext);
  const options = shared?.options;
  const defaultSelection = options ? defaultAiRequestSettings(options.defaultSource, options.sources) : undefined;
  const aiChoice = shared?.choice ?? defaultSelection;
  const textSettings = assistantTurnSettings(aiChoice, options);
  const priorTurn = useRef<{ id: string; settings: VoiceStart["aiSettings"] } | null>(null);
  const ready = Boolean(textSettings && !shared?.pending);
  const threads = useAssistantThreads({ userId, tenantId, context });
  const saved = threads.projectId ? { projectId: threads.projectId, threadId: threads.threadId } : null;
  // The tab's conversation starts again with « Nouvelle conversation »: what it showed stays with the one before.
  const [tabGeneration, setTabGeneration] = useState(0);
  const conversation = threads.projectId === null ? `tab:${tabGeneration}` : threads.key;
  const store = threads.projectId === undefined ? null : saved ? `saved:${saved.projectId}:${threads.key}` : `tab:${storageKey}:${tabGeneration}`;
  // The conversation shown, as a question's late effects read it: set once the change is drawn.
  const shownStore = useRef(store);
  const shownScope = useRef({ pathname, projectId: threads.projectId });
  useLayoutEffect(() => {
    // While an estimate loads, useAssistantThreads retains the previous project. Only a
    // different conversation in the same resolved project is a manual switch here.
    if (shownScope.current.pathname === pathname && shownScope.current.projectId === threads.projectId &&
        shownStore.current !== null && shownStore.current !== store) {
      business?.current?.resetConversation();
    }
    shownScope.current = { pathname, projectId: threads.projectId };
    shownStore.current = store;
  }, [business, pathname, store, threads.projectId]);
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  // The answer being written, for the conversation it was asked in (`of`): another conversation never paints it.
  const [draft, setDraft] = useState<{ of: string | null; text: string; activity: AssistantActivity[]; running: string | null } | null>(null);
  // The conversation where a question that failed before the server answered is being looked for.
  const [checking, setChecking] = useState<string | null>(null);
  // Entrée was pressed while the conversation was read or checked: the field says why, until it no longer holds.
  const [heldAsked, setHeldAsked] = useState(false);
  const [workbookAction, setWorkbookAction] = useState<{ messageId: string; snapshot: WorkbookSnapshot; criterion: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pipeTurn, setPipeTurn] = useState<{ store: string | null; sheet: string } | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const keepNotice = useRef(false);
  const [announcement, setAnnouncement] = useState("");
  const controller = useRef<AbortController | null>(null);
  // Mounted: once the conversation leaves the page (a sign-out, a page out of the dashboard), nothing of a turn writes.
  const alive = useRef(true);
  const scroller = useRef<HTMLDivElement>(null);
  const chipRow = useRef<HTMLDivElement>(null);
  // The focus is in the page's chips; the cards shown when a chip was activated, until the one it brought takes the focus.
  const [inChips, setInChips] = useState(false);
  const chipCards = useRef<Set<Element> | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const messagesStore = useConversationStore({ store, storageKey, projectId: saved?.projectId ?? null, threadId: saved?.threadId ?? null,
    onShow() {
      // Another conversation: the answer still written for the one left stops, its words kept by the server.
      controller.current?.abort();
      setFailure(null);
      setWorkbookAction(null);
      // What the status line said was about the one left; the word that a deleted one was replaced stays.
      if (keepNotice.current) keepNotice.current = false;
      else {
        setNotice(null);
        setAnnouncement("");
      }
    },
    onGone(threadId) {
      keepNotice.current = true;
      setNotice(GONE);
      setAnnouncement(GONE);
      threads.forget(threadId);
    },
  });
  const messages = messagesStore.messages;
  const registerCardSlot = interaction?.materialCardSlot;
  const materialCardSlot = useCallback((element: HTMLElement | null) => registerCardSlot?.(element), [registerCardSlot]);
  const shown = visible && !covered;
  // The whole conversation, or one question. Folded, the panel opens again on one question, unless a card is the last
  // thing it shows (drawn below, once the items are known).
  const [expanded, setExpanded] = useState(false);
  const [wasVisible, setWasVisible] = useState(visible);

  const routePage = assistantPageForPath(pathname);
  const label = useContextLabel({ context, page: routePage, pathname, selection: interaction?.selection, projectId: threads.projectId, inputRef });
  const { level, context: turnContext } = label;
  const contextKey = JSON.stringify(turnContext);
  const onPage = level === "selection" || level === "screen";

  const tabHistory = (before?: string) => {
    const index = before ? messages.findIndex(({ id }) => id === before) : -1;
    return (index === -1 ? messages : messages.slice(0, index))
      .filter(({ text, contextKey: previous, status, voice: spoken }) => previous === contextKey && status !== "interrupted" && status !== "failed" && !spoken && text.trim())
      .slice(-ASSISTANT_HISTORY_LIMIT).map(({ role, text }) => ({ role, content: text.trim().slice(0, ASSISTANT_HISTORY_MESSAGE_LIMIT) }));
  };
  const directWorkbookFilter = turnContext.kind === "workbook" && isZeroReliabilityCriterion(input);
  useHomeAssistantTool(onHome, userId, tenantId, openHome, (question, settings, signal) => runTurn(question, settings, { toolSignal: signal }));
  // The composer never belongs to the voice session: a new key connection, page, label or conversation ends the session, not the draft.
  const voice = useAssistantVoice({
    enabled: shown, selection: textSettings, sessionKey: JSON.stringify([pathname, contextKey, options?.keyConnectionId, conversation]), options,
    // Held as the field is: while the page's affaire, its conversations or the conversation shown are read, or failed.
    blocked: Boolean(shared?.pending || draft || held() !== null), writtenError: failure?.code,
    input: { userId, tenantId, scope: { context: turnContext, ...(saved ? { conversation: saved } : {}) },
      history: saved ? [] : tabHistory(), page: onPage ? routePage : undefined },
    follows: level === "selection" ? "selection" : level === "screen" ? "screen" : "nothing",
    root, returnFocus: () => inputRef.current, onAnswer: addVoiceAnswer,
  });
  const clearChoice = useEffectEvent(() => shared?.choose());
  const wasSpeaking = useRef(false);
  useEffect(() => {
    if (!shown || (wasSpeaking.current && !voice.active)) clearChoice();
    wasSpeaking.current = voice.active;
  }, [shown, voice.active]);
  useEffect(() => { clearChoice(); }, [conversation, pathname]);
  const cards = useConversationCards({ userId, tenantId, pathname, conversation, contextVersion: assistantWorkflowScope(context, routePage).versionId,
    lastMessageId: messages.at(-1)?.id ?? null });

  // What could not be read is read again when the member opens the assistant again.
  const readAgain = useEffectEvent(() => {
    if (threads.failure) threads.refresh();
    if (messagesStore.failure) messagesStore.retry();
  });
  useEffect(() => {
    if (visible) readAgain();
  }, [visible]);
  // Leaving the page stops the answer being written: the model is no longer paid for, nothing more is written.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!shown) return;
    const active = document.activeElement;
    if (focusFrom && active !== focusFrom && active !== document.body) return;
    inputRef.current?.focus({ preventScroll: true });
  }, [shown, focusFrom]);

  function addVoiceAnswer({ id, text, activities }: VoiceAnswer) {
    messagesStore.update(store, (current) => current.some((message) => message.id === "voice:" + id) ? current
      : [...current, { id: "voice:" + id, role: "assistant" as const, text: text.slice(0, MESSAGE_TEXT_MAX), contextKey, voice: true,
        ...(activities.length ? { activities: activities.slice(0, MESSAGE_READINGS_MAX).map((reading) => reading.slice(0, 200)) } : {}) }]);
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

  /**
   * Why nothing can be asked yet, said where the member looks; null when a question may leave. A question leaves once
   * the affaire is known and what it would be compared with, should its send fail before the server answers, is read:
   * the conversation shown, and, for a new conversation's first question only, the affaire's conversations (a saved
   * conversation's next question is compared with its own messages). A retry (`retry`) asks again a question the server
   * already saved: it is compared with nothing, so a re-read of the list does not hold it.
   */
  function held({ retry = false }: { retry?: boolean } = {}): string | null {
    if (threads.failure) return threads.failure;
    if (messagesStore.failure) return messagesStore.failure;
    if (checking !== null && checking === store) return CHECKING;
    if (threads.projectId === undefined || threads.resolving || !messagesStore.read) return STILL_READING;
    if (!retry && saved && saved.threadId === null && !threads.listed) return STILL_READING;
    return null;
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    if (checking !== null && checking === store) {
      setHeldAsked(true);
      return;
    }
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
      messagesStore.update(store, (current) => [...current,
        { id: crypto.randomUUID(), role: "user" as const, text: input.trim(), contextKey },
        { id: crypto.randomUUID(), role: "assistant" as const, text: "L’aperçu « Fiabilité Excel à zéro » est ouvert.", contextKey }]);
      setInput("");
      setError(null);
      return;
    }
    const question = input.trim() || (files.length ? "Résume les fichiers joints." : "");
    if (!question || !ready || !textSettings) return;
    // Entrée sends whatever the send button says: the affaire's conversation must be there to receive the question. A
    // read that failed is said in the conversation, with « Réessayer »; a read under way, by the field's alert alone.
    const why = held();
    if (why) {
      if (why === STILL_READING) setHeldAsked(true);
      else {
        setExpanded(true);
        setAnnouncement(why);
      }
      return;
    }
    await runTurn(question, textSettings);
  }

  /**
   * One written turn. From the composer, it sends the draft and its files; a question asked from a card (`aside`) or a
   * retry leaves them in place. Inside an affaire it names the conversation (`retry`: the question asked again); the
   * server reads its history and saves the question and the answer. Every late effect is for the conversation it was
   * asked in (`home`): once another is shown, it is dropped.
   */
  async function runTurn(question: string, aiSettings: VoiceStart["aiSettings"],
    { toolSignal, aside = false, retry }: { toolSignal?: AbortSignal; aside?: boolean; retry?: ConversationMessage } = {}): Promise<HomeAssistantAnswer> {
    if (controller.current) return { erreur: "Une réponse de l’assistant est déjà en cours." };
    // No written question leaves while the voice runs: its progress would be hidden under the voice bar.
    if (voice.active) return { erreur: "Une session vocale est en cours : arrêtez la voix avant de poser une question écrite." };
    if (toolSignal?.aborted) return { erreur: "La question Web MCP a été interrompue." };
    // Home's Web MCP question is the tab's, alone; an affaire's question waits for its conversation.
    const target = toolSignal ? null : saved;
    const why = toolSignal ? null : held({ retry: Boolean(retry) });
    if (why) return { erreur: why };
    const home = store;
    const here = () => alive.current && shownStore.current === home;
    const request = new AbortController();
    controller.current = request;
    const signal = toolSignal ? AbortSignal.any([request.signal, toolSignal]) : request.signal;
    // A card's question is about the card's page, whatever the label: its screen, without the selected line.
    const from = aside ? "screen" : level;
    const asked: AssistantSessionContext = toolSignal ? { kind: "home" } : aside ? context : turnContext;
    const askedKey = JSON.stringify(asked);
    const execute = toolSignal || aside || retry ? null : business?.current?.capture({
      projectId: asked.kind === "project" || asked.kind === "materials" ? asked.projectId : undefined,
      versionId: asked.kind === "estimate" ? asked.versionId : asked.kind === "project" ? asked.screen.versionId : undefined,
      lineId: from === "selection" ? label.selection?.lineId ?? undefined : undefined,
      itemId: from === "screen" && cards.takeoff ? cards.takeoffItemId ?? undefined : undefined,
    }, text => { if (here() && !signal.aborted) setNotice(text); });
    const analysisSnapshot = asked.kind === "workbook" ? workbookSnapshot : undefined;
    const fromComposer = !toolSignal && !aside && !retry;
    const attachments = fromComposer ? files : [];
    const history = toolSignal || target ? [] : tabHistory(retry?.id);
    const known = new Set(messages.map(({ id }) => id));
    const listed = threads.threads;
    let questionId = retry?.id ?? crypto.randomUUID();
    priorTurn.current = { id: questionId, settings: aiSettings };
    if (!toolSignal) shared?.choose();
    const fileNames = attachments.length ? attachments.map((file) => assistantFileName(file.name)) : undefined;
    if (!retry) messagesStore.update(home, (current) => [...current, { id: questionId, role: "user", text: question, contextKey: askedKey, ...(fileNames ? { fileNames } : {}) }]);
    if (fromComposer) {
      setInput("");
      setFiles([]);
    }
    voice.dismissKeyError();
    setDraft({ of: home, text: "", activity: [], running: null });
    setError(null);
    setFailure(null);
    setNotice(null);
    setAnnouncement("L’assistant répond.");
    // The page's pricing round: a line it left before this question may be asked about again.
    if (!toolSignal) cards.round?.asked();
    let written = "";
    let activity: AssistantActivity[] = [];
    // Collect every delta immediately for Stop and saving. Show the first words at once and
    // coalesce subsequent text until the next frame. A tool change supersedes that pending frame.
    let textFrame: number | null = null;
    const cancelText = () => {
      if (textFrame !== null) cancelAnimationFrame(textFrame);
      textFrame = null;
    };
    const showDraft = (running: string | null) => {
      cancelText();
      if (!signal.aborted && alive.current) setDraft({ of: home, text: written, activity, running });
    };
    const running = new Map<string, { name: string; activity: string }>();
    let finished = false;
    let accepted = false;
    let outcome: HomeAssistantAnswer | undefined;
    const fail = (next: Failure) => {
      if (!here()) return;
      setFailure(next);
      setAnnouncement(next.message);
    };
    // The question goes back to the composer: never into another conversation's.
    const restoreDraft = () => {
      if (retry) return;
      messagesStore.update(home, (current) => current.filter(({ id }) => id !== questionId));
      if (fromComposer && here()) {
        setInput((current) => current || input);
        setFiles(attachments);
      }
    };
    const keep = (status: "interrupted" | "failed") => {
      if (!written.trim() && !activity.length) return;
      messagesStore.update(home, (current) => [...current, { id: crypto.randomUUID(), role: "assistant", text: written.trim().slice(0, MESSAGE_TEXT_MAX),
        contextKey: askedKey, status, activity: activity.slice(0, MESSAGE_READINGS_MAX), local: true, ...(target ? { projectId: target.projectId } : {}) }]);
    };
    try {
      const encoded = await Promise.all(attachments.map(encodeFile));
      signal.throwIfAborted();
      const response = await fetch("/api/assistant/session/messages", {
        method: "POST", credentials: "same-origin", signal,
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ content: question, context: asked, history, userId, tenantId,
          ...(target ? { conversation: { ...target, ...(retry ? { retryOf: retry.id } : {}) } } : {}),
          ...(toolSignal ? { webMcp: true } : pageRequest(from)),
          ...(execute ? { businessActions: true } : {}),
          ...(analysisSnapshot ? { workbookLoaded: true } : {}),
          ...(encoded.length ? { files: encoded } : {}),
          aiSettings }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: { message?: string; code?: string } } | null;
        const message = body?.error?.message ?? "La question n’a pas pu être envoyée.";
        const code = body?.error?.code ?? "AI_FAILED";
        restoreDraft();
        // The conversation was deleted in another tab, as the server's code says: the question was not saved; a new
        // conversation receives it. Any other refusal (the page's estimate no longer found) says what it is.
        if (code === ASSISTANT_THREAD_NOT_FOUND && target?.threadId) {
          if (here()) {
            keepNotice.current = true;
            setNotice(GONE);
            setAnnouncement(GONE);
            threads.forget(target.threadId);
          }
          return { erreur: GONE };
        }
        // Another question was asked in this conversation elsewhere: show it as it is now before any new retry.
        if (code === "ASSISTANT_RETRY_STALE" && target?.threadId) {
          const reloaded = await loadThread(target.threadId);
          if (reloaded) messagesStore.replace(home, reloaded, target.projectId);
        }
        fail({ code, message, retryable: Boolean(retry) && code !== "ASSISTANT_RETRY_STALE" });
        if (response.status === 409) shared?.refresh();
        return { erreur: message };
      }
      await readAssistantStream(response, (part) => {
        if (part.type === "started") {
          accepted = true;
          if (!target) return;
          // The question as saved: its own identity, for a retry; what this session showed of it, kept beside it.
          const local = questionId;
          questionId = part.question.id;
          priorTurn.current = { id: questionId, settings: aiSettings };
          messagesStore.remember(questionId, { fileNames });
          messagesStore.update(home, (current) => current.map((message) => message.id === local
            ? { ...savedMessage(part.question, target.projectId), fileNames: message.fileNames } : message));
          cards.rename(local, questionId);
          if (part.thread && here()) threads.started(part.thread);
        } else if (part.type === "text") {
          const first = !written;
          written += part.delta;
          if (first) showDraft(null);
          else textFrame ??= requestAnimationFrame(() => showDraft(null));
        } else if (part.type === "tool_started") {
          running.set(part.callId, { name: part.name, activity: part.activity });
          showDraft(part.activity);
        } else if (part.type === "tool_finished") {
          const tool = running.get(part.callId);
          if (tool) activity = [...activity, { ...tool, ok: part.ok }];
          showDraft(null);
        } else if (part.type === "workflow") {
          // A preview the screen refuses (another one waits for the member) leaves the answer running.
          const preview = voiceWorkflowEventSchema.safeParse(part);
          if (preview.success && here()) {
            const work = preview.data.workflow;
            const opened = interaction?.showWorkflow(work);
            if (opened && (work.kind === "pipe_trace_proposal" || work.kind === "pipe_trace_action")) setPipeTurn({ store, sheet: work.sheet });
          }
        } else if (part.type === "done") {
          cancelText();
          finished = true;
          if (part.command && part.message?.status === "complete" && !part.error && here() && !signal.aborted) {
            void execute?.(part.command, signal);
          }
          const answerId = part.message?.id ?? crypto.randomUUID();
          const criterion = analysisSnapshot ? part.workbookExclusion : undefined;
          if (analysisSnapshot && criterion && here()) setWorkbookAction({ messageId: answerId, snapshot: analysisSnapshot, criterion });
          const answer = part.message?.content || written.trim() || (criterion ? "Le critère d’exclusion est prêt." : "");
          const answered = part.message?.activity ?? activity;
          if (part.sources?.length) messagesStore.remember(answerId, { sources: part.sources });
          if (answer || answered.length || part.sources?.length) {
            messagesStore.update(home, (current) => [...current, { id: answerId, role: "assistant", text: answer.slice(0, MESSAGE_TEXT_MAX), contextKey: askedKey,
              status: part.message?.status ?? (part.error ? "failed" : "complete"), errorCode: part.message?.errorCode ?? null,
              activity: answered.slice(0, MESSAGE_READINGS_MAX), sources: part.sources?.length ? part.sources : undefined,
              projectId: target?.projectId ?? part.projectId, ...(part.message ? {} : { local: true as const }),
              planProof: read(answered, ASSISTANT_TAKEOFF_DECISION_TOOL), pageGuide: read(answered, assistantPageTool.name) }]);
          }
          const ceiling = part.message?.errorCode === "AI_KEY_CEILING";
          const refused = part.error?.message ?? (ceiling ? ASSISTANT_CEILING_MESSAGE : null);
          if (part.error) fail({ ...part.error, retryable: true });
          // Said once, as it arrives: the answer itself, or why there is none.
          else if (here()) setAnnouncement(refused ?? (answerReading(answer).trim() || "Réponse terminée."));
          if (here()) onAnswered?.();
          outcome = refused ? { erreur: refused } : answer.trim()
            ? { reponse: answer.slice(0, MESSAGE_TEXT_MAX), liens: part.sources ?? [] }
            : { erreur: "L’assistant n’a renvoyé aucune réponse." };
        }
      });
      if (!finished) throw new Error("Flux interrompu");
      return outcome ?? { erreur: "L’assistant n’a renvoyé aucune réponse." };
    } catch {
      cancelText();
      const stopped = signal.aborted;
      if (!finished) keep(stopped ? "interrupted" : "failed");
      // Before the server said it had the question, it may have saved it all the same. The conversation looks for it
      // and says so, no answer being written meanwhile (nothing to stop), for a bounded time; the draft goes back to the
      // composer if the question is not there, or with a word when that cannot be told.
      if (!accepted && target && !retry && here()) {
        setDraft(null);
        setChecking(home);
        setAnnouncement(CHECKING);
        const found = await findSavedQuestion({ threadId: target.threadId, question, known, before: listed, reload: threads.reload });
        setChecking((current) => current === home ? null : current);
        if (found === "unknown") {
          restoreDraft();
          fail({ code: "AI_FAILED", message: MAYBE_SAVED, retryable: false });
          return { erreur: MAYBE_SAVED };
        }
        if (found && here()) {
          const savedId = found.messages.findLast(({ role }) => role === "user")!.id;
          if (!target.threadId) threads.started(found.thread);
          messagesStore.remember(savedId, { fileNames });
          // What was drawn after the question while it was sent keeps its place under it.
          cards.rename(questionId, savedId);
          messagesStore.replace(home, found.messages, target.projectId);
          if (!stopped) fail({ code: "AI_FAILED", message: SENT_UNANSWERED, retryable: true });
          else setAnnouncement("Réponse interrompue.");
          return { erreur: SENT_UNANSWERED };
        }
      }
      // A question that never reached the server goes back to the composer; one it received stays, to be asked again.
      if (!accepted) restoreDraft();
      if (stopped) {
        if (here()) setAnnouncement("Réponse interrompue.");
      } else fail({ code: "AI_FAILED", message: "L’envoi a été interrompu. Réessayez.", retryable: accepted || Boolean(retry) });
      return { erreur: stopped ? "La réponse a été interrompue." : "L’envoi a été interrompu. Réessayez." };
    } finally {
      cancelText();
      controller.current = null;
      setDraft(null);
      if (target && alive.current) threads.refresh();
    }
  }

  // The page's actions draw their cards in the conversation; a card's question about the CCTP is asked aside.
  const askAside = (question: string) => {
    if (textSettings) void runTurn(question, textSettings, { aside: true });
  };

  // The templates page's editor: the server lets the agent prepare items in it, and nowhere else.
  const templateEditor = context.kind === "templates" ? interaction?.itemTemplateEditor?.() : undefined;
  const contextVersion = assistantWorkflowScope(context, routePage).versionId;
  /**
   * What a question carries from its page, read when it leaves, as its label says: the page with its selected line, the
   * page without it, or nothing of the page. Why the page would refuse a new material draft, and the open draft a
   * correction aims at, are read then too.
   */
  const pageRequest = (from: AssistantContextLevel | null) => {
    if (from !== "selection" && from !== "screen") return {};
    const blocked = interaction?.materialDraftOnPage ? interaction.materialDraftBlocked?.() : undefined;
    const open = blocked === "open" ? interaction?.materialDraftView?.() : undefined;
    const pipeSheet = context.kind === "project" ? interaction?.pipeSheet?.() : undefined;
    const roomOutlineSheet = context.kind === "project" ? interaction?.roomOutlineSheet?.() : undefined;
    const deductionSurface = context.kind === "project" ? interaction?.deductionSurface?.() : undefined;
    const countSymbolSheet = context.kind === "project" ? interaction?.countSymbolSheet?.() : undefined;
    return {
      page: routePage,
      ...(contextVersion ? { selectedLineId: from === "selection" ? label.selection?.lineId ?? null : null } : {}),
      ...(interaction?.materialDraftOnPage ? { materialDraftOnPage: true } : {}),
      ...(blocked ? { materialDraftBlocked: blocked } : {}), ...(open ? { materialDraft: open } : {}),
      ...(cards.takeoff ? { takeoffItemId: cards.takeoffItemId, takeoffPlanRef: cards.takeoffPlanRef ?? undefined } : {}),
      ...(pipeSheet ? { pipeSheet, pipeReading: interaction?.pipeReading ?? undefined } : {}),
      ...(roomOutlineSheet ? { roomOutlineSheet } : {}),
      ...(deductionSurface ? { deductionSurface } : {}),
      ...(countSymbolSheet ? { countSymbolSheet } : {}),
      ...(templateEditor ? { itemTemplateEditor: templateEditor } : {}),
    };
  };
  const shownDraft = draft?.of === store ? draft : null;
  const pending = shownDraft !== null;
  const checkingHere = checking !== null && checking === store;
  const loading = messagesStore.loading;
  const holding = held();
  const canAsk = ready && !pending && !voice.active && holding === null;
  // Said once by the field's alert, and gone when the read or the check ends.
  const heldSaid = heldAsked && (holding === STILL_READING || holding === CHECKING) ? holding : null;
  if (heldAsked && !heldSaid) setHeldAsked(false);
  const lastQuestion = messages.findLast((message) => message.role === "user") ?? null;
  // A voice answer is shown for the page only: retrying follows the conversation's own last message.
  const lastMessage = messages.filter((message) => !message.voice).at(-1);
  const canRetry = !pending && !checkingHere && !loading && !voice.active && lastQuestion !== null && (failure
    ? failure.retryable
    : lastMessage?.role === "user" || lastMessage?.status === "failed" || lastMessage?.status === "interrupted");
  const previous = priorTurn.current;
  const retrySettings = previous && previous.id === lastQuestion?.id ? previous.settings : null;
  const sameSettings = !retrySettings || (retrySettings.source === textSettings?.source &&
    retrySettings.model === textSettings.model && retrySettings.effort === textSettings.effort &&
    retrySettings.connectionId === textSettings.connectionId);
  function retry() {
    if (lastQuestion && textSettings && sameSettings) void runTurn(lastQuestion.text, retrySettings ?? textSettings, { retry: lastQuestion });
  }

  function startNew() {
    business?.current?.resetConversation();
    if (saved) threads.select(null);
    else {
      try { sessionStorage.removeItem(storageKey); } catch { /* Nothing kept to forget. */ }
      setTabGeneration((generation) => generation + 1);
    }
    setFailure(null);
    requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  }
  async function deleteThread(id: string) {
    const removed = await threads.remove(id);
    if (!removed.ok) setFailure({ code: "DELETE_FAILED", message: removed.message, retryable: false });
  }
  const savedTitle = saved?.threadId ? threads.threads.find(({ id }) => id === saved.threadId)?.title : undefined;
  const firstQuestion = messages.find((message) => message.role === "user");
  const title = savedTitle ?? (firstQuestion ? assistantThreadTitle(firstQuestion.text) : NEW_CONVERSATION);

  // The whole conversation, or one question: then the last answer only, held to a few lines.
  const forced = covered || Boolean(interaction?.materialCardOpen);
  const full = forced || expanded;
  const items = conversationItems({
    messages, cards: cards.items({ canAsk, askAside }), full, failed: Boolean(failure),
    workbook: workbookAction?.snapshot === workbookSnapshot ? workbookAction : null, onWorkbookExclusion,
  });
  // While the voice speaks, the conversation keeps only its latest answer or card.
  const lastAnswer = items.findLast((item) => item.assistant);
  const shownItems = voice.active ? (lastAnswer ? [lastAnswer] : []) : items;
  const failureShown: Failure | null = failure
    ?? (messagesStore.failure ? { code: "LOAD_FAILED", message: messagesStore.failure, retryable: false, reread: messagesStore.retry } : null)
    ?? (threads.failure ? { code: "LOAD_FAILED", message: threads.failure, retryable: false, reread: threads.refresh } : null);
  // One question shows the last written answer, unless one is being written: then its reading, then its words.
  const compactKey = full || shownDraft ? null : shownItems.findLast((item) => item.answer)?.key ?? null;
  const visibleItems = full ? shownItems : shownItems.filter(({ key }) => key === compactKey);
  const voiceReading = voice.activities.at(-1);
  const empty = !visibleItems.length && !shownDraft && !checkingHere && !loading && !failureShown && !notice && !voiceReading
    && !interaction?.materialCardOpen && !canRetry;

  // Consume the gesture once. Never queue a question for another page or replace the member's message.
  const [lastReview, setLastReview] = useState<typeof beforeSend>();
  const [preparedReview, setPreparedReview] = useState<typeof beforeSend>();
  const sameQuote = (review: NonNullable<typeof beforeSend>) => turnContext.kind === "project" &&
    turnContext.screen.screen === "estimate_editor" && turnContext.projectId === review.projectId &&
    turnContext.screen.versionId === review.versionId;
  if (beforeSend !== lastReview) {
    setLastReview(beforeSend);
    if (beforeSend && shown) {
      if (!sameQuote(beforeSend)) setNotice("Rétablissez le contexte « Ce devis » avant de préparer la revue.");
      else if (!input && !files.length && !draft && !voice.active) {
        setInput(beforeSendQuestion);
        setPreparedReview(beforeSend);
        setNotice(null);
      } else setNotice("Votre message en cours est conservé. Terminez-le avant de préparer la revue.");
    }
  }
  if (preparedReview && (input !== beforeSendQuestion || !sameQuote(preparedReview))) {
    if (input === beforeSendQuestion) setInput("");
    setPreparedReview(undefined);
  }

  // Folded, then opened again: on one question, or on the whole conversation when its last thing is a card in progress.
  if (wasVisible !== visible) {
    setWasVisible(visible);
    const last = items.at(-1);
    setExpanded(visible && Boolean(last?.assistant && !last.answer));
  }
  // What arrived and cannot be read in a line opens the whole conversation: a card drawn, a refusal to act on.
  const [seenAnchor, setSeenAnchor] = useState(cards.anchor);
  if (seenAnchor !== cards.anchor) {
    setSeenAnchor(cards.anchor);
    if (holdsCard(cards.anchor)) setExpanded(true);
  }
  // A failure opens the whole conversation and is said once, as it comes: a turn's, a deletion's, a read's.
  const [seenFailure, setSeenFailure] = useState(failureShown?.message ?? null);
  if (seenFailure !== (failureShown?.message ?? null)) {
    setSeenFailure(failureShown?.message ?? null);
    if (failureShown) {
      setExpanded(true);
      setAnnouncement(failureShown.message);
    }
  }
  useEffect(() => {
    if (shown && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [shown, full, messages, cards.anchor, draft, failure, voice.active, voice.activities]);
  useEffect(() => {
    const before = chipCards.current;
    if (!before) return;
    if (!chipRow.current?.contains(document.activeElement)) {
      chipCards.current = null;
      return;
    }
    const brought = [...scroller.current?.querySelectorAll(CARD) ?? []].findLast((card) => !before.has(card));
    const title = brought?.querySelector<HTMLElement>("h3");
    if (!title) return;
    chipCards.current = null;
    title.focus({ preventScroll: true });
  }, [cards.anchor]);

  const problem = directWorkbookFilter ? "Filtre direct sur le fichier Excel."
    : !options ? shared?.error ?? "Chargement des réglages IA…"
    : ready ? null
    : needsKeyRepair(failure?.code) ? null
    : !options.sources.personal_api_key?.available && (options.defaultSource === "personal_api_key" || !options.sources.chatgpt_plan?.available)
      ? <>Pour la voix, configurez votre clé API OpenAI.<AssistantKeyLink /></>
      : "Choisissez une source et un modèle disponibles dans Réglages IA.";
  const source = !options || !aiChoice?.source ? null : aiChoice.source === "personal_api_key"
    ? "Clé API · " + formatAiCeiling(aiCeiling("assistantMessage", options.sources.personal_api_key)) + " au plus par message" : AI_REQUEST_SOURCE_LABELS[aiChoice.source];
  // A placeholder that fits the screen: the workbook's import excludes lines, a tool screen measures and checks, a phone
  // keeps it short.
  const placeholder = turnContext.kind === "workbook" && workbookSnapshot ? "Ex. Écarte les articles en acier galvanisé…"
    : narrow ? "Votre message…" : docked ? "Demander une mesure, une vérification…" : "Écrivez votre message…";
  // A tool screen's sheet under 64rem holds the frame's cap and no more: once the conversation shows something, the
  // page's actions (« avant la première question ») and the source's line leave it to the answer and the field; a new
  // conversation brings them back, and a problem with the source is still said.
  const sheet = docked && Boolean(narrow);
  const spare = sheet && (shownItems.length > 0 || pending || checkingHere);
  // There the chips leave as soon as a chip's card is drawn: their row stays while it holds the focus, and the card the
  // chip brought takes it, on its title, never the page's body.
  if (inChips && voice.active) setInChips(false);
  function runChip(kind: AssistantActionChip["kind"]) {
    if (sheet) chipCards.current = new Set(scroller.current?.querySelectorAll(CARD) ?? []);
    cards.run(kind);
  }

  return (
    <div hidden={!visible} className="flex min-h-0 min-w-0 flex-col">
      <AssistantConversationHeader title={title} busy={pending} canStartNew={messages.length > 0 || saved?.threadId != null}
        conversations={saved ? { threads: threads.threads, threadId: saved.threadId, select: threads.select, remove: deleteThread } : null}
        onNew={startNew} actions={headerActions} expanded={forced ? null : expanded} onExpand={setExpanded} onCollapse={onCollapse}
        hidden={voice.active} docked={docked} />
      <div ref={root} hidden={covered} className="flex min-h-0 min-w-0 flex-col gap-2 p-2">
        {voice.media}
        {/* What arrives live is said here, once: the answer, or why there is none. The log itself is not read out: a
            conversation read from where it lives would be read message by message. */}
        <p className="sr-only" role="status">{announcement}</p>
        {/* An empty log takes no room: nothing in it shows, and it gives back the gap above it. */}
        <div ref={scroller} id={CONVERSATION_LOG_ID}
          className={cn("flex min-w-0 flex-col gap-2 text-sm leading-reading text-foreground [--foreground:var(--workbook-composer-text)] [--muted-foreground:var(--workbook-composer-muted)] [--primary:var(--workbook-composer-accent)]",
            full ? "max-h-[min(60dvh,32rem)] min-h-0 overflow-y-auto overscroll-contain" : "overflow-hidden", empty && "-mb-2")}
          aria-label="Conversation" role="log" aria-live="off">
          {loading ? <div className="flex justify-center py-4"><Spinner aria-label="Chargement de la conversation" /></div> : null}
          {notice ? <p className="m-0 px-2 text-xs text-(--workbook-composer-muted)" data-testid="assistant-notice">{notice}</p> : null}
          {shownItems.map((item) => (
            <div key={item.key} hidden={!full && item.key !== compactKey} className="flex min-w-0 flex-col">{item.node}</div>
          ))}
          {shownDraft && !voice.active ? <div className="flex min-w-0 flex-col gap-1 px-2" data-testid="assistant-draft">
            {shownDraft.text ? <AnswerText text={shownDraft.text} streaming projectId={saved?.projectId} verified={false}
              className={full ? undefined : "line-clamp-4"} /> : null}
            {shownDraft.running ? <ReadingLine text={shownDraft.running + "…"} /> : shownDraft.text ? null : <ReadingLine text="L’assistant répond…" />}
          </div> : null}
          {pipeTurn?.store === store && interaction?.pipeReading && pipeTurn?.sheet === interaction.pipeReading.sheet && (
            <PipeConversationResult reading={interaction.pipeReading} open={interaction.showWorkflow} />
          )}
          {checkingHere ? <div className="px-2"><ReadingLine text={CHECKING} /></div> : null}
          {voiceReading ? <div className="px-2"><ReadingLine text={voiceReading} /></div> : null}
          {failureShown && !voice.active ? (
            // Said once by the status above: here it is read where it stands, not announced again.
            <Alert variant="danger" role="note" data-testid="assistant-error">
              <AlertDescription>
                {failureShown.message}
                {needsKeyRepair(failureShown.code) ? <AssistantKeyLink /> : PROFILE_CODES.has(failureShown.code) ? (
                  <> <Link href="/dashboard/profile" className="font-medium underline underline-offset-2">Ouvrir Mon profil</Link></>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
          {failureShown?.reread && !voice.active ? (
            <Button type="button" variant="outline" size="sm" onClick={failureShown.reread} data-testid="assistant-reread" className="self-start max-lg:h-11">
              Réessayer
            </Button>
          ) : canRetry ? <>
            {/* Beside the button, whatever the conversation shows: a retry asks again without the question's files. */}
            {lastQuestion?.fileNames?.length ? <p className="m-0 px-2 text-xs text-(--workbook-composer-muted)" data-testid="assistant-retry-files">
              {RETRY_WITHOUT_FILES}
            </p> : null}
            {!sameSettings && retrySettings && <p role="status" className="text-xs">
              Pour réessayer, reprenez les réglages initiaux ({AI_REQUEST_SOURCE_LABELS[retrySettings.source]}, {retrySettings.model}, {retrySettings.effort ?? "automatique"}) ou posez une nouvelle question.
            </p>}
            {sameSettings && !retrySettings && textSettings && <p className="text-xs">Nouvel envoi avec les réglages actuels ({AI_REQUEST_SOURCE_LABELS[textSettings.source]}, {textSettings.model}).</p>}
            <Button type="button" variant="outline" size="sm" disabled={!sameSettings || !ready || held({ retry: true }) !== null} onClick={retry} data-testid="assistant-retry" className="self-start max-lg:h-11">
              Réessayer
            </Button>
          </> : null}
          <div ref={materialCardSlot} className="empty:hidden" />
        </div>
        {voice.active || (spare && !inChips) ? null : (
          <div ref={chipRow} className="contents" onFocus={() => setInChips(true)}
            onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setInChips(false); }}>
            <AssistantActionChips chips={cards.chips} onAction={runChip} busy={cards.busy} held={holding !== null} />
          </div>
        )}
        {voice.bar}
        <AssistantComposer voice={voice} label={label.label} onRemoveLabel={label.remove} restorable={label.restorable?.label ?? null}
          onRestoreLabel={label.restore} labelButtonRef={label.labelButton}
          input={input} onInput={setInput} inputRef={inputRef} placeholder={placeholder}
          files={files} onAddFiles={addFiles} onRemoveFile={(index) => { setFiles((current) => current.filter((_, position) => position !== index)); setError(null); }}
          error={error ?? heldSaid} pending={pending} canSend={directWorkbookFilter || (canAsk && Boolean(input.trim() || files.length))}
          onSubmit={(event) => void send(event)} onStop={() => controller.current?.abort()} droppable={() => !controller.current}
          source={source} problem={problem} statusLine={!spare} />
      </div>
    </div>
  );
}

/** A conversation's saved messages read again, or null when that read fails. */
async function loadThread(threadId: string) {
  const reloaded = await loadAssistantThread(threadId).catch(() => null);
  return reloaded?.ok ? reloaded.data.messages : null;
}
