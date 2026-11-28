import { z } from "zod";

import { startAssistantVoice, stopAssistantVoice, voiceMember, voiceStartSchema } from "@/lib/assistant/voice-server";
import { ok, toErrorResponse } from "@/lib/http/api-response";
import { readJsonBody } from "@/lib/http/json-body";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const member = await voiceMember(request);
    const input = voiceStartSchema.parse(await readJsonBody(request, { maxBytes: 128 * 1024 }));
    return ok(await startAssistantVoice(input, member, request.signal), 201);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const member = await voiceMember(request);
    const { id } = z.object({ id: z.uuid() }).strict().parse(await readJsonBody(request, { maxBytes: 256 }));
    await stopAssistantVoice(id, member);
    return ok(null);
  } catch (error) {
    return toErrorResponse(error);
  }
}
