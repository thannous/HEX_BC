import { z } from "zod";

import { runAssistantVoiceTool, voiceMember } from "@/lib/assistant/voice-server";
import { ok, toErrorResponse } from "@/lib/http/api-response";
import { readJsonBody } from "@/lib/http/json-body";

export const runtime = "nodejs";

const call = z.object({
  id: z.uuid(), name: z.string().min(1).max(128), arguments: z.string().max(8192),
}).strict();

export async function POST(request: Request) {
  try {
    const member = await voiceMember(request);
    const input = call.parse(await readJsonBody(request, { maxBytes: 16 * 1024 }));
    return ok(await runAssistantVoiceTool(input.id, input.name, input.arguments, member, request.signal));
  } catch (error) {
    return toErrorResponse(error);
  }
}
