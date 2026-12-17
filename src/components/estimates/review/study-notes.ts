import { z } from "zod";
import type { ReviewSession } from "./useBeforeSendReview";

// Private working notes. A mark never resolves a server-side check or changes a quote.
export function studyScope({ owner, projectId, versionId }: ReviewSession) {
  return ["mergeone", "study-v1", owner.tenantId, owner.userId, projectId, versionId].join("/");
}

export const studyDecision = z.strictObject({
  kind: z.enum(["later", "exception"]), note: z.string().max(600), date: z.iso.datetime(),
});

export function readNote<T>(key: string, schema: z.ZodType<T>) {
  try {
    const value = localStorage.getItem(key);
    if (!value) return undefined;
    const parsed = schema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function saveNote(key: string, value?: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
