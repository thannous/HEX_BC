import { notFound } from "@/lib/http/api-error";

/**
 * The code of a conversation that is not there for the member: deleted, or never theirs. Both answer the same, so that
 * another member's or company's conversation reads as a missing one. The browser tells it apart from any other missing
 * thing (the assistant switched off, an archived affaire, an estimate no longer found) by this code, never by the status.
 */
export const ASSISTANT_THREAD_NOT_FOUND = "ASSISTANT_THREAD_NOT_FOUND";

export function assistantThreadNotFound() {
  return notFound("Conversation introuvable.", undefined, ASSISTANT_THREAD_NOT_FOUND);
}
