import "server-only";

import { z } from "zod";

import { containsCredential } from "@/lib/observability/redaction";

const LIVE_URL = "https://api.openai.com/v1/live/sessions";
const SIDEBAND_URL = "wss://api.openai.com/v1/live/sessions";
const sessionId = z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/);
const sessionReply = z.object({
  session: z.object({ id: sessionId, expires_at: z.number().int().positive().optional() }),
  transport: z.object({ type: z.literal("webrtc"), sdp: z.string().startsWith("v=0").max(64_000) }),
});

export type LiveEvent = Record<string, unknown>;
export type LiveSideband = { send(event: LiveEvent): void; close(): void };
type SidebandHandlers = { event(event: LiveEvent): void; disconnect(): void };
type NodeWebSocket = new (url: string, options: { headers: Record<string, string> }) => WebSocket;

export class OpenAiLiveError extends Error {
  constructor(readonly status?: number) {
    super("OpenAI Live session failed.");
  }

  get rejected() {
    return this.status !== undefined && [400, 401, 403, 404, 422, 429].includes(this.status);
  }
}

export function attachLiveSideband(bearer: string, id: string, handlers: SidebandHandlers,
  Socket: NodeWebSocket = WebSocket as unknown as NodeWebSocket,
): Promise<LiveSideband> {
  return new Promise((resolve, reject) => {
    // Node 26's Undici WebSocket accepts upgrade headers through WebSocketInit.
    const socket = new Socket(`${SIDEBAND_URL}/${encodeURIComponent(id)}/attach`, {
      headers: { Authorization: `Bearer ${bearer}` },
    });
    let opened = false;
    let intentional = false;
    const timeout = setTimeout(failed, 8_000);
    timeout.unref();

    function failed() {
      clearTimeout(timeout);
      if (intentional) return;
      intentional = true;
      socket.close();
      if (opened) handlers.disconnect();
      else reject(new OpenAiLiveError());
    }
    socket.addEventListener("error", failed);
    socket.addEventListener("close", failed);
    socket.addEventListener("open", () => {
      if (intentional) return;
      clearTimeout(timeout);
      opened = true;
      resolve({
        send(event) {
          if (socket.readyState !== WebSocket.OPEN) throw new OpenAiLiveError();
          socket.send(JSON.stringify(event));
        },
        close() {
          intentional = true;
          socket.close();
        },
      });
    });
    socket.addEventListener("message", ({ data }) => {
      if (intentional || typeof data !== "string" || data.length > 256 * 1024) return;
      let event: unknown;
      try { event = JSON.parse(data); } catch { return; }
      if (event && typeof event === "object" && "type" in event && typeof event.type === "string"
          && !["session.input_audio.append", "session.output_audio.delta"].includes(event.type)) {
        handlers.event(event as LiveEvent);
      }
    });
  });
}

/** Creates a session. Only the returned server-side attachment closure retains the bearer. */
export async function createOpenAiLiveSession(
  bearer: string, session: Record<string, unknown>, sdp: string,
  fetcher: (input: string, init: RequestInit) => Promise<Response> = fetch,
) {
  try {
    const response = await fetcher(LIVE_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify({ session, transport: { type: "webrtc", sdp } }),
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    if (response.status !== 201) {
      await response.body?.cancel().catch(() => undefined);
      throw new OpenAiLiveError(response.status);
    }
    const body: unknown = await response.json();
    const created = sessionReply.shape.session.safeParse((body as { session?: unknown } | null)?.session);
    if (!created.success || created.data.id.includes(bearer) || containsCredential(created.data.id)) throw new OpenAiLiveError();
    const parsed = sessionReply.shape.transport.safeParse((body as { transport?: unknown }).transport);
    const sdpAnswer = parsed.success && !parsed.data.sdp.includes(bearer) && !containsCredential(parsed.data.sdp)
      ? parsed.data.sdp : null;
    return {
      sessionId: created.data.id,
      sdp: sdpAnswer,
      expiresAt: created.data.expires_at ? created.data.expires_at * 1000 : null,
      attach: (handlers: SidebandHandlers) => attachLiveSideband(bearer, created.data.id, handlers),
    };
  } catch (error) {
    if (error instanceof OpenAiLiveError) throw error;
    throw new OpenAiLiveError();
  }
}
