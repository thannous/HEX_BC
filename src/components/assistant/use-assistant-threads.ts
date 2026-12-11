"use client";

import { useState } from "react";
import useSWR from "swr";

import { loadAssistantConversations, removeAssistantThread } from "@/app/dashboard/_actions/assistant";
import type { AssistantSessionContext } from "@/lib/assistant/session-context";
import type { AssistantThread } from "@/lib/assistant/threads-server";
import { isRecord } from "@/lib/value-guards";

const CONNECTION_FAILED = "La connexion à l’assistant a échoué. Vérifiez votre réseau, puis réessayez.";

/**
 * The key of the conversation a page first shows, before and after its affaire is read: what the conversation shows
 * meanwhile (a card asked from the page) stays with it.
 */
const FIRST = "first";

/**
 * The affaire's conversation shown: a saved one, or a new one (`threadId: null`) until its first question is saved.
 * Its `key` stays from a new conversation to the one its first question saved: what the conversation shows follows it.
 */
type Shown = { projectId: string; threadId: string | null; key: string };

export type AssistantThreads = {
  /**
   * The affaire whose conversation is shown; `null` outside an affaire (the tab keeps the conversation), `undefined` while
   * the page's affaire is read and none was shown before.
   */
  projectId: string | null | undefined;
  /** The page's affaire is still being read: the affaire shown may not be the page's, and nothing is asked meanwhile. */
  resolving: boolean;
  /** Its conversations, most recent first. */
  threads: AssistantThread[];
  /**
   * The affaire's conversations are read and not being read again: a question leaves only then, since a send that fails
   * before the server answers looks for the conversation it opened among those that were not there.
   */
  listed: boolean;
  /** Why the page's affaire or its conversations could not be read. */
  failure: string | null;
  threadId: string | null;
  key: string;
  select(threadId: string | null): void;
  /** The first question of a new conversation was saved, opening this conversation. */
  started(thread: AssistantThread): void;
  remove(threadId: string): Promise<{ ok: true } | { ok: false; message: string }>;
  /** The conversation no longer exists (deleted in another tab): it is forgotten, and a new one is shown. */
  forget(threadId: string): void;
  /** Reads the list again: a question changed its order, a conversation changed elsewhere, a read failed. */
  refresh(): void;
  /** Reads the list again and gives it, when it is the list of the affaire shown. */
  reload(): Promise<AssistantThread[] | null>;
};

/** The conversation last open in this tab, by affaire: the panel opens on it again, after a reload or on another page. */
function storageKey(userId: string, tenantId: string) {
  return "mergeone:assistant:threads:v1:" + userId + ":" + tenantId;
}
function readLastShown(userId: string, tenantId: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(storageKey(userId, tenantId)) ?? "{}");
    return isRecord(parsed)
      ? Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {};
  } catch {
    return {};
  }
}
function rememberShown(userId: string, tenantId: string, projectId: string, threadId: string | null) {
  const shown = readLastShown(userId, tenantId);
  if (threadId) shown[projectId] = threadId;
  else delete shown[projectId];
  try { sessionStorage.setItem(storageKey(userId, tenantId), JSON.stringify(shown)); } catch { /* The choice holds for the page only. */ }
}

/**
 * The conversations of the affaire a page is about (its own page, its estimates, its material requests), read when the
 * conversation is first shown. The affaire of an estimate is read on the server; the page's own word is never taken for it.
 */
export function useAssistantThreads({ userId, tenantId, context }: {
  userId: string; tenantId: string;
  /** The page's context, whatever the composer's label says. */
  context: AssistantSessionContext;
}): AssistantThreads {
  const known = context.kind === "project" || context.kind === "materials" ? context.projectId
    : context.kind === "estimate" ? undefined : null;
  const swrKey = known === null ? null
    : ["assistant-conversations", userId, tenantId, known ?? "estimate:" + (context.kind === "estimate" ? context.versionId : "")];
  const list = useSWR(swrKey, () => loadAssistantConversations(context), { revalidateOnFocus: false });
  const read = list.data?.ok ? list.data.data : undefined;
  const resolved = known === null ? null : known ?? (read === undefined ? undefined : read?.projectId ?? null);
  const failure = list.data && !list.data.ok ? list.data.message : list.error ? CONNECTION_FAILED : null;
  // While an estimate's affaire is read, the affaire last shown to this member stays: an answer being written in its
  // conversation goes on. The conversation changes only once the read names another affaire.
  const member = JSON.stringify([userId, tenantId]);
  const [last, setLast] = useState<{ member: string; projectId: string | null } | null>(null);
  if (resolved !== undefined && (last?.member !== member || last.projectId !== resolved)) setLast({ member, projectId: resolved });
  const projectId = resolved !== undefined ? resolved : last?.member === member && last.projectId ? last.projectId : undefined;

  // Another affaire, member or company opens on the conversation last open for it in this tab, else on a new one.
  const owner = JSON.stringify([userId, tenantId, projectId ?? null]);
  const [state, setState] = useState<{ owner: string; shown: Shown | null }>({ owner: "", shown: null });
  let shown = state.shown;
  if (state.owner !== owner) {
    const last = projectId ? readLastShown(userId, tenantId)[projectId] ?? null : null;
    shown = projectId ? { projectId, threadId: last, key: FIRST } : null;
    setState({ owner, shown });
  }
  const show = (next: Shown) => setState({ owner, shown: next });

  function select(threadId: string | null) {
    if (!projectId) return;
    rememberShown(userId, tenantId, projectId, threadId);
    show({ projectId, threadId, key: threadId ?? "new:" + crypto.randomUUID() });
  }
  return {
    projectId,
    resolving: resolved === undefined,
    threads: read && read.projectId === projectId ? read.threads : [],
    listed: !projectId || (read?.projectId === projectId && !list.isValidating),
    failure,
    threadId: shown?.threadId ?? null,
    key: shown?.key ?? FIRST,
    select,
    started(thread) {
      if (!shown || shown.threadId !== null || thread.projectId !== shown.projectId) return;
      rememberShown(userId, tenantId, shown.projectId, thread.id);
      show({ ...shown, threadId: thread.id });
      void list.mutate();
    },
    forget(threadId) {
      if (shown?.threadId === threadId) select(null);
      void list.mutate();
    },
    async remove(threadId) {
      const removed = await removeAssistantThread(threadId).catch(() => ({ ok: false as const, message: CONNECTION_FAILED }));
      // Deleted meanwhile in another tab: it is gone, as asked. Any other refusal (an archived affaire, the assistant
      // switched off) says what it is, the conversation still listed.
      if (!removed.ok && !("gone" in removed && removed.gone)) return { ok: false, message: removed.message };
      if (shown?.threadId === threadId) select(null);
      void list.mutate();
      return { ok: true };
    },
    refresh() { void list.mutate(); },
    async reload() {
      const data = await list.mutate().catch(() => undefined);
      return data?.ok && data.data && data.data.projectId === projectId ? data.data.threads : null;
    },
  };
}
