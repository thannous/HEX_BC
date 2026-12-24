import { describe, expect, it } from "vitest";

import { readClaudeStream } from "@/lib/ai/access/claude-stream";

// The event stream of an answer. Failure modes:
// - a letter or an event lost where the network cuts it;
// - a stream cut before its end taken for an answer, or its first token count for the bill;
// - an event the provider adds later that breaks the reading.

const MODEL = "modele-de-test";
const line = (event: Record<string, unknown>, end = "\n") => `event: ${String(event.type)}${end}data: ${JSON.stringify(event)}${end}${end}`;
const start = { type: "message_start", message: { model: MODEL, content: [], usage: { input_tokens: 1_200, cache_read_input_tokens: 7, output_tokens: 1 } } };
const text = (value: string) => ({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: value } });
const end = (usage: Record<string, unknown> | undefined = { output_tokens: 340 }, stopReason: string | null = "end_turn") =>
  ({ type: "message_delta", delta: { stop_reason: stopReason }, usage });
const stop = { type: "message_stop" };

async function* chunks(bytes: Uint8Array, size: number) {
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}
const read = (events: Array<Record<string, unknown>>, options: { size?: number; end?: string } = {}) =>
  readClaudeStream(chunks(new TextEncoder().encode(events.map((event) => line(event, options.end)).join("")), options.size ?? 65_536));

describe("readClaudeStream", () => {
  const events = [start, { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "c2lnbmF0dXJl" } },
    { type: "content_block_stop", index: 0 }, { type: "ping" }, text("{\"réseau\":"), { type: "une_nouveaute", delta: 42 }, text("\"évacuation Ø 100\"}"), end(), stop];
  const answer = { model: MODEL, text: "{\"réseau\":\"évacuation Ø 100\"}", stopReason: "end_turn",
    usage: { input: 1_200, cacheRead: 7, cacheWrite: 0, output: 340, region: null } };

  it.each([1, 2, 3, 7, 65_536])("reads the same answer in chunks of %i bytes, cut inside a letter or a line", async (size) => {
    expect(await read(events, { size })).toEqual(answer);
    expect(await read(events, { size, end: "\r\n" })).toEqual(answer);
  });

  it("keeps the last count of each kind of token, and the region", async () => {
    const later = await read([start, text("{}"), end({ output_tokens: 20 }, null), end({ input_tokens: 1_300, cache_creation_input_tokens: 5,
      cache_read_input_tokens: null, output_tokens: 90, inference_geo: "us" }), stop]);
    expect(later.usage).toEqual({ input: 1_300, cacheRead: 7, cacheWrite: 5, output: 90, region: "us" });
    expect(later.stopReason).toBe("end_turn");
  });

  it("passes over what carries no event, and joins data written on several lines", async () => {
    const [first, last] = [JSON.stringify(start), JSON.stringify(end())];
    const noisy = `: comment {"type":"error"}\n\ndata:${first}\n\ndata:\n\ndata: null\n\nid: 7\nretry: 10\n\n${line(text("{}"))}`
      + `data: ${last.slice(0, -1)}\ndata: }\n\n${line(end({ output_tokens: 341 }, null))}${line(stop)}`;
    expect(await readClaudeStream(chunks(new TextEncoder().encode(noisy), 65_536)))
      .toMatchObject({ text: "{}", stopReason: "end_turn", usage: { input: 1_200, output: 341 } });
  });

  it("does not wait for the connection to close once the message has stopped", async () => {
    async function* endless() {
      yield new TextEncoder().encode([start, text("{}"), end(), stop].map((event) => line(event)).join(""));
      await new Promise(() => undefined);
    }
    expect((await readClaudeStream(endless())).text).toBe("{}");
  });

  it.each([
    ["cut before its end", [start, text("{}"), end()]],
    ["empty", []],
    ["in error", [start, text("{"), { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, end(), stop]],
    ["without its final count", [start, text("{}"), { type: "message_delta", delta: { stop_reason: "end_turn" } }, stop]],
    ["without its input count", [{ type: "message_start", message: { model: MODEL } }, end(), stop]],
  ])("refuses a stream %s", async (_name, broken) => {
    await expect(read(broken)).rejects.toThrow();
  });
});
