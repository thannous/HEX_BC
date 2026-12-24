import { ApiKeyError } from "@/lib/ai/access/api-key-errors";
import { claudeKeyAccess } from "@/lib/ai/access/claude-api";
import { claudeKeyOpen, claudeKeyView, type ClaudeKeyView } from "@/lib/ai/access/claude-key-offer";
import { claudeKeySaveRequestSchema } from "@/lib/ai/access/contracts";
import { apiKeyOk, apiKeyRouteError, readJsonBody, requireApiKeyOwner } from "@/lib/ai/access/route-boundary";
import { badRequest } from "@/lib/http/api-response";

const notOpen = () => new ApiKeyError("AI_KEY_CLAUDE_OFF", { provider: "claude" });

/** « Mon profil › Clé API Claude »: the masked state, read without decrypting the key. */
export async function GET(request: Request) {
  try {
    const view = await claudeKeyView(await requireApiKeyOwner(request, { write: false }));
    if (!view) throw notOpen();
    return apiKeyOk(view);
  } catch (error) {
    return apiKeyRouteError(error);
  }
}

/** « Vérifier et enregistrer » and « Remplacer »: the candidate is checked with Claude, for free, before it replaces anything. */
export async function PUT(request: Request) {
  try {
    const owner = await requireApiKeyOwner(request, { write: true, json: true, keyInBody: true });
    if (!await claudeKeyOpen(owner.tenantId)) throw notOpen();
    const parsed = claudeKeySaveRequestSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) throw badRequest("Demande invalide.", undefined, "AI_KEY_BODY");
    return apiKeyOk(await claudeKeyAccess().save(owner, parsed.data));
  } catch (error) {
    return apiKeyRouteError(error);
  }
}

/** « Retirer »: also once closed, for a key still saved. Revoking it at Claude stays the member's step. */
export async function DELETE(request: Request) {
  try {
    const owner = await requireApiKeyOwner(request, { write: true, json: false });
    const view = await claudeKeyView(owner);
    if (!view) throw notOpen();
    const state = await claudeKeyAccess().remove(owner);
    return apiKeyOk<ClaudeKeyView>(view.closed ? { ...state, closed: true } : state);
  } catch (error) {
    return apiKeyRouteError(error);
  }
}
