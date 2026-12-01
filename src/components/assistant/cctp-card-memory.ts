import { readAssistantCctpFromPage, suggestAssistantCctpFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import type { CctpSuggestion } from "@/lib/assistant/cctp-suggestion";
import type { AssistantCctpReport } from "@/lib/assistant/workflow-contract";
import type { AssistantWorkflowOwner } from "@/lib/assistant/workflow-server";

/**
 * What the CCTP card of one page has already shown (TI-743): the pages of the list it read, the requirement it is on
 * and the suggestions it received. It lives in the chatbox's memory for one member, company, page and estimate,
 * never in `sessionStorage`, so that a card drawn again (the chip clicked again, a way back from the requirements
 * page, the end of a voice session) asks no suggestion twice and keeps its place.
 */
export type CctpSuggestionState = { state: "pending" } | { state: "done"; suggestion: CctpSuggestion } | { state: "failed"; message: string };
export type CctpCardState = {
  pages: readonly AssistantCctpReport[];
  index: number;
  suggestions: Readonly<Record<string, CctpSuggestionState>>;
};
export type CctpCardMemory = {
  readonly key: string;
  subscribe(listener: () => void): () => void;
  getSnapshot(): CctpCardState;
  /** Shows the requirement at `index` of the pages read. */
  show(index: number): void;
  addPage(page: AssistantCctpReport): void;
  /** Asks the suggestion of `id` once; again only by `retry` (an explicit gesture) after a failure. */
  suggest(id: string, retry?: boolean): void;
  /**
   * The list read again by the page (after an arbitrage, on coming back). An arbitrated requirement leaves the list
   * with its suggestion; one still there keeps its suggestion, and the card stays on it or moves to the next one.
   * The page reads the first page only: when the card was further, the following pages are read again up to it.
   */
  refresh(report: AssistantCctpReport): void;
};

/** How many pages keep their CCTP card's memory in one chatbox (the estimate editor and its review pages fit). */
export const CCTP_CARD_MEMORY_PAGES = 4;

/**
 * The CCTP card memories of one member and company, one per page and estimate, in memory only: using the chip on
 * another page of the estimate leaves the editor's card where it was. The least recently used one leaves first.
 */
export function createCctpCardMemories(limit = CCTP_CARD_MEMORY_PAGES) {
  const memories = new Map<string, CctpCardMemory>();
  return {
    get: (key: string) => memories.get(key),
    /** The memory of `key`, created when missing. */
    take(key: string, create: () => CctpCardMemory) {
      const memory = memories.get(key) ?? create();
      memories.delete(key);
      memories.set(key, memory);
      if (memories.size > limit) memories.delete(memories.keys().next().value!);
      return memory;
    },
    clear: () => memories.clear(),
  };
}

export function cctpCardMemoryKey(owner: AssistantWorkflowOwner, pathname: string, versionId: string) {
  return JSON.stringify([owner.userId, owner.tenantId, pathname, versionId]);
}

/** A failure the member may ask again: the request did not reach an answer, or Decisions failed. */
export function cctpSuggestionRetryable(entry: CctpSuggestionState | undefined) {
  return entry?.state === "failed" || (entry?.state === "done" && entry.suggestion.status === "none" && entry.suggestion.retry === true);
}

/** Without the requirements of `pages`, the ids they cover (up to their last one, or all without a next page). */
function gone(pages: readonly AssistantCctpReport[]) {
  const listed = new Set(pages.flatMap((page) => page.items.map(({ id }) => id)));
  const end = pages.at(-1)!.nextAfterId;
  const last = pages.flatMap((page) => page.items).at(-1)?.id;
  return (id: string) => !listed.has(id) && (end === null || (last !== undefined && id <= last));
}

/** The position of `current` in `pages`, or of the next requirement after it; the last one when none follows. */
function position(pages: readonly AssistantCctpReport[], current: string | undefined) {
  const items = pages.flatMap((page) => page.items);
  const at = current === undefined ? 0 : items.findIndex(({ id }) => id >= current);
  return at === -1 ? Math.max(0, items.length - 1) : at;
}

export function createCctpCardMemory(key: string, owner: AssistantWorkflowOwner, versionId: string, report: AssistantCctpReport,
  ask = suggestAssistantCctpFromPage, read = readAssistantCctpFromPage): CctpCardMemory {
  let base = report;
  let state: CctpCardState = { pages: [report], index: 0, suggestions: {} };
  const listeners = new Set<() => void>();
  const set = (next: CctpCardState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const setSuggestion = (id: string, entry: CctpSuggestionState) => set({ ...state, suggestions: { ...state.suggestions, [id]: entry } });
  return {
    key,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => state,
    show(index) {
      set({ ...state, index });
    },
    addPage(page) {
      set({ ...state, pages: [...state.pages, page] });
    },
    suggest(id, retry = false) {
      const current = state.suggestions[id];
      if (current && !(retry && cctpSuggestionRetryable(current))) return;
      const pending: CctpSuggestionState = { state: "pending" };
      setSuggestion(id, pending);
      void ask(owner, versionId, id).then(
        (result) => result.ok ? { state: "done" as const, suggestion: result.data } : { state: "failed" as const, message: result.message },
        () => ({ state: "failed" as const, message: "La suggestion est indisponible." }),
      ).then((outcome) => {
        // A requirement arbitrated meanwhile left the list: its late answer is dropped.
        if (state.suggestions[id] === pending) setSuggestion(id, outcome);
      });
    },
    refresh(next) {
      if (next === base) return;
      base = next;
      const current = state.pages.flatMap((page) => page.items)[state.index]?.id;
      const settle = (pages: AssistantCctpReport[]) => {
        const left = gone(pages);
        set({ pages, index: position(pages, current),
          suggestions: Object.fromEntries(Object.entries(state.suggestions).filter(([id]) => !left(id))) });
      };
      settle([next]);
      const beyond = (page: AssistantCctpReport) => page.nextAfterId !== null && current !== undefined && page.items.every(({ id }) => id < current);
      if (!beyond(next)) return;
      void (async () => {
        const pages = [next];
        let shown = state.pages;
        while (beyond(pages.at(-1)!)) {
          const result = await read(owner, versionId, { apres: pages.at(-1)!.nextAfterId! }).catch(() => null);
          // A newer list or a move of the member wins; a failed read leaves the card on the first page.
          if (!result?.ok || base !== next || state.pages !== shown) return;
          pages.push(result.data);
          settle([...pages]);
          shown = state.pages;
        }
      })();
    },
  };
}
