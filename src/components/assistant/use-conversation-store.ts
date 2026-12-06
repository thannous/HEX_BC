"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { z } from "zod";

import { loadAssistantThread } from "@/app/dashboard/_actions/assistant";
import { assistantPageTool } from "@/lib/assistant/page-context";
import { ASSISTANT_MAX_FILES } from "@/lib/assistant/session-files";
import { ASSISTANT_TAKEOFF_DECISION_TOOL } from "@/lib/assistant/takeoff-decision-contract";
import { assistantThreadTitle } from "@/lib/assistant/thread-title";
import type { AssistantActivity, AssistantMessage, AssistantThread } from "@/lib/assistant/threads-server";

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

/** The bounds of a message as the tab keeps it: what an answer says, and the readings it lists. */
export const MESSAGE_TEXT_MAX = 60_000;
export const MESSAGE_READINGS_MAX = 24;
const MAX_SAVED_MESSAGES = 24;
const CONNECTION_FAILED = "La connexion à l’assistant a échoué. Vérifiez votre réseau, puis réessayez.";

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
export function savedMessage(message: AssistantMessage, projectId: string): ConversationMessage {
  return {
    id: message.id, role: message.role, text: message.content, contextKey: "", status: message.status, errorCode: message.errorCode,
    activity: message.activity, projectId, planProof: read(message.activity, ASSISTANT_TAKEOFF_DECISION_TOOL),
    pageGuide: read(message.activity, assistantPageTool.name),
  };
}

/**
 * After a send to an affaire's conversation that failed before the server said it had the question (a Stop, a dropped
 * connection): the question, if the server saved it all the same, with its conversation as it is now. In a new
 * conversation, the one its question opened is looked for among those the list did not hold before. A conversation
 * still being written may not show it yet: then nothing is found, and the browser gives the draft back.
 */
export async function findSavedQuestion({ threadId, question, known, before, reload }: {
  threadId: string | null; question: string;
  /** The ids of the messages shown when the question left. */
  known: ReadonlySet<string>;
  /** The affaire's conversations when the question left. */
  before: readonly AssistantThread[];
  reload(): Promise<AssistantThread[] | null>;
}): Promise<{ thread: AssistantThread; messages: AssistantMessage[] } | null> {
  let id = threadId;
  if (!id) {
    const listed = await reload();
    const title = assistantThreadTitle(question);
    id = listed?.find((thread) => thread.title === title && !before.some(({ id: previous }) => previous === thread.id))?.id ?? null;
  }
  if (!id) return null;
  const read = await loadAssistantThread(id).catch(() => null);
  if (!read?.ok) return null;
  const last = read.data.messages.findLast(({ role }) => role === "user");
  return last && last.content === question && !known.has(last.id) ? read.data : null;
}

/** What this session showed of a saved message and the database does not keep: its source links, its attached files' names. */
type Extras = Pick<ConversationMessage, "sources" | "fileNames">;

/**
 * The messages of the conversation shown, read from where it lives: the tab's from the tab (and written back there), an
 * affaire's from the server. Each change of the messages names the conversation it is for (`update(of, …)`): a late
 * change for a conversation that is no longer shown (an answer still arriving after the member left it) is dropped,
 * and an affaire's messages never reach the tab's storage.
 */
export function useConversationStore({ store, storageKey, projectId, threadId, onShow, onGone }: {
  /** The conversation shown: `tab:…` or `saved:…`; null while the page's affaire is read. */
  store: string | null;
  storageKey: string;
  projectId: string | null;
  threadId: string | null;
  /** Another conversation is shown. */
  onShow(): void;
  /** The conversation shown no longer exists (deleted in another tab). */
  onGone(threadId: string): void;
}) {
  const [state, setState] = useState<{ of: string | null; list: ConversationMessage[] }>({ of: null, list: [] });
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const extras = useRef(new Map<string, Extras>());
  const withExtras = (list: ConversationMessage[]) => list.map((message) => ({ ...message, ...extras.current.get(message.id) }));

  // Read again only when another conversation is shown (its first question being saved does not change it), or asked again.
  const open = useEffectEvent((): (() => void) | undefined => {
    setFailure(null);
    if (!store || !store.startsWith("saved:")) {
      setState({ of: store, list: store ? readMessages(storageKey) : [] });
      return;
    }
    setState({ of: store, list: [] });
    if (threadId === null || !projectId) return;
    const shown = store;
    let cancelled = false;
    setLoading(true);
    void loadAssistantThread(threadId).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (result.ok) setState({ of: shown, list: withExtras(result.data.messages.map((message) => savedMessage(message, projectId))) });
      else if (result.gone) onGone(threadId);
      else setFailure(result.message);
    }, () => {
      if (cancelled) return;
      setLoading(false);
      setFailure(CONNECTION_FAILED);
    });
    return () => { cancelled = true; setLoading(false); };
  });
  const announced = useEffectEvent(() => onShow());
  useEffect(() => announced(), [store]);
  useEffect(() => open(), [store, attempt]);
  // What this session showed belongs to its member and company.
  useEffect(() => () => extras.current.clear(), [storageKey]);
  useEffect(() => {
    if (state.of !== store || !store?.startsWith("tab:")) return;
    try { sessionStorage.setItem(storageKey, JSON.stringify(state.list.slice(-MAX_SAVED_MESSAGES))); } catch { /* Kept in memory. */ }
  }, [state, store, storageKey]);

  return {
    messages: state.of === store ? state.list : [],
    loading,
    failure,
    /** Reads the conversation shown again, after a failed read. */
    retry() { setAttempt((count) => count + 1); },
    /** Changes the messages of conversation `of`, if it is still the one shown. */
    update(of: string | null, change: (list: ConversationMessage[]) => ConversationMessage[]) {
      setState((current) => {
        if (current.of !== of) return current;
        const next = change(current.list);
        return { of, list: of?.startsWith("saved:") ? next : next.slice(-MAX_SAVED_MESSAGES) };
      });
    },
    /** Shows the saved messages of conversation `of` as the server gives them, with what this session showed of them. */
    replace(of: string | null, saved: AssistantMessage[], affaire: string) {
      setState((current) => current.of === of ? { of, list: withExtras(saved.map((message) => savedMessage(message, affaire))) } : current);
    },
    /** Keeps, for this session, what the database does not keep of a saved message. */
    remember(id: string, kept: Extras) {
      if (kept.sources?.length || kept.fileNames?.length) extras.current.set(id, { ...extras.current.get(id), ...kept });
    },
  };
}
