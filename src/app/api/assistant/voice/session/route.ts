import { z } from "zod";

import { findAssistantVoice, missingVoiceStatus, startAssistantVoice, stopAssistantVoice, updateAssistantVoiceSelection, voiceMember, voiceStartSchema } from "@/lib/assistant/voice-server";
import { VOICE_START_MAX_BYTES, VOICE_UPDATE_MAX_BYTES, voiceSelectionUpdateSchema, type VoiceDisplayEvent } from "@/lib/assistant/voice-contract";
import { ok, toErrorResponse } from "@/lib/http/api-response";
import { readJsonBody } from "@/lib/http/json-body";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const member = await voiceMember(request);
    const input = voiceStartSchema.parse(await readJsonBody(request, { maxBytes: VOICE_START_MAX_BYTES }));
    return ok(await startAssistantVoice(input, member, request.signal), 201);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const member = await voiceMember(request);
    const input = voiceSelectionUpdateSchema.parse(await readJsonBody(request, { maxBytes: VOICE_UPDATE_MAX_BYTES }));
    updateAssistantVoiceSelection(input, member);
    return ok(null);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const member = await voiceMember(request);
    const { id } = z.object({ id: z.uuid() }).strict().parse(await readJsonBody(request, { maxBytes: 256 }));
    return ok(await stopAssistantVoice(id, member));
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function GET(request: Request) {
  try {
    const member = await voiceMember(request);
    const id = z.uuid().parse(new URL(request.url).searchParams.get("id"));
    const active = findAssistantVoice(id, member);
    const finished = active ? null : await missingVoiceStatus(id, member);
    const encoder = new TextEncoder();
    let cleanup = () => {};
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        let ended = false;
        let unsubscribe: (() => void) | undefined;
        const close = () => {
          if (ended) return;
          ended = true;
          unsubscribe?.();
          request.signal.removeEventListener("abort", close);
          try { controller.close(); } catch { /* The consumer may already have canceled. */ }
        };
        const emit = (event: VoiceDisplayEvent) => {
          if (ended) return;
          controller.enqueue(encoder.encode("data: " + JSON.stringify(event) + "\n\n"));
          if (event.type === "ended") close();
        };
        cleanup = close;
        if (request.signal.aborted) { close(); return; }
        request.signal.addEventListener("abort", close, { once: true });
        if (finished) emit({ type: "ended", ...finished });
        else {
          unsubscribe = active?.subscribe(emit);
          if (ended) unsubscribe?.();
        }
      },
      cancel() { cleanup(); },
    }), {
      headers: { "content-type": "text/event-stream", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" },
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
