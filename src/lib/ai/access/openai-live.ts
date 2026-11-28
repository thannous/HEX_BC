import "server-only";

import { z } from "zod";

import { containsCredential } from "@/lib/observability/redaction";

const LIVE_URL = "https://api.openai.com/v1/live/sessions";
const sessionId = z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/);
const sessionReply = z.object({
  session: z.object({ id: sessionId }),
  transport: z.object({ type: z.literal("webrtc"), sdp: z.string().startsWith("v=0").max(64_000) }),
});

export class OpenAiLiveError extends Error {
  constructor(readonly status?: number) {
    super("OpenAI Live session failed.");
  }
}

/** The returned handle can end this one session without exposing its bearer. */
export async function createOpenAiLiveSession(
  bearer: string, session: Record<string, unknown>, sdp: string,
  fetcher: (input: string, init: RequestInit) => Promise<Response> = fetch,
) {
  const post = (url: string, timeout: number, body?: string) => fetcher(url, {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, ...(body ? { "content-type": "application/json" } : {}) },
    body,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
  });
  try {
    const response = await post(LIVE_URL, 15_000, JSON.stringify({ session, transport: { type: "webrtc", sdp } }));
    if (response.status !== 201) {
      await response.body?.cancel().catch(() => undefined);
      throw new OpenAiLiveError(response.status);
    }
    const body: unknown = await response.json();
    const id = sessionReply.shape.session.safeParse((body as { session?: unknown } | null)?.session);
    const hangup = async () => {
      if (!id.success) return;
      try {
        const reply = await post(`${LIVE_URL}/${encodeURIComponent(id.data.id)}/hangup`, 5_000);
        await reply.body?.cancel();
      } catch { /* Transport closure and the provider's own expiry also end the session. */ }
    };
    const parsed = sessionReply.safeParse(body);
    if (!parsed.success || [parsed.data.session.id, parsed.data.transport.sdp].some(
      (value) => value.includes(bearer) || containsCredential(value),
    )) {
      await hangup();
      throw new OpenAiLiveError();
    }
    return { sessionId: parsed.data.session.id, sdp: parsed.data.transport.sdp, hangup };
  } catch (error) {
    if (error instanceof OpenAiLiveError) throw error;
    throw new OpenAiLiveError();
  }
}
