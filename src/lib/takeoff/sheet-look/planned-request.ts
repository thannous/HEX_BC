import type { ClaudePart, ClaudeRequest } from "@/lib/ai/access/claude-api";
import { boundClaudeRequest, CLAUDE_IMAGE, claudeImageTokens, costOfClaudeUsage } from "@/lib/ai/access/claude-pricing";

/** A request about a sheet, written and priced before anything is drawn: the card's and the check's. Pure. */

/** « 1M tokens is roughly 2.5M Unicode characters »: https://platform.claude.com/docs/en/about-claude/models/overview */
const TOKENS_PER_CHARACTER = 0.4;

/** A part to send, in order. A picture has its size before it is drawn, never a smaller one than its own. */
export type PlannedPart = { type: "text"; text: string } | { type: "image"; width: number; height: number };
export type PlannedRequest = {
  request: Omit<ClaudeRequest, "parts">;
  parts: PlannedPart[];
  /** The most the request can cost, and what it should. */
  boundNanoUsd: number;
  expectedNanoUsd: number;
};

/** What a fact is written as: no text of the plan can close the mark the facts stand in. */
export const writtenFact = (value: unknown, replacer?: (key: string, fact: unknown) => unknown) => JSON.stringify(value, replacer).replaceAll("<", "\\u003c");

/** Each picture under the words that name it. */
export const labelled = (pictures: ReadonlyArray<{ label: string; width: number; height: number }>): PlannedPart[] =>
  pictures.flatMap(({ label, width, height }): PlannedPart[] => [{ type: "text", text: label }, { type: "image", width, height }]);

const textTokens = (text: string) => Math.ceil(text.length * TOKENS_PER_CHARACTER);

export function pricedRequest(request: PlannedRequest["request"], parts: PlannedPart[], expectedOutput: number): PlannedRequest {
  const input = parts.reduce((sum, part) => sum + (part.type === "text" ? textTokens(part.text) : claudeImageTokens(part)),
    textTokens(request.system) + textTokens(JSON.stringify(request.schema)));
  return { request, parts,
    boundNanoUsd: boundClaudeRequest({ ...request, parts: parts.map((part) => (part.type === "text" ? part : { ...part, mimeType: "image/png", data: "" })) }),
    expectedNanoUsd: costOfClaudeUsage({ input, cacheRead: 0, cacheWrite: 0, output: expectedOutput, region: null }) };
}

/** The parts with their pictures, drawn in their order; null when one is missing or heavier than Claude takes. */
export function filledParts(parts: readonly PlannedPart[], drawn: ReadonlyArray<Omit<Extract<ClaudePart, { type: "image" }>, "type"> | null>): ClaudePart[] | null {
  const pictures = [...drawn], filled: ClaudePart[] = [];
  for (const part of parts) {
    if (part.type === "text") {
      filled.push(part);
      continue;
    }
    const picture = pictures.shift();
    if (!picture || picture.data.length > CLAUDE_IMAGE.maxBase64) return null;
    const { mimeType, data, width, height } = picture;
    filled.push({ type: "image", mimeType, data, width, height });
  }
  return filled;
}
