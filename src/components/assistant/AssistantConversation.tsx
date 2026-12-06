"use client";

import Link from "next/link";
import { ArrowUp, Paperclip, Square, X } from "lucide-react";
import { useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { z } from "zod";

import { loadAssistantThread } from "@/app/dashboard/_actions/assistant";
import { AssistantAiSettingsMenu, assistantTurnSettings, useAssistantAiSettings } from "@/components/ai/AssistantAiSettings";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { formatUsdCeiling } from "@/lib/ai/access/openai-pricing";
import { AI_REQUEST_SOURCE_LABELS, defaultAiRequestSettings } from "@/lib/ai/request-settings";
import { readAssistantStream } from "@/lib/assistant/client-stream";
import {
  assistantContextLabels, assistantLabelContext, assistantPageSelection, type AssistantContextLevel,
} from "@/lib/assistant/context-label";
import { assistantPageForPath, assistantPageTool } from "@/lib/assistant/page-context";
import { ASSISTANT_CEILING_MESSAGE, ASSISTANT_KEY_CEILING } from "@/lib/assistant/request-settings";
import { ASSISTANT_HISTORY_LIMIT, ASSISTANT_HISTORY_MESSAGE_LIMIT, type AssistantSessionContext, type WorkbookSnapshot } from "@/lib/assistant/session-context";
import {
  ASSISTANT_FILE_ACCEPT, ASSISTANT_FILE_FORMAT_MESSAGE, ASSISTANT_FILE_LIMIT_MESSAGE, ASSISTANT_MAX_FILE_BYTES, ASSISTANT_MAX_FILES,
  assistantFileName, assistantFileType,
} from "@/lib/assistant/session-files";
import { ASSISTANT_TAKEOFF_DECISION_TOOL } from "@/lib/assistant/takeoff-decision-contract";
import { assistantThreadTitle } from "@/lib/assistant/thread-title";
import type { AssistantActivity, AssistantMessage } from "@/lib/assistant/threads-server";
import { voiceWorkflowEventSchema, type VoiceStart } from "@/lib/assistant/voice-contract";
import { assistantWorkflowScope } from "@/lib/assistant/workflow-contract";
import { isZeroReliabilityCriterion } from "@/lib/catalogue/workbook-reliability-filter";
import { cn } from "@/lib/utils";

import { ActivityList, AnswerText } from "./AssistantAnswer";
import { AssistantActionChips, AssistantContextLabel } from "./AssistantChips";
import { AssistantConversationHeader } from "./AssistantConversationHeader";
import { ROUND_CONTROL, useAssistantVoice, type VoiceAnswer, type VoiceControls } from "./AssistantVoice";
import { useConversationCards } from "./conversation-cards";
import { AssistantInteractionContext } from "./interaction-context";
import { useAssistantThreads } from "./use-assistant-threads";
import { type HomeAssistantAnswer, useHomeAssistantTool } from "./use-home-assistant-tool";

const activitySchema = z.object({ name: z.string().max(200), activity: z.string().max(200), ok: z.boolean() });
const storedMessage = z.object({
  id: z.string(), role: z.enum(["user", "assistant"]), text: z.string().max(60_000), contextKey: z.string().max(500),
  status: z.enum(["complete", "interrupted", "failed"]).optional(), errorCode: z.string().max(80).nullable().optional(),
  activity: z.array(activitySchema).max(24).optional(),
  sources: z.array(z.object({ label: z.string(), href: z.string().regex(/^\/dashboard(?:\/|$)/) })).max(8).optional(),
  projectId: z.uuid().optional(), planProof: z.literal(true).optional(), pageGuide: z.literal(true).optional(),
  /** Kept on screen without the server's word on it: its citations stay text. */
  local: z.literal(true).optional(),
  fileNames: z.array(z.string().max(180)).max(ASSISTANT_MAX_FILES).optional(),
  /** A written answer of the voice: shown in the conversation, never saved nor sent back to the model as history. */
  voice: z.boolean().optional(),
  /** The readings the voice made for that answer. */
  activities: z.array(z.string().max(200)).max(24).optional(),
});
export type ConversationMessage = z.infer<typeof storedMessage>;
type Failure = { code: string; message: string; retryable: boolean };

const MAX_SAVED_MESSAGES = 24;
const CONNECTION_FAILED = "La connexion à l’assistant a échoué. Vérifiez votre réseau, puis réessayez.";
/** Codes whose fix is in the profile page: the ChatGPT account, its model or its allowance. */
const PROFILE_CODES = new Set(["AI_AUTH_REQUIRED", "AI_NOT_CONFIGURED", "AI_QUOTA", "AI_RATE_LIMIT", "AI_REQUEST_REJECTED"]);
const NEW_CONVERSATION = "Nouvelle conversation";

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

function readMessages(key: string): ConversationMessage[] {
  try {
    const parsed = z.array(storedMessage).max(MAX_SAVED_MESSAGES).safeParse(JSON.parse(sessionStorage.getItem(key) ?? "[]"));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

const read = (activity: AssistantActivity[] | undefined, name: string) => activity?.some((entry) => entry.ok && entry.name === name) || undefined;

/** A saved message of an affaire's conversation, as the conversation shows it. */
function savedMessage(message: AssistantMessage, projectId: string): ConversationMessage {
  return {
    id: message.id, role: message.role, text: message.content, contextKey: "", status: message.status, errorCode: message.errorCode,
    activity: message.activity, projectId, planProof: read(message.activity, ASSISTANT_TAKEOFF_DECISION_TOOL),
    pageGuide: read(message.activity, assistantPageTool.name),
  };
}

const userBubble = "w-fit max-w-[85%] space-y-1 self-end rounded-control bg-(--workbook-composer-control) px-2 py-2 text-sm leading-reading";

/**
 * The assistant's one conversation, anchored in what the member works on. Inside an affaire (its pages, its estimates,
 * its material requests) it is saved with the affaire, the same on all its pages, and the server reads its history; out
 * of an affaire the tab keeps it. The composer's label says what the next message is about: the page's selection, the
 * screen, the affaire, or nothing (MergeOne's help); the member removes it to widen the question.
 */
export default function AssistantConversation({ context, userId, tenantId, visible, covered, pathname, onHome, openHome, workbookSnapshot,
  onWorkbookExclusion, onWorkbookReliabilityZero, onCollapse, headerActions, docked }: {
  /** The page's context: its registration, else its address. */
  context: AssistantSessionContext; userId: string; tenantId: string;
  /** The chatbox is open on a page that has it. */
  visible: boolean;
  /** The workbook's controls take the conversation's place; its header stays. */
  covered: boolean;
  pathname: string;
  onHome: boolean; openHome(): void;
  workbookSnapshot?: WorkbookSnapshot;
  onWorkbookExclusion(snapshot: WorkbookSnapshot, criterion: string): void;
  onWorkbookReliabilityZero(snapshot: WorkbookSnapshot): boolean;
  onCollapse(): void;
  /** What the page adds to the header: the workbook's way in and out. */
  headerActions?: ReactNode;
  docked: boolean;
}) {
  const storageKey = "mergeone:assistant:v1:" + userId + ":" + tenantId;
  const shared = useAssistantAiSettings();
  const interaction = useContext(AssistantInteractionContext);
  const options = shared?.options;
  const defaultSelection = options ? defaultAiRequestSettings(options.defaultSource, options.sources) : undefined;
  const aiChoice = shared?.choice ?? defaultSelection;
  const textSettings = assistantTurnSettings(aiChoice, options);
  const ready = Boolean(textSettings && !shared?.pending);
  const threads = useAssistantThreads({ userId, tenantId, context });
  const saved = threads.projectId ? { projectId: threads.projectId, threadId: threads.threadId } : null;
  // The tab's conversation starts again with « Nouvelle conversation »: what it showed stays with the one before.
  const [tabGeneration, setTabGeneration] = useState(0);
  const conversation = threads.projectId === null ? `tab:${tabGeneration}` : threads.key;
  const store = threads.projectId === undefined ? null : saved ? `saved:${saved.projectId}:${threads.key}` : `tab:${storageKey}:${tabGeneration}`;
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [restored, setRestored] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [draft, setDraft] = useState<{ text: string; activity: AssistantActivity[]; running: string | null } | null>(null);
  const [workbookAction, setWorkbookAction] = useState<{ messageId: string; snapshot: WorkbookSnapshot; criterion: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const controller = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const labelButton = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const registerCardSlot = interaction?.materialCardSlot;
  const materialCardSlot = useCallback((element: HTMLElement | null) => registerCardSlot?.(element), [registerCardSlot]);
  const shown = visible && !covered;

  // What the next message is about: the label shown, most precise first. A removal holds until the page, its selection
  // or the labels it offers change.
  const routePage = assistantPageForPath(pathname);
  const selection = assistantPageSelection(context, routePage, interaction?.selection);
  const labels = assistantContextLabels({ context, page: routePage, selection, projectId: threads.projectId });
  const removalKey = JSON.stringify([pathname, selection?.lineId ?? null, labels.map(({ level }) => level)]);
  const [removal, setRemoval] = useState({ key: removalKey, count: 0 });
  const label = labels[removal.key === removalKey ? removal.count : 0] ?? null;
  const level = label?.level ?? null;
  const turnContext = assistantLabelContext(level, context, threads.projectId);
  const contextKey = JSON.stringify(turnContext);
  const onPage = level === "selection" || level === "screen";
  // After a removal the focus stays in the composer: on the next label's button, else in the message field. Moved as the
  // removal is drawn, before anything typed next can land on the removed button.
  const refocus = useRef(false);
  function removeLabel() {
    refocus.current = true;
    setRemoval({ key: removalKey, count: (removal.key === removalKey ? removal.count : 0) + 1 });
  }
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    (labelButton.current ?? inputRef.current)?.focus({ preventScroll: true });
  }, [removal]);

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
    enabled: shown, sessionKey: JSON.stringify([pathname, contextKey, options?.keyConnectionId, conversation]), options,
    blocked: Boolean(shared?.pending || draft || loading),
    input: { userId, tenantId, scope: { context: turnContext, ...(saved ? { conversation: saved } : {}) },
      history: saved ? [] : tabHistory(), page: onPage ? routePage : undefined },
    follows: level === "selection" ? "selection" : level === "screen" ? "screen" : "nothing",
    root, returnFocus: () => inputRef.current, onAnswer: addVoiceAnswer,
  });
  const cards = useConversationCards({ userId, tenantId, pathname, conversation, contextVersion: assistantWorkflowScope(context, routePage).versionId,
    lastMessageId: messages.at(-1)?.id ?? null });

  // Each conversation is read from where it lives: the tab's from the tab, an affaire's from the server. An answer still
  // being written belongs to the conversation it was asked in: leaving it stops the answer, whose words the server keeps.
  const threadId = saved?.threadId ?? null;
  // Read again only when another conversation is shown: its first question being saved does not change it.
  const open = useEffectEvent((): (() => void) | undefined => {
    controller.current?.abort();
    setFailure(null);
    setWorkbookAction(null);
    // While the page's affaire is read, no conversation is shown: the tab's would not be the page's.
    if (!store) {
      setMessages([]);
      return;
    }
    if (!store.startsWith("saved:")) {
      setMessages(readMessages(storageKey));
      setRestored(store);
      return;
    }
    setMessages([]);
    if (threadId === null || !saved) return;
    const { projectId } = saved;
    let cancelled = false;
    setLoading(true);
    void loadAssistantThread(threadId).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (result.ok) setMessages(result.data.messages.map((message) => savedMessage(message, projectId)));
      else setFailure({ code: "LOAD_FAILED", message: result.message, retryable: false });
    }, () => {
      if (cancelled) return;
      setLoading(false);
      setFailure({ code: "LOAD_FAILED", message: CONNECTION_FAILED, retryable: false });
    });
    return () => { cancelled = true; setLoading(false); };
  });
  useEffect(() => open(), [store]);
  useEffect(() => {
    if (restored !== store || !store?.startsWith("tab:")) return;
    try { sessionStorage.setItem(storageKey, JSON.stringify(messages.slice(-MAX_SAVED_MESSAGES))); } catch { /* Keep the conversation in memory. */ }
  }, [messages, restored, store, storageKey]);
  // Leaving the chatbox stops the answer being written.
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (shown && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [shown, messages, cards.anchor, draft, failure, voice.active, voice.activities]);
  useEffect(() => {
    if (shown) inputRef.current?.focus({ preventScroll: true });
  }, [shown]);

  const append = (current: ConversationMessage[], ...added: ConversationMessage[]) => {
    const next = [...current, ...added];
    return saved ? next : next.slice(-MAX_SAVED_MESSAGES);
  };

  function addVoiceAnswer({ id, text, activities }: VoiceAnswer) {
    setMessages((current) => current.some((message) => message.id === "voice:" + id) ? current
      : append(current, { id: "voice:" + id, role: "assistant" as const, text: text.slice(0, 60_000), contextKey, voice: true,
        ...(activities.length ? { activities: activities.slice(0, 24).map((reading) => reading.slice(0, 200)) } : {}) }));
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
      setMessages((current) => append(current,
        { id: crypto.randomUUID(), role: "user" as const, text: input.trim(), contextKey },
        { id: crypto.randomUUID(), role: "assistant" as const, text: "L’aperçu « Fiabilité Excel à zéro » est ouvert.", contextKey }));
      setInput("");
      setError(null);
      return;
    }
    const question = input.trim() || (files.length ? "Résume les fichiers joints." : "");
    if (!question || !ready || !textSettings) return;
    await runTurn(question, textSettings);
  }

  /**
   * One written turn. From the composer, it sends the draft and its files; a question asked from a card (`aside`) or a
   * retry leaves them in place. Inside an affaire it names the conversation (`retry`: the question asked again); the
   * server reads its history and saves the question and the answer.
   */
  async function runTurn(question: string, aiSettings: VoiceStart["aiSettings"],
    { toolSignal, aside = false, retry }: { toolSignal?: AbortSignal; aside?: boolean; retry?: ConversationMessage } = {}): Promise<HomeAssistantAnswer> {
    if (controller.current) return { erreur: "Une réponse de l’assistant est déjà en cours." };
    // No written question leaves while the voice runs: its progress would be hidden under the voice bar.
    if (voice.active) return { erreur: "Une session vocale est en cours : arrêtez la voix avant de poser une question écrite." };
    if (toolSignal?.aborted) return { erreur: "La question Web MCP a été interrompue." };
    // Home's Web MCP question is the tab's, alone; an affaire's question waits for its affaire to be read.
    const target = toolSignal ? null : saved;
    if (!toolSignal && threads.projectId === undefined) return { erreur: "La conversation de l’affaire n’est pas encore chargée." };
    const request = new AbortController();
    controller.current = request;
    const signal = toolSignal ? AbortSignal.any([request.signal, toolSignal]) : request.signal;
    // A card's question is about the card's page, whatever the label: its screen, without the selected line.
    const from = aside ? "screen" : level;
    const asked: AssistantSessionContext = toolSignal ? { kind: "home" } : aside ? context : turnContext;
    const askedKey = JSON.stringify(asked);
    const analysisSnapshot = asked.kind === "workbook" ? workbookSnapshot : undefined;
    const fromComposer = !toolSignal && !aside && !retry;
    const attachments = fromComposer ? files : [];
    const history = toolSignal || target ? [] : tabHistory(retry?.id);
    let questionId = retry?.id ?? crypto.randomUUID();
    if (!retry) {
      setMessages((current) => append(current, { id: questionId, role: "user", text: question, contextKey: askedKey,
        ...(attachments.length ? { fileNames: attachments.map((file) => assistantFileName(file.name)) } : {}) }));
    }
    if (fromComposer) {
      setInput("");
      setFiles([]);
    }
    setDraft({ text: "", activity: [], running: null });
    setError(null);
    setFailure(null);
    setAnnouncement("L’assistant répond.");
    // The page's pricing round: a line it left before this question may be asked about again.
    if (!toolSignal) cards.round?.asked();
    let written = "";
    let activity: AssistantActivity[] = [];
    const running = new Map<string, { name: string; activity: string }>();
    let finished = false;
    let accepted = false;
    let outcome: HomeAssistantAnswer | undefined;
    const restoreDraft = () => {
      if (retry) return;
      if (fromComposer) {
        setInput((current) => current || input);
        setFiles(attachments);
      }
      setMessages((current) => current.filter(({ id }) => id !== questionId));
    };
    const keep = (status: "interrupted" | "failed") => {
      if (!written.trim() && !activity.length) return;
      setMessages((current) => append(current, { id: crypto.randomUUID(), role: "assistant", text: written.trim(), contextKey: askedKey,
        status, activity, local: true, ...(target ? { projectId: target.projectId } : {}) }));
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
          ...(analysisSnapshot ? { workbookLoaded: true } : {}),
          ...(encoded.length ? { files: encoded } : {}),
          aiSettings }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: { message?: string; code?: string } } | null;
        const message = body?.error?.message ?? "La question n’a pas pu être envoyée.";
        const code = body?.error?.code ?? "AI_FAILED";
        // Another question was asked in this conversation elsewhere: show it as it is now before any new retry.
        if (code === "ASSISTANT_RETRY_STALE" && target?.threadId) {
          const reloaded = await loadAssistantThread(target.threadId).catch(() => null);
          if (reloaded?.ok) setMessages(reloaded.data.messages.map((message) => savedMessage(message, target.projectId)));
        }
        restoreDraft();
        setFailure({ code, message, retryable: Boolean(retry) && code !== "ASSISTANT_RETRY_STALE" });
        setAnnouncement(message);
        if (response.status === 409) shared?.refresh();
        return { erreur: message };
      }
      await readAssistantStream(response, (part) => {
        if (part.type === "started") {
          accepted = true;
          if (!target) return;
          // The question as saved: its own identity, for a retry.
          const savedQuestion = savedMessage(part.question, target.projectId);
          const shown = questionId;
          setMessages((current) => current.map((message) => message.id === shown ? { ...savedQuestion, fileNames: message.fileNames } : message));
          questionId = part.question.id;
          if (part.thread) threads.started(part.thread);
        } else if (part.type === "text") {
          written += part.delta;
          setDraft({ text: written, activity, running: null });
        } else if (part.type === "tool_started") {
          running.set(part.callId, { name: part.name, activity: part.activity });
          setDraft({ text: written, activity, running: part.activity });
        } else if (part.type === "tool_finished") {
          const tool = running.get(part.callId);
          if (tool) activity = [...activity, { ...tool, ok: part.ok }];
          setDraft({ text: written, activity, running: null });
        } else if (part.type === "workflow") {
          // A preview the screen refuses (another one waits for the member) leaves the answer running.
          const preview = voiceWorkflowEventSchema.safeParse(part);
          if (preview.success) interaction?.showWorkflow(preview.data.workflow);
        } else if (part.type === "done") {
          finished = true;
          const answerId = part.message?.id ?? crypto.randomUUID();
          const criterion = analysisSnapshot ? part.workbookExclusion : undefined;
          if (analysisSnapshot && criterion) setWorkbookAction({ messageId: answerId, snapshot: analysisSnapshot, criterion });
          const answer = part.message?.content || written.trim() || (criterion ? "Le critère d’exclusion est prêt." : "");
          const answered = part.message?.activity ?? activity;
          if (answer || answered.length || part.sources?.length) {
            setMessages((current) => append(current, { id: answerId, role: "assistant", text: answer.slice(0, 60_000), contextKey: askedKey,
              status: part.message?.status ?? (part.error ? "failed" : "complete"), errorCode: part.message?.errorCode ?? null,
              activity: answered.slice(0, 24), sources: part.sources?.length ? part.sources : undefined,
              projectId: target?.projectId ?? part.projectId, ...(part.message ? {} : { local: true as const }),
              planProof: read(answered, ASSISTANT_TAKEOFF_DECISION_TOOL), pageGuide: read(answered, assistantPageTool.name) }));
          }
          const ceiling = part.message?.errorCode === "AI_KEY_CEILING";
          if (part.error) setFailure({ ...part.error, retryable: true });
          setAnnouncement(part.error?.message ?? (ceiling ? ASSISTANT_CEILING_MESSAGE : "Réponse terminée."));
          const refused = part.error?.message ?? (ceiling ? ASSISTANT_CEILING_MESSAGE : null);
          outcome = refused ? { erreur: refused } : answer.trim()
            ? { reponse: answer.slice(0, 60_000), liens: part.sources ?? [] }
            : { erreur: "L’assistant n’a renvoyé aucune réponse." };
        }
      });
      if (!finished) throw new Error("Flux interrompu");
      return outcome ?? { erreur: "L’assistant n’a renvoyé aucune réponse." };
    } catch {
      const stopped = signal.aborted;
      if (!finished) keep(stopped ? "interrupted" : "failed");
      // A question that never reached the server goes back to the composer; one it received stays, to be asked again.
      if (!accepted) restoreDraft();
      if (stopped) setAnnouncement("Réponse interrompue.");
      else {
        const message = "L’envoi a été interrompu. Réessayez.";
        setFailure({ code: "AI_FAILED", message, retryable: accepted || Boolean(retry) });
        setAnnouncement(message);
      }
      return { erreur: stopped ? "La réponse a été interrompue." : "L’envoi a été interrompu. Réessayez." };
    } finally {
      controller.current = null;
      setDraft(null);
      if (target) threads.refresh();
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
    return {
      page: routePage,
      ...(contextVersion ? { selectedLineId: from === "selection" ? selection?.lineId ?? null : null } : {}),
      ...(interaction?.materialDraftOnPage ? { materialDraftOnPage: true } : {}),
      ...(blocked ? { materialDraftBlocked: blocked } : {}), ...(open ? { materialDraft: open } : {}),
      ...(cards.takeoff ? { takeoffItemId: cards.takeoffItemId } : {}),
      ...(templateEditor ? { itemTemplateEditor: templateEditor } : {}),
    };
  };
  const pending = draft !== null;
  const canAsk = ready && !pending && !voice.active && !loading && threads.projectId !== undefined;
  const lastQuestion = messages.findLast((message) => message.role === "user") ?? null;
  // A voice answer is shown for the page only: retrying follows the conversation's own last message.
  const lastMessage = messages.filter((message) => !message.voice).at(-1);
  const canRetry = !pending && !loading && !voice.active && lastQuestion !== null && (failure
    ? failure.retryable
    : lastMessage?.role === "user" || lastMessage?.status === "failed" || lastMessage?.status === "interrupted");
  function retry() {
    if (lastQuestion && textSettings) void runTurn(lastQuestion.text, textSettings, { retry: lastQuestion });
  }

  function startNew() {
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

  type Item = { key: string; assistant: boolean; node: ReactNode };
  const cardItems = cards.items({ canAsk, askAside });
  const shownIds = new Set(messages.map(({ id }) => id));
  const items: Item[] = [...cardItems.filter(({ after }) => after === null || !shownIds.has(after))];
  for (const message of messages) {
    items.push(message.role === "user" ? { key: message.id, assistant: false, node: (
      <div className={userBubble} data-testid="assistant-message-user">
        {message.fileNames?.length ? <ul aria-label="Fichiers joints" className="text-xs text-muted-foreground">
          {message.fileNames.map((name, index) => <li key={index} className="flex items-center gap-2 break-all">
            <Paperclip aria-hidden="true" className="size-3 shrink-0" /> {name}
          </li>)}
        </ul> : null}
        <p className="whitespace-pre-wrap break-words">{message.text}</p>
      </div>
    ) } : { key: message.id, assistant: true, node: (
      <div className="space-y-2" data-testid="assistant-message-assistant" data-status={message.status ?? "complete"}>
        {/* While the voice session runs, its readings are listed live below the conversation. */}
        {message.voice ? message.activities?.length && !voice.active ? <ul aria-label="Lectures de la voix" className="space-y-1 text-xs text-muted-foreground">
          {message.activities.map((reading, index) => <li key={index}>{reading}</li>)}
        </ul> : null : <ActivityList activity={message.activity ?? []} />}
        {message.text ? <AnswerText text={message.text} streaming={false} projectId={message.projectId}
          verified={Boolean(message.projectId) && !message.local} planProof={message.planProof} pageGuide={message.pageGuide} /> : null}
        {message.sources?.length ? <ul className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {message.sources.map(({ href, label: source }) => <li key={href}>
            <Link href={href} className="text-xs font-medium text-primary underline underline-offset-2">{source}</Link>
          </li>)}
        </ul> : null}
        {workbookAction?.messageId === message.id && workbookAction.snapshot === workbookSnapshot ? (
          <Button type="button" variant="outline" size="sm"
            className="mt-1 whitespace-normal rounded-full border-(--workbook-composer-border) bg-(--workbook-composer-control) text-(--workbook-composer-text) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text)"
            onClick={() => onWorkbookExclusion(workbookAction.snapshot, workbookAction.criterion)}>
            Préparer l’analyse du classeur
          </Button>
        ) : null}
        {message.status === "interrupted" ? <p className="text-xs text-muted-foreground">
          {message.errorCode === "AI_KEY_CEILING" ? ASSISTANT_CEILING_MESSAGE : "Réponse interrompue."}
        </p> : null}
        {message.status === "failed" && !failure ? <p className="text-xs text-muted-foreground">Cette réponse n’a pas abouti.</p> : null}
      </div>
    ) });
    items.push(...cardItems.filter(({ after }) => after === message.id));
  }
  // While the voice speaks, the conversation keeps only its latest answer or card.
  const lastAnswer = items.findLast((item) => item.assistant);
  const shownItems = voice.active ? (lastAnswer ? [lastAnswer] : []) : items;
  const failureShown = failure ?? (threads.failure ? { code: "LOAD_FAILED", message: threads.failure, retryable: false } : null);
  const empty = !shownItems.length && !pending && !loading && !failureShown && !voice.activities.length && !interaction?.materialCardOpen;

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
      {label ? <AssistantContextLabel key={label.level} label={label.label} onRemove={removeLabel} buttonRef={labelButton} /> : null}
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
        aria-label="Votre message à l’assistant" data-testid="assistant-input"
        placeholder={turnContext.kind === "workbook" && workbookSnapshot ? "Ex. Écarte les articles en acier galvanisé…" : "Écrivez votre message…"}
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
          disabled={pending} onClick={() => fileInputRef.current?.click()} className={ROUND_CONTROL} />
        <p className="min-w-0 flex-1 text-xs text-(--workbook-composer-muted)" role="status">
          {availability ?? (aiChoice?.source === "personal_api_key" ? "Clé API · " + formatUsdCeiling(ASSISTANT_KEY_CEILING) + " au plus par message"
            : aiChoice?.source ? AI_REQUEST_SOURCE_LABELS[aiChoice.source] : null)}
        </p>
        <AssistantAiSettingsMenu docked />
        {controls.mic}
        {pending ? <IconButton label="Arrêter la réponse" icon={<Square aria-hidden="true" className="size-3.5 fill-current" />} size="icon"
          variant="ghost" className={ROUND_CONTROL} onClick={() => controller.current?.abort()} data-testid="assistant-stop" />
          : <Button type="submit" size="icon" disabled={!directWorkbookFilter && (!canAsk || (!input.trim() && !files.length))} aria-label="Envoyer"
            data-testid="assistant-send"
            className="size-[34px] shrink-0 rounded-full border border-(--workbook-composer-send) bg-(--workbook-composer-send) text-(--workbook-composer-send-text) shadow-none hover:bg-(--workbook-composer-send-hover)">
            <ArrowUp aria-hidden="true" className="size-4" />
          </Button>}
      </div>
    </form>
  );

  return (
    <div hidden={!visible} className="min-w-0">
      <AssistantConversationHeader title={title} busy={pending} canStartNew={messages.length > 0 || threadId !== null}
        conversations={saved ? { threads: threads.threads, threadId, select: threads.select, remove: deleteThread } : null}
        onNew={startNew} actions={headerActions} onCollapse={onCollapse} hidden={voice.active} docked={docked} />
      <div ref={root} hidden={covered} className="min-w-0">
        {voice.media}
        {/* Announced once per answer: the streamed text itself would be read word by word. */}
        <p className="sr-only" role="status">{announcement}</p>
        <div ref={scroller} hidden={voice.active && !shownItems.length && !voice.activities.length && !interaction?.materialCardOpen}
          className={cn("flex max-h-[min(42dvh,28rem)] flex-col gap-2 overflow-y-auto px-4 pb-1 pt-4 text-sm leading-reading text-foreground [--foreground:var(--workbook-composer-text)] [--muted-foreground:var(--workbook-composer-muted)] [--primary:var(--workbook-composer-send)]",
            empty && "py-0")}
          aria-label="Conversation" role="log">
          {loading ? <div className="flex justify-center py-6"><Spinner aria-label="Chargement de la conversation" /></div> : null}
          {shownItems.map((item) => <div key={item.key} className="flex min-w-0 flex-col">{item.node}</div>)}
          {draft && !voice.active ? <div className="space-y-2" aria-live="off" data-testid="assistant-draft">
            <ActivityList activity={draft.activity} running={draft.running} />
            {draft.text ? <AnswerText text={draft.text} streaming projectId={saved?.projectId} verified={false} />
              : draft.running ? null : <p className="text-xs text-muted-foreground">L’assistant répond…</p>}
          </div> : null}
          {voice.activities.length ? <ul className="space-y-1 text-xs text-muted-foreground">
            {voice.activities.map((activity, index) => <li key={index}>{activity}</li>)}
          </ul> : null}
          {failureShown && !voice.active ? (
            <Alert variant="danger" data-testid="assistant-error">
              <AlertDescription>
                {failureShown.message}
                {PROFILE_CODES.has(failureShown.code) ? (
                  <> <Link href="/dashboard/profile" className="font-medium underline underline-offset-2">Ouvrir Mon profil</Link></>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
          {canRetry ? (
            <Button type="button" variant="outline" size="sm" disabled={!ready} onClick={retry} data-testid="assistant-retry" className="self-start">
              Réessayer
            </Button>
          ) : null}
          <div ref={materialCardSlot} className="empty:hidden" />
        </div>
        {voice.active ? null : <AssistantActionChips chips={cards.chips} onAction={cards.run} busy={cards.busy} />}
        {voice.bar}
        {composer(voice)}
      </div>
    </div>
  );
}
