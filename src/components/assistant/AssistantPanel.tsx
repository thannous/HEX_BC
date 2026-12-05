"use client";

import Link from "next/link";
import { ArrowUp, Check, Plus, Square, Trash2, X } from "lucide-react";
import { useCallback, useContext, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import useSWR from "swr";

import {
  loadAssistantAiOptions, loadAssistantThread, loadAssistantThreads, removeAssistantThread, startAssistantThread,
} from "@/app/dashboard/_actions/assistant";
import { AiRequestSettings } from "@/components/ai/AiRequestSettings";
import { AssistantAiSettingsMenu, effectiveAiChoice, useAssistantAiSettings } from "@/components/ai/AssistantAiSettings";
import { AssistantChip, AssistantContextChip } from "./AssistantChips";
import { AssistantInteractionContext } from "./interaction-context";
import { ROUND_CONTROL, useAssistantVoice, type VoiceAnswer, type VoiceControls } from "./AssistantVoice";

import type { AssistantScope } from "@/components/assistant/dock-context";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { affaireIntakeFileUrl } from "@/lib/affaires/intake";
import { supportsReasoningEffort } from "@/lib/ai/chatgpt-model-preferences";
import { formatUsdCeiling } from "@/lib/ai/access/openai-pricing";
import { AI_REQUEST_SOURCE_LABELS, defaultAiRequestSettings, type AiRequestSettingsValue } from "@/lib/ai/request-settings";
import { readAssistantStream, splitAssistantText } from "@/lib/assistant/client-stream";
import { assistantContextChip } from "@/lib/assistant/dock-presentation";
import { ASSISTANT_TAKEOFF_DECISION_TOOL } from "@/lib/assistant/takeoff-decision-contract";
import { assistantPageDestinationLink, assistantPageForPath, assistantPageTool } from "@/lib/assistant/page-context";
import { voiceWorkflowEventSchema } from "@/lib/assistant/voice-contract";
import { ASSISTANT_CEILING_MESSAGE, ASSISTANT_KEY_CEILING } from "@/lib/assistant/request-settings";
import type { AssistantActivity, AssistantMessage } from "@/lib/assistant/threads-server";
import { cn } from "@/lib/utils";
import { useTakeoffReviewState } from "./takeoff-review-state";

type Draft = { text: string; activity: AssistantActivity[]; running: string | null };
/** `retryable`: the answer failed, so asking again makes sense; loading or deleting a conversation is not an answer. */
type Failure = { code: string; message: string; retryable: boolean };

/** A sentence written for the member. Anything else (network, parsing) gets one fixed sentence instead of its own text. */
class AssistantUserError extends Error {
  constructor(message: string, readonly code = "AI_FAILED") {
    super(message);
  }
}

const CONNECTION_FAILED = "La connexion à l’assistant a échoué. Vérifiez votre réseau, puis réessayez.";
const PENDING = "pending-";
/** An answer kept on screen without having been saved: the server never checked its citations. */
const LOCAL = "local-";
/** A written answer of the voice, shown for the page and never saved in the conversation. */
const VOICE_ANSWER = `${LOCAL}voice-`;

const SUGGESTIONS: Record<AssistantScope["screen"]["screen"], string[]> = {
  estimate_editor: [
    "Comment se décompose le total de ce devis ?",
    "Quelles lignes ne sont pas encore chiffrées ?",
    "Quelles sont les sections les plus lourdes ?",
    "Que dit le CCTP sur les matériaux imposés ?",
  ],
  takeoff_review: [
    "Résume ce métré en quelques lignes.",
    "Quelles lignes du métré restent à vérifier ?",
    "Quelles quantités semblent incohérentes ?",
  ],
  affaire: ["Quels devis existent sur cette affaire ?", "Quel est le total du dernier devis ?", "Quelles pièces contient le dossier ?"],
};

/** Codes whose fix is in the profile page: the ChatGPT account, its model or its allowance. */
const PROFILE_CODES = new Set(["AI_AUTH_REQUIRED", "AI_NOT_CONFIGURED", "AI_QUOTA", "AI_RATE_LIMIT", "AI_REQUEST_REJECTED"]);
const NEW_THREAD = "";

/**
 * An answer with its citations. A cited line opens in the estimate it belongs
 * to. A cited page opens the dossier's own preview of the document at that
 * page, in a new tab so that the editor stays as it was. Document citations are
 * links only once the server saved the answer: it keeps only the pages the
 * answer read. While the answer is written, or if it could not be saved, they
 * stay plain text.
 */
export function AnswerText({ text, streaming, projectId, verified, planProof, pageGuide }: {
  text: string; streaming: boolean; projectId?: string; verified: boolean; planProof?: boolean; pageGuide?: boolean;
}) {
  return (
    <p className="whitespace-pre-wrap break-words text-sm leading-reading text-foreground">
      {splitAssistantText(text, streaming).map((part, index) => {
        if (part.type === "text") return part.value;
        if (part.type === "line") {
          if (!projectId) return part.label;
          return (
            <Link
              key={`${part.id}-${index}`}
              href={`/dashboard/estimates/${part.versionId}/edit?focusItemId=${part.id}`}
              className="font-medium text-primary underline underline-offset-2"
              data-testid="assistant-line-link"
            >
              {part.label}
            </Link>
          );
        }
        if (part.type === "navigation") {
          if (!verified || !projectId || !pageGuide) return part.label;
          const { href, label } = assistantPageDestinationLink(projectId, part.destination);
          return <Link key={`${href}-${index}`} href={href} className="font-medium text-primary underline underline-offset-2">{label}</Link>;
        }
        if (!verified || !projectId || (part.type === "plan" && !planProof)) return part.label;
        const document = part.type === "document";
        const href = document ? affaireIntakeFileUrl(projectId, part.documentId, "preview")
          : `/api/takeoff/jobs/${part.jobId}/vector-plans/${part.fileId}`;
        return (
          <a
            key={`${href}-${part.page}-${index}`}
            href={`${href}#page=${part.page}`}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-primary underline underline-offset-2"
            data-testid={document ? "assistant-document-link" : "assistant-plan-link"}
          >
            {part.label}
          </a>
        );
      })}
    </p>
  );
}

function ActivityList({ activity, running }: { activity: AssistantActivity[]; running?: string | null }) {
  if (activity.length === 0 && !running) return null;
  return (
    <ul className="space-y-1 text-xs text-muted-foreground" data-testid="assistant-activity">
      {activity.map((entry, index) => (
        <li key={`${entry.name}-${index}`} className="flex items-center gap-2">
          {entry.ok ? <Check aria-hidden="true" className="size-3" /> : <X aria-hidden="true" className="size-3" />}
          <span>{entry.activity}{entry.ok ? "" : " (refusée)"}</span>
        </li>
      ))}
      {running ? (
        <li className="flex items-center gap-2">
          <Spinner className="size-3" aria-label="En cours" />
          <span>{running}…</span>
        </li>
      ) : null}
    </ul>
  );
}

/** The chatbox's colours for the shared controls of a conversation drawn inside the dock. */
const DOCK_THEME = "[--surface:var(--workbook-composer-surface)] [--surface-subtle:var(--workbook-composer-control)] [--foreground:var(--workbook-composer-text)] [--foreground-secondary:var(--workbook-composer-muted)] [--muted-foreground:var(--workbook-composer-muted)] [--subtle-foreground:var(--workbook-composer-muted)] [--border:var(--workbook-composer-border)] [--input:var(--workbook-composer-border)] [--border-strong:var(--workbook-composer-muted)] [--primary:var(--workbook-composer-send)] [--muted:var(--workbook-composer-control)]";

export default function AssistantPanel({ scope, activeThreadId, onActiveThreadChange, onClose, embedded = false, owner, voiceContext = "", onVoiceActiveChange }: {
  scope: AssistantScope;
  activeThreadId: string | null;
  onActiveThreadChange(threadId: string | null): void;
  onClose(): void;
  embedded?: boolean;
  voiceContext?: string | null;
  owner?: { userId: string; tenantId: string };
  /** The chatbox folds its header while this conversation's voice is active. */
  onVoiceActiveChange?(active: boolean): void;
}) {
  const { projectId, screen } = scope;
  const threads = useSWR(["assistant-threads", projectId, owner?.userId, owner?.tenantId], () => loadAssistantThreads(projectId), { revalidateOnFocus: false });
  const ai = useSWR(["assistant-ai-options", projectId, owner?.userId, owner?.tenantId],
    () => loadAssistantAiOptions(projectId, owner), { revalidateOnFocus: false, keepPreviousData: false });
  const options = ai.data?.ok ? ai.data.data : null;
  const common = useAssistantAiSettings();
  const [choice, setChoice] = useState<AiRequestSettingsValue>();
  const settings = options ? effectiveAiChoice(common?.choice, choice ?? defaultAiRequestSettings(options.defaultSource, options.sources), options.sources) : null;
  const sourceOptions = settings?.source ? options?.sources[settings.source] : undefined;
  const selectedModel = sourceOptions?.models?.find((model) => model.id === settings?.preferences?.model);
  const canSend = Boolean(!ai.isValidating && sourceOptions?.available && selectedModel && settings?.preferences
    && supportsReasoningEffort(selectedModel, settings.preferences.reasoningEffort)
    && (settings.source !== "personal_api_key" || options?.keyConnectionId));
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [input, setInput] = useState("");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const request = useRef<AbortController | null>(null);
  // A conversation opened by its first question has nothing to load yet.
  const justStarted = useRef<string | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const sending = draft !== null;
  const interaction = useContext(AssistantInteractionContext);
  const registerCardSlot = interaction?.materialCardSlot;
  const materialCardSlot = useCallback((element: HTMLElement | null) => registerCardSlot?.("project", element), [registerCardSlot]);
  const root = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // The composer never belongs to the voice session: a new key connection, page or conversation ends the session, not the draft.
  const voice = useAssistantVoice({
    enabled: voiceContext !== null && Boolean(owner),
    sessionKey: JSON.stringify([voiceContext, screen, activeThreadId, options?.keyConnectionId]), options,
    blocked: ai.isValidating || sending || loading,
    input: { userId: owner?.userId ?? "", tenantId: owner?.tenantId ?? "", history: [],
      scope: { kind: "affaire", projectId, threadId: activeThreadId, screen }, page: assistantPageForPath(voiceContext ?? "") },
    root, returnFocus: () => inputRef.current, onAnswer: addVoiceAnswer,
  });
  useEffect(() => { onVoiceActiveChange?.(voice.active); }, [voice.active, onVoiceActiveChange]);
  // What a written question carries from its page, as the voice does: the line selected in the open estimate (the one
  // the composer's chip names) and whether this page can open a material draft. The server checks both.
  const editing = screen.screen === "estimate_editor";
  const selection = editing && interaction?.selection && interaction.selection.versionId === screen.versionId ? interaction.selection : null;
  const selectedLineId = selection?.lineId ?? null;
  const page = voiceContext ? assistantPageForPath(voiceContext) : undefined;
  const materialDraftOnPage = Boolean(interaction?.materialDraftOnPage);
  const materialDraftBlocked = interaction?.materialDraftBlocked;
  const materialDraftView = interaction?.materialDraftView;
  // On the takeoff page, the item whose detail is shown: a preparation is opened on it only.
  const takeoffReview = interaction?.takeoffReview ?? null;
  const takeoffItemId = useTakeoffReviewState(takeoffReview).itemId;
  const showWorkflow = interaction?.showWorkflow;

  useEffect(() => {
    setConfirmingDelete(false);
    // Once: coming back to this conversation later reads it from the server like any other.
    if (activeThreadId !== null && justStarted.current === activeThreadId) { justStarted.current = null; return; }
    // Never show one conversation's messages under another's title while it loads.
    setMessages([]);
    setFailure(null);
    if (activeThreadId === null) return;
    let cancelled = false;
    setLoading(true);
    void loadAssistantThread(activeThreadId).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (result.ok) setMessages(result.data.messages);
      else setFailure({ code: "LOAD_FAILED", message: result.message, retryable: false });
    }, () => {
      if (cancelled) return;
      setLoading(false);
      setFailure({ code: "LOAD_FAILED", message: CONNECTION_FAILED, retryable: false });
    });
    return () => { cancelled = true; setLoading(false); };
  }, [activeThreadId]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messages, draft, voice.active, voice.activities]);

  // Leaving the panel stops the answer being written; what was written is saved by the server.
  useEffect(() => () => request.current?.abort(), []);

  const send = useCallback(async (content: string, retryOf?: string) => {
    const question = content.trim();
    // No written question leaves while the voice runs: its progress would be hidden under the voice bar.
    if (!question || request.current || loading || !canSend || voice.active || !settings?.source || !settings.preferences) return;
    const aiSettings = {
      source: settings.source, model: settings.preferences.model, effort: settings.preferences.reasoningEffort,
      ...(settings.source === "personal_api_key" ? { connectionId: options?.keyConnectionId } : {}),
    };
    setFailure(null);
    setAnnouncement("L’assistant répond.");
    let threadId = activeThreadId;
    const controller = new AbortController();
    request.current = controller;
    setDraft({ text: "", activity: [], running: null });
    const pendingId = `${PENDING}${Date.now()}`;
    if (!retryOf) {
      setMessages((current) => [...current, {
        id: pendingId, role: "user", status: "complete", content: question, activity: [], errorCode: null,
        createdAt: new Date().toISOString(),
      }]);
    }
    let written = "";
    let activity: AssistantActivity[] = [];
    const running = new Map<string, { name: string; activity: string }>();
    let finished = false;
    const local = (status: AssistantMessage["status"]): AssistantMessage => ({
      id: `${LOCAL}${Date.now()}`, role: "assistant", status, content: written.trim(), activity, errorCode: null,
      createdAt: new Date().toISOString(),
    });
    try {
      if (threadId === null) {
        const started = await startAssistantThread(projectId, question);
        if (!started.ok) throw new AssistantUserError(started.message);
        threadId = started.data.id;
        justStarted.current = threadId;
        onActiveThreadChange(threadId);
        void threads.mutate();
      }
      // Why this page would refuse a new material draft, read when the question leaves.
      const blocked = materialDraftBlocked?.();
      // The open draft a correction aims at, as the card shows it when the question leaves (TI-744).
      const draft = materialDraftOnPage && blocked === "open" ? materialDraftView?.() : undefined;
      const response = await fetch(`/api/assistant/threads/${threadId}/messages`, {
        method: "POST", credentials: "same-origin", signal: controller.signal,
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ content: question, screen, aiSettings, ...(retryOf ? { retryOf } : {}), page,
          ...(editing ? { selectedLineId } : {}), ...(materialDraftOnPage ? { materialDraftOnPage } : {}),
          ...(materialDraftOnPage && blocked ? { materialDraftBlocked: blocked } : {}), ...(draft ? { materialDraft: draft } : {}),
          ...(takeoffReview ? { takeoffItemId } : {}) }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: { message?: string; code?: string } } | null;
        throw new AssistantUserError(payload?.error?.message ?? "L’assistant n’a pas pu répondre. Réessayez.", payload?.error?.code);
      }
      await readAssistantStream(response, (event) => {
        if (event.type === "started") {
          setMessages((current) => current.map((message) => message.id === pendingId ? event.question : message));
        } else if (event.type === "text") {
          written += event.delta;
          setDraft({ text: written, activity, running: null });
        } else if (event.type === "workflow") {
          // A preview the screen refuses (another one waits for the member) leaves the answer running.
          const preview = voiceWorkflowEventSchema.safeParse(event);
          if (preview.success) showWorkflow?.(preview.data.workflow);
        } else if (event.type === "tool_started") {
          running.set(event.callId, { name: event.name, activity: event.activity });
          setDraft({ text: written, activity, running: event.activity });
        } else if (event.type === "tool_finished") {
          const tool = running.get(event.callId);
          if (tool) activity = [...activity, { ...tool, ok: event.ok }];
          setDraft({ text: written, activity, running: null });
        } else if (event.type === "done") {
          finished = true;
          // Not saved: keep on screen what was written rather than losing it with the draft.
          const shown = event.message ?? (written.trim() || activity.length > 0 ? local(event.error ? "failed" : "complete") : null);
          if (shown) setMessages((current) => [...current, shown]);
          if (event.error) setFailure({ ...event.error, retryable: true });
          setAnnouncement(event.error?.message ?? (shown?.errorCode === "AI_KEY_CEILING" ? ASSISTANT_CEILING_MESSAGE : "Réponse terminée."));
        }
      });
      if (!finished) throw new AssistantUserError("La connexion a été coupée avant la fin de la réponse. Réessayez.");
    } catch (error) {
      if (controller.signal.aborted) {
        // Stopped by the member: the server saves what was written; show the same thing here.
        if (written.trim() || activity.length > 0) setMessages((current) => [...current, local("interrupted")]);
        setAnnouncement("Réponse interrompue.");
      } else {
        const message = error instanceof AssistantUserError ? error.message : CONNECTION_FAILED;
        const code = error instanceof AssistantUserError ? error.code : "AI_FAILED";
        // The connection dropped mid-answer: keep on screen what the member was reading.
        if (!finished && (written.trim() || activity.length > 0)) setMessages((current) => [...current, local("failed")]);
        // Another question was asked in this conversation elsewhere: show it as it is now before any new retry.
        const stale = code === "ASSISTANT_RETRY_STALE";
        if (stale && threadId !== null) {
          const reloaded = await loadAssistantThread(threadId).catch(() => null);
          if (reloaded?.ok) setMessages(reloaded.data.messages);
        }
        setFailure({ code, message, retryable: !stale });
        setAnnouncement(message);
        if (code === "ASSISTANT_AI_CONNECTION_CHANGED") {
          setChoice(settings);
          void ai.mutate();
        }
      }
    } finally {
      request.current = null;
      setDraft(null);
      void threads.mutate();
    }
  }, [activeThreadId, ai, canSend, editing, loading, materialDraftBlocked, materialDraftOnPage, materialDraftView, onActiveThreadChange, options, page, projectId, screen,
    selectedLineId, settings, showWorkflow, takeoffItemId, takeoffReview, threads, voice.active]);

  const lastQuestion = [...messages].reverse().find((message) => message.role === "user") ?? null;
  // A voice answer is shown for the page only: retrying follows the conversation's own last message.
  const lastMessage = messages.filter((message) => !message.id.startsWith(VOICE_ANSWER)).at(-1);
  const canRetry = !sending && !loading && !voice.active && lastQuestion !== null && (failure
    ? failure.retryable
    : lastMessage?.role === "user" || lastMessage?.status === "failed" || lastMessage?.status === "interrupted");

  function retry() {
    if (!lastQuestion) return;
    if (lastQuestion.id.startsWith(PENDING)) {
      // The question never reached the server: ask it again as a new one, shown once.
      setMessages((current) => current.filter((message) => message.id !== lastQuestion.id));
      void send(lastQuestion.content);
    } else {
      void send(lastQuestion.content, lastQuestion.id);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (sending || loading || !input.trim() || !canSend) return;
    const question = input;
    setInput("");
    void send(question);
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) submit(event);
  }
  async function deleteThread() {
    if (!activeThreadId) return;
    if (!confirmingDelete) { setConfirmingDelete(true); return; }
    const removed = await removeAssistantThread(activeThreadId).catch(() => ({ ok: false as const, message: CONNECTION_FAILED }));
    setConfirmingDelete(false);
    if (!removed.ok) { setFailure({ code: "DELETE_FAILED", message: removed.message, retryable: false }); return; }
    onActiveThreadChange(null);
    void threads.mutate();
  }

  const threadList = threads.data?.ok ? threads.data.data : [];
  const empty = messages.length === 0 && !sending && !loading && !failure && !voice.active;
  // While the voice speaks, the conversation keeps only its latest answer.
  const lastAnswer = [...messages].reverse().find((message) => message.role === "assistant");
  const shownMessages = voice.active ? (lastAnswer ? [lastAnswer] : []) : messages;
  /** A written answer of the voice stays on screen for the page; it is not saved in the conversation. */
  function addVoiceAnswer({ id, text, activities }: VoiceAnswer) {
    const localId = VOICE_ANSWER + id;
    setMessages((current) => current.some((message) => message.id === localId) ? current : [...current, {
      id: localId, role: "assistant", status: "complete", content: text.slice(0, 60_000), errorCode: null,
      activity: activities.map((label) => ({ name: "voix", activity: label, ok: true })),
      createdAt: new Date().toISOString(),
    }]);
  }

  const statusText = options
    ? settings?.source && canSend
      ? AI_REQUEST_SOURCE_LABELS[settings.source] + (settings.source === "personal_api_key"
        ? " · " + formatUsdCeiling(ASSISTANT_KEY_CEILING) + " au plus par message" : "")
      : "Choisissez une source et un modèle disponibles dans Réglages IA."
    : ai.error || ai.data?.ok === false ? (ai.data?.ok === false ? ai.data.message : CONNECTION_FAILED) : "Chargement des réglages IA…";
  const selectedLine = selection?.lineId ? selection.label : null;
  const sendControl = sending ? (
    <IconButton
      label="Arrêter la réponse" icon={<Square aria-hidden="true" className="size-3.5 fill-current" />} variant={embedded ? "ghost" : "secondary"} size="icon"
      className={embedded ? ROUND_CONTROL : undefined} onClick={() => request.current?.abort()} data-testid="assistant-stop"
    />
  ) : (
    <IconButton
      type="submit" label="Envoyer" icon={<ArrowUp aria-hidden="true" className="size-4" />} variant="primary" size="icon"
      className={embedded ? "size-[34px] rounded-full border-(--workbook-composer-send) bg-(--workbook-composer-send) text-(--workbook-composer-send-text) shadow-none hover:bg-(--workbook-composer-send-hover)" : undefined}
      disabled={!input.trim() || loading || !canSend} data-testid="assistant-send"
    />
  );
  const composer = (controls: VoiceControls) => embedded ? (
    <form hidden={controls.active} onSubmit={submit} className="mx-4 mb-4 mt-2 shrink-0 space-y-1 rounded-card border border-border bg-surface px-2 py-2 focus-within:border-border-strong">
      <AssistantContextChip label={assistantContextChip({ help: false, line: selectedLine, page: voiceContext ? assistantPageForPath(voiceContext) : undefined })} />
      <Textarea ref={inputRef}
        value={input} onChange={(event) => setInput(event.target.value)} onKeyDown={onKeyDown}
        aria-label="Votre question" placeholder="Écrivez votre message…" rows={1} maxLength={4000} autoFocus
        className="max-h-32 min-h-9 resize-none rounded-none border-0 bg-transparent px-1 pb-2 pt-2 text-sm leading-reading shadow-none focus-visible:ring-0"
        data-testid="assistant-input"
      />
      {controls.notice}
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground" role="status">{statusText}</p>
        <AssistantAiSettingsMenu docked />
        {controls.mic}
        {sendControl}
      </div>
    </form>
  ) : (
    <form hidden={controls.active} onSubmit={submit} className="shrink-0 space-y-2 border-t border-border bg-surface p-4">
      {options && settings ? (
        <AiRequestSettings
          sources={options.sources} defaultSource={options.defaultSource} value={settings} onChange={setChoice}
          sourcePicker={{ label: "Source IA" }} locked={sending}
          keyCeiling={{ nanoUsd: ASSISTANT_KEY_CEILING, message: (ceiling) =>
            `Votre compte OpenAI sera facturé jusqu’à ${ceiling} par envoi, relance comprise. Ce plafond couvre aussi les lectures.` }}
        />
      ) : ai.error || ai.data?.ok === false ? (
        <p className="text-xs text-muted-foreground">{ai.data?.ok === false ? ai.data.message : CONNECTION_FAILED}</p>
      ) : (
        <Spinner aria-label="Chargement des réglages IA" />
      )}
      {controls.mic || controls.notice ? <div className="flex items-center gap-2">{controls.mic}{controls.notice}</div> : null}
      <div className="flex items-end gap-2">
        <Textarea ref={inputRef}
          value={input} onChange={(event) => setInput(event.target.value)} onKeyDown={onKeyDown}
          aria-label="Votre question" placeholder="Votre question sur ce chiffrage" rows={2} maxLength={4000} autoFocus
          className="max-h-40 min-h-12 resize-none py-2 text-sm" data-testid="assistant-input"
        />
        {sendControl}
      </div>
    </form>
  );

  return (
    <aside ref={root}
      id="assistant-panel"
      aria-label="Assistant de chiffrage"
      className={embedded ? cn("flex max-h-[min(62dvh,38rem)] min-h-0 w-full flex-col bg-surface text-sm leading-reading text-foreground", DOCK_THEME)
        : "fixed bottom-(--shell-bottom-offset) right-0 top-(--shell-top-offset) z-40 flex w-full flex-col border-l border-border bg-surface shadow-xl lg:w-(--assistant-panel-width)"}
      onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) onClose(); }}
      data-testid="assistant-panel"
    >
      <header hidden={voice.active} className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2">
        <NativeSelect
          size="sm"
          aria-label="Conversation"
          value={activeThreadId ?? NEW_THREAD}
          disabled={sending}
          onChange={(event) => onActiveThreadChange(event.target.value === NEW_THREAD ? null : event.target.value)}
          data-testid="assistant-thread-select"
        >
          <option value={NEW_THREAD}>Nouvelle conversation</option>
          {threadList.map((thread) => <option key={thread.id} value={thread.id}>{thread.title}</option>)}
        </NativeSelect>
        <IconButton
          label="Nouvelle conversation" icon={<Plus aria-hidden="true" className="size-4" />}
          disabled={sending || activeThreadId === null} onClick={() => onActiveThreadChange(null)}
          data-testid="assistant-new-thread"
        />
        <IconButton
          label={confirmingDelete ? "Confirmer la suppression de la conversation" : "Supprimer la conversation"}
          icon={<Trash2 aria-hidden="true" className="size-4" />} variant={confirmingDelete ? "danger" : "ghost"}
          disabled={sending || activeThreadId === null} onClick={() => void deleteThread()}
          onBlur={() => setConfirmingDelete(false)} data-testid="assistant-delete-thread"
        />
        <IconButton
          label="Fermer l’assistant" icon={<X aria-hidden="true" className="size-4" />} onClick={onClose}
          data-testid="assistant-close"
        />
      </header>

      {/* Announced once per answer: the streamed text itself would be read word by word. */}
      <p className="sr-only" role="status">{announcement}</p>
      <div ref={scroller} className={cn("min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-1 pt-4", voice.active && !shownMessages.length && !voice.activities.length && !interaction?.materialCardOpen && "hidden")}>
        {loading ? <div className="flex justify-center py-6"><Spinner /></div> : null}
        {empty ? (
          <div className="space-y-4" data-testid="assistant-empty">
            <p className="text-sm text-foreground-secondary">
              Posez une question sur ce {screen.screen === "takeoff_review" ? "métré" : "devis"} ou sur les pièces du dossier. L’assistant lit vos données et ne modifie rien.
            </p>
            <div role="group" aria-label="Questions suggérées" className="flex flex-wrap gap-2">
              {SUGGESTIONS[screen.screen].map((suggestion) => (
                <AssistantChip key={suggestion} disabled={!canSend} onClick={() => void send(suggestion)}>{suggestion}</AssistantChip>
              ))}
            </div>
          </div>
        ) : null}
        {shownMessages.map((message) => message.role === "user" ? (
          <div key={message.id} className="flex justify-end" data-testid="assistant-message-user">
            <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-control bg-surface-subtle px-2 py-2 text-sm text-foreground">
              {message.content}
            </p>
          </div>
        ) : (
          <div key={message.id} className="space-y-2" data-testid="assistant-message-assistant" data-status={message.status}>
            {/* While the session runs, its readings are listed live below the conversation. */}
            <ActivityList activity={voice.active && message.id.startsWith(VOICE_ANSWER) ? [] : message.activity} />
            {message.content ? (
              <AnswerText text={message.content} streaming={false} projectId={projectId} verified={!message.id.startsWith(LOCAL)}
                planProof={message.activity.some(({ name, ok }) => ok && name === ASSISTANT_TAKEOFF_DECISION_TOOL)}
                pageGuide={message.activity.some(({ name, ok }) => ok && name === assistantPageTool.name)} />
            ) : null}
            {message.status === "interrupted" ? (
              <p className="text-xs text-muted-foreground">
                {message.errorCode === "AI_KEY_CEILING" ? ASSISTANT_CEILING_MESSAGE : "Réponse interrompue."}
              </p>
            ) : null}
            {message.status === "failed" && !failure ? <p className="text-xs text-muted-foreground">Cette réponse n’a pas abouti.</p> : null}
          </div>
        ))}
        {voice.activities.length ? <ul className="space-y-1 text-xs text-muted-foreground">
          {voice.activities.map((activity, index) => <li key={index}>{activity}</li>)}
        </ul> : null}
        {draft ? (
          <div className="space-y-2" data-testid="assistant-draft">
            <ActivityList activity={draft.activity} running={draft.running} />
            {draft.text ? <AnswerText text={draft.text} streaming projectId={projectId} verified={false} />
              : draft.running ? null : <Spinner aria-label="L’assistant réfléchit" />}
          </div>
        ) : null}
        {failure ? (
          <Alert variant="danger" data-testid="assistant-error">
            <AlertDescription>
              {failure.message}
              {PROFILE_CODES.has(failure.code) ? (
                <> <Link href="/dashboard/profile" className="font-medium underline underline-offset-2">Ouvrir Mon profil</Link></>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}
        {canRetry ? (
          <Button type="button" variant="outline" size="sm" disabled={!canSend} onClick={retry} data-testid="assistant-retry">
            Réessayer
          </Button>
        ) : null}
        <div ref={materialCardSlot} className="empty:hidden" />
      </div>

      {voice.media}
      {voice.active ? <div className="shrink-0">{voice.bar}</div> : null}
      {composer(voice)}
    </aside>
  );
}
