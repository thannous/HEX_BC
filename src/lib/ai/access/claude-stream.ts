import { z } from "zod";

import type { ClaudeUsage } from "@/lib/ai/access/claude-pricing";

// Reads the event stream of one Claude answer. Pure: the time, the size and the network are the caller's (claude-api.ts).
// https://platform.claude.com/docs/en/build-with-claude/streaming

export type ClaudeStreamAnswer = { model: string; text: string; stopReason: string | null; usage: ClaudeUsage };

const tokens = z.number().int().nonnegative().nullish();
const usageSchema = z.object({
  input_tokens: tokens, cache_read_input_tokens: tokens, cache_creation_input_tokens: tokens, output_tokens: tokens,
  inference_geo: z.string().nullish(),
}).nullish();
const messageStart = z.object({ message: z.object({ model: z.string(), usage: usageSchema }) });
const blockDelta = z.object({ delta: z.object({ type: z.string(), text: z.string().optional() }) });
const messageDelta = z.object({ delta: z.object({ stop_reason: z.string().nullish() }), usage: usageSchema });

/** The answer, once whole. Throws when the stream is cut, broken or in error: what it cost is then unknown. */
export async function readClaudeStream(chunks: AsyncIterable<Uint8Array>): Promise<ClaudeStreamAnswer> {
  // A chunk may end inside a character or a line: the decoder and `pending` keep the rest for the next one.
  const decoder = new TextDecoder();
  let pending = "";
  let model: string | null = null;
  let text = "";
  let stopReason: string | null = null;
  let reported: NonNullable<z.infer<typeof usageSchema>> = {};
  /** The first event counts one token of an answer still to come: only an end of message gives the total. */
  let output: number | null = null;

  const report = (usage: z.infer<typeof usageSchema>) => {
    // Each report is cumulative, and says only part of the fields.
    reported = { ...reported, ...Object.fromEntries(Object.entries(usage ?? {}).filter(([, value]) => value != null)) };
  };

  for await (const chunk of chunks) {
    pending = (pending + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, "\n");
    for (let end = pending.indexOf("\n\n"); end !== -1; end = pending.indexOf("\n\n")) {
      const data = pending.slice(0, end).split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5)).join("\n");
      pending = pending.slice(end + 2);
      if (!data) continue;
      const event = JSON.parse(data) as { type?: unknown } | null;
      switch (event?.type) {
        case "message_start": {
          const { message } = messageStart.parse(event);
          model = message.model;
          report(message.usage);
          break;
        }
        case "content_block_delta": {
          const { delta } = blockDelta.parse(event);
          if (delta.type === "text_delta") text += delta.text ?? "";
          break;
        }
        case "message_delta": {
          const { delta, usage } = messageDelta.parse(event);
          stopReason = delta.stop_reason ?? stopReason;
          output = usage?.output_tokens ?? output;
          report(usage);
          break;
        }
        case "message_stop":
          if (model === null || output === null || reported.input_tokens == null) throw new Error("Claude stream without its usage");
          return { model, text, stopReason, usage: { input: reported.input_tokens, output, cacheRead: reported.cache_read_input_tokens ?? 0,
            cacheWrite: reported.cache_creation_input_tokens ?? 0, region: reported.inference_geo ?? null } };
        case "error":
          throw new Error("Claude stream in error");
        // « ping », the borders of a block, and the kinds still to come.
      }
    }
  }
  throw new Error("Claude stream cut");
}
