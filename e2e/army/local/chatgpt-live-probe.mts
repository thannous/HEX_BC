import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

export const liveProbePath = path.resolve(".private/chatgpt-local-live-probe.json");

export async function readChatGptLiveProbe(file = liveProbePath, minimumValidityMs = 1) {
  const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw new Error("Cannot read live probe configuration.");
  });
  if (text === null) return null;

  // The transport preloads in every Next worker. Load the app schema only for an opted-in probe.
  const { chatGptPreferencesSchema } = await import("../../../src/lib/ai/chatgpt-model-preferences.ts");
  const schema = z.strictObject({
    model: chatGptPreferencesSchema.shape.model,
    reasoningEffort: chatGptPreferencesSchema.shape.reasoningEffort.optional(),
    accessToken: z.string().regex(/^\S+$/),
    expiresAt: z.int().min(Date.now() + minimumValidityMs),
  });
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    // Neither JSON syntax errors nor schema issues are safe to print.
    throw new Error("Invalid live probe configuration.");
  }
}

export type ChatGptLiveProbe = NonNullable<Awaited<ReturnType<typeof readChatGptLiveProbe>>>;
