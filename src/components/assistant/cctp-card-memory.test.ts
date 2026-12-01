import { describe, expect, it, vi } from "vitest";

import type { CctpSuggestion } from "@/lib/assistant/cctp-suggestion";
import type { AssistantCctpReport } from "@/lib/assistant/workflow-contract";

import { createCctpCardMemories, createCctpCardMemory } from "./cctp-card-memory";

vi.mock("@/app/dashboard/_actions/assistant-workflows", () => ({ readAssistantCctpFromPage: vi.fn(), suggestAssistantCctpFromPage: vi.fn() }));

const owner = { userId: "7d2e0000-0000-4000-8000-000000000001", tenantId: "7d2e0000-0000-4000-8000-000000000002" };
const versionId = "7d2e0000-0000-4000-8000-000000000003";
const r = (n: number) => `7d2e0000-0000-4000-8000-0000000000a${n}`;
const page = (numbers: number[], next: number | null): AssistantCctpReport => ({
  items: numbers.map((n) => ({ id: r(n), prescription: `Exigence fictive ${n}`, citation: null })),
  nextAfterId: next === null ? null : r(next), canDecide: true,
});
const suggestion: CctpSuggestion = { status: "suggested", treatments: [{ treatment: "excluded", probability: 0.9 }], line: null, preselection: true, note: null };

function memoryOf(first: AssistantCctpReport, pages: Record<string, AssistantCctpReport> = {}) {
  const ask = vi.fn(async () => ({ ok: true as const, data: suggestion }));
  const read = vi.fn(async (_owner: unknown, _version: string, input: { apres?: string }) => ({ ok: true as const, data: pages[input.apres!] }));
  const memory = createCctpCardMemory("key", owner, versionId, first, ask as never, read as never);
  const shown = () => {
    const { pages: loaded, index, suggestions } = memory.getSnapshot();
    return { ids: loaded.flatMap((entry) => entry.items.map(({ id }) => id)), at: loaded.flatMap((entry) => entry.items)[index]?.id,
      suggested: Object.keys(suggestions).sort() };
  };
  return { memory, ask, read, shown };
}
const settled = (memory: ReturnType<typeof memoryOf>["memory"]) =>
  vi.waitFor(() => expect(Object.values(memory.getSnapshot().suggestions).every(({ state }) => state !== "pending")).toBe(true));
const asked = (ask: ReturnType<typeof memoryOf>["ask"]) => ask.mock.calls.map((call) => (call as unknown[])[2]);

describe("the CCTP card's memory", () => {
  it("drops the suggestion of an arbitrated requirement, keeps the others, and asks again one that comes back", async () => {
    const { memory, ask, shown } = memoryOf(page([1, 2, 3], null));
    memory.suggest(r(1));
    memory.suggest(r(2));
    memory.suggest(r(1));
    memory.show(1);
    await settled(memory);

    memory.refresh(page([2, 3], null));
    expect(shown()).toEqual({ ids: [r(2), r(3)], at: r(2), suggested: [r(2)] });
    memory.suggest(r(2));
    expect(asked(ask)).toEqual([r(1), r(2)]);

    // Set back to « Non arbitré », requirement 1 is listed again, and its suggestion is asked again.
    memory.refresh(page([1, 2, 3], null));
    expect(shown().at).toBe(r(2));
    memory.suggest(r(1));
    expect(asked(ask)).toEqual([r(1), r(2), r(1)]);
  });

  it("reads on to the requirement shown beyond the first page, without the one arbitrated meanwhile", async () => {
    const { memory, read, shown } = memoryOf(page([1, 2], 2), { [r(2)]: page([4], null) });
    memory.addPage(page([3, 4], null));
    memory.show(2);
    memory.suggest(r(3));
    memory.show(3);
    memory.suggest(r(4));
    await settled(memory);

    // Requirement 3 was arbitrated; the page reads its first page again.
    memory.refresh(page([1, 2], 2));
    await vi.waitFor(() => expect(shown()).toEqual({ ids: [r(1), r(2), r(4)], at: r(4), suggested: [r(4)] }));
    expect(read).toHaveBeenCalledExactlyOnceWith(owner, versionId, { apres: r(2) });
  });

  it("keeps one memory per page up to its bound, lets the least recently used one go first, and forgets all on clear", () => {
    const memories = createCctpCardMemories(2);
    const made = (key: string) => createCctpCardMemory(key, owner, versionId, page([1], null));
    const editor = memories.take("editor", () => made("editor"));
    const requirements = memories.take("requirements", () => made("requirements"));
    expect(memories.take("editor", () => made("editor"))).toBe(editor);

    memories.take("lines", () => made("lines"));
    expect([memories.get("editor"), memories.get("requirements"), memories.get("lines")?.key]).toEqual([editor, undefined, "lines"]);
    expect(memories.take("requirements", () => made("requirements"))).not.toBe(requirements);

    memories.clear();
    expect([memories.get("editor"), memories.get("requirements"), memories.get("lines")]).toEqual([undefined, undefined, undefined]);
  });
});
