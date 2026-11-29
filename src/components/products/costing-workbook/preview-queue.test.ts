import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPreviewQueue, PREVIEW_COALESCE_MS, type PreviewAsk } from "./preview-queue";

/**
 * Failure modes of the preview requests of the workbook import (lot 5), written before the code:
 *  1. Two changes made one after the other send two requests, or the first one's rows.
 *  2. A request in flight is not aborted by a newer one; two run at once.
 *  3. The answer of an older revision, arriving after the latest one, replaces it on screen.
 *  4. An error of an older request is shown, or clears the wait for the latest one; an error of the latest one is lost.
 *  5. The screen says it waits for a preview that nobody will answer (after a cancel), or stops waiting too early.
 */

type Deferred = { signal: AbortSignal; resolve: (value: string) => void; reject: (error: unknown) => void; label: string };

function harness(delayMs = PREVIEW_COALESCE_MS) {
  const answers: Array<{ answer: string; revision: number }> = [];
  const errors: Array<{ error: unknown; revision: number }> = [];
  const pending: boolean[] = [];
  const sent: Deferred[] = [];
  const queue = createPreviewQueue<string>({
    delayMs,
    onAnswer: (answer, revision) => answers.push({ answer, revision }),
    onError: (error, revision) => errors.push({ error, revision }),
    onPendingChange: (value) => pending.push(value),
  });
  const ask = (label: string): PreviewAsk<string> => (signal) => new Promise((resolve, reject) => {
    sent.push({ signal, resolve, reject, label });
  });
  return { queue, ask, answers, errors, pending, sent };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("createPreviewQueue", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends the changes of one short moment together, as the last revision (1)", async () => {
    const { queue, ask, sent, answers, pending } = harness();
    queue.request(1, ask("first"));
    await vi.advanceTimersByTimeAsync(PREVIEW_COALESCE_MS - 50);
    queue.request(2, ask("second"));
    await vi.advanceTimersByTimeAsync(PREVIEW_COALESCE_MS - 1);
    expect(sent).toHaveLength(0);
    expect(queue.isPending()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent.map(({ label }) => label)).toEqual(["second"]);
    sent[0].resolve("preview 2");
    await flush();
    expect(answers).toEqual([{ answer: "preview 2", revision: 2 }]);
    expect(pending).toEqual([true, false]);
    expect(queue.isPending()).toBe(false);
  });

  it("sends at once when asked, without waiting for another change", async () => {
    const { queue, ask, sent } = harness();
    queue.request(1, ask("file read"), { immediate: true });
    expect(sent.map(({ label }) => label)).toEqual(["file read"]);
  });

  it("aborts the request in flight when a newer change comes, and keeps one in flight (2)", async () => {
    const { queue, ask, sent } = harness();
    queue.request(1, ask("first"), { immediate: true });
    queue.request(2, ask("second"));
    expect(sent[0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(PREVIEW_COALESCE_MS);
    expect(sent.map(({ label }) => label)).toEqual(["first", "second"]);
    expect(sent[1].signal.aborted).toBe(false);
  });

  it("never gives back an older answer, even when it arrives after the latest (3)", async () => {
    const { queue, ask, sent, answers, pending } = harness();
    queue.request(1, ask("first"), { immediate: true });
    queue.request(2, ask("second"), { immediate: true });
    sent[1].resolve("preview 2");
    await flush();
    // The server answers the first request all the same, after the second.
    sent[0].resolve("preview 1");
    await flush();
    expect(answers).toEqual([{ answer: "preview 2", revision: 2 }]);
    expect(pending).toEqual([true, false]);
  });

  it("drops an older answer that arrives while the latest is still awaited, and keeps waiting (3, 5)", async () => {
    const { queue, ask, sent, answers } = harness();
    queue.request(1, ask("first"), { immediate: true });
    queue.request(2, ask("second"));
    sent[0].resolve("preview 1");
    await flush();
    expect(answers).toEqual([]);
    expect(queue.isPending()).toBe(true);
    await vi.advanceTimersByTimeAsync(PREVIEW_COALESCE_MS);
    sent[1].resolve("preview 2");
    await flush();
    expect(answers).toEqual([{ answer: "preview 2", revision: 2 }]);
  });

  it("gives back the error of the latest request, and drops that of an older one (4)", async () => {
    const { queue, ask, sent, answers, errors } = harness();
    queue.request(1, ask("first"), { immediate: true });
    queue.request(2, ask("second"), { immediate: true });
    sent[0].reject(new Error("older failed"));
    await flush();
    expect(errors).toEqual([]);
    expect(queue.isPending()).toBe(true);
    const failure = new Error("latest failed");
    sent[1].reject(failure);
    await flush();
    expect(errors).toEqual([{ error: failure, revision: 2 }]);
    expect(answers).toEqual([]);
    expect(queue.isPending()).toBe(false);
  });

  it("gives back a refusal answered by the latest request, as any answer (4)", async () => {
    const { queue, ask, sent, answers } = harness();
    queue.request(3, ask("refused"), { immediate: true });
    sent[0].resolve("refused: format");
    await flush();
    expect(answers).toEqual([{ answer: "refused: format", revision: 3 }]);
  });

  it("treats an ask that throws at once as the latest error (4)", async () => {
    const errors: unknown[] = [];
    const queue = createPreviewQueue<string>({ onAnswer: () => {}, onError: (error) => errors.push(error) });
    queue.request(1, () => { throw new Error("body too large"); }, { immediate: true });
    await flush();
    expect(errors).toHaveLength(1);
    expect(queue.isPending()).toBe(false);
  });

  it("stops waiting on a cancel, aborts what is in flight and gives nothing back afterwards (5)", async () => {
    const { queue, ask, sent, answers, pending } = harness();
    queue.request(1, ask("first"), { immediate: true });
    queue.request(2, ask("second"));
    queue.cancel();
    expect(sent[0].signal.aborted).toBe(true);
    expect(queue.isPending()).toBe(false);
    await vi.advanceTimersByTimeAsync(PREVIEW_COALESCE_MS * 2);
    expect(sent).toHaveLength(1);
    sent[0].resolve("preview 1");
    await flush();
    expect(answers).toEqual([]);
    expect(pending).toEqual([true, false]);
  });

  it("works again after a cancel", async () => {
    const { queue, ask, sent, answers } = harness();
    queue.cancel();
    queue.request(4, ask("after cancel"), { immediate: true });
    sent[0].resolve("preview 4");
    await flush();
    expect(answers).toEqual([{ answer: "preview 4", revision: 4 }]);
  });
});
