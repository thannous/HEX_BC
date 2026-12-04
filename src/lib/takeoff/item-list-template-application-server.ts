import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { ApiError, conflict, internalError, notFound } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

import {
  itemListGestureDigest, readOrReceipt, readStoredItemList, recordItemListRevision, recordedByIntent, requireListWriter,
} from "./item-list-server";
import { hasUsableDpgf, readItemListDpgfGeneration, resolveDpgfItemListSource } from "./item-list-sources-server";
import { reviewItemListTemplate } from "./item-list-template-application";
import { itemListTemplateChoiceSchema, type ItemListTemplateChoice, type ItemListTemplatePreview } from "./item-list-template-contracts";
import { itemTemplateFromDefinition } from "./item-template";
import { readPublishedItemTemplate } from "./item-template-server";
import { readPersonalItemTemplate } from "./personal-item-template-server";
import { digestPosteFacts, type PosteListScope } from "./poste-list";

const reviewSchema = z.object({
  source: itemListTemplateChoiceSchema,
  expectedRevision: z.number().int().nonnegative(),
  dpgfGeneration: z.string().uuid(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

type Review = z.infer<typeof reviewSchema>;

function staleReview() {
  return conflict("La liste ou le gabarit a changé. Générez un nouvel aperçu.", undefined, "TAKEOFF_ITEM_LIST_TEMPLATE_REVIEW_STALE");
}

async function requireApplicationContext(projectId: string) {
  const { context, project } = await requireAffaireAccess(projectId, "read");
  const scope = { tenantId: context.tenantId, projectId: project.id };
  const service = createServiceRoleClient();
  await requireListWriter(service, scope, context.userId);
  return { context, scope, service };
}

type ApplicationContext = Awaited<ReturnType<typeof requireApplicationContext>>;

function reviewMac(scope: PosteListScope, actor: string, payload: string) {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw internalError("La vérification de l’aperçu du gabarit est indisponible.");
  return createHmac("sha256", secret).update("takeoff-item-list-template-review-v1:")
    .update(JSON.stringify([scope.tenantId, scope.projectId, actor, payload])).digest();
}

function sealReview(review: Review, scope: PosteListScope, actor: string) {
  const payload = Buffer.from(JSON.stringify(review)).toString("base64url");
  return `${payload}.${reviewMac(scope, actor, payload).toString("hex")}`;
}

function openReview(token: string, scope: PosteListScope, actor: string): Review {
  const [payload, mac, extra] = token.split(".");
  if (!payload || !mac || extra !== undefined || !/^[a-f0-9]{64}$/.test(mac)
    || !timingSafeEqual(reviewMac(scope, actor, payload), Buffer.from(mac, "hex"))) throw staleReview();
  try {
    return reviewSchema.parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
  } catch {
    throw staleReview();
  }
}

async function readSelectedTemplate({ context, scope, service }: ApplicationContext, source: ItemListTemplateChoice) {
  if (source.kind === "company") {
    const { template, key, version, publicationId, definition } = await readPublishedItemTemplate(service, scope.tenantId, source.template_key);
    if (version !== source.template_revision) throw staleReview();
    return {
      template,
      application: { kind: "company" as const, key, version, publicationId },
      sources: { kind: "template", templateScope: "company", templateKey: key, publicationId, title: definition.title, version, fallback: true },
    };
  }
  const personal = await readPersonalItemTemplate(context, source.template_id);
  if (!personal) throw notFound("Gabarit personnel introuvable.", undefined, "TAKEOFF_PERSONAL_ITEM_TEMPLATE_NOT_FOUND");
  if (personal.revision !== source.template_revision) throw staleReview();
  // This key names a source within the affaire and never reveals the private template's ID.
  const key = `perso-${digestPosteFacts(["takeoff-affaire-personal-template-v1", scope.tenantId, scope.projectId, personal.id]).slice(0, 40)}`;
  const version = personal.revision;
  return {
    template: itemTemplateFromDefinition({ key, version, publicationId: null, definition: personal.definition }),
    application: { kind: "personal" as const, id: personal.id, version },
    sources: { kind: "template", templateScope: "personal", title: personal.definition.title, version, fallback: true },
  };
}

async function evaluateApplication(auth: ApplicationContext, source: ItemListTemplateChoice, reviewed?: Review) {
  const { scope, service } = auth;
  const [stored, dpgfGeneration, selected] = await Promise.all([
    readStoredItemList(service, scope),
    readItemListDpgfGeneration(scope, service),
    readSelectedTemplate(auth, source),
  ]);
  const expectedRevision = stored?.row.revision ?? 0;
  if (reviewed && expectedRevision !== reviewed.expectedRevision) throw staleReview();
  if (reviewed && dpgfGeneration !== reviewed.dpgfGeneration) {
    throw conflict("La DPGF de l’affaire a changé. Générez un nouvel aperçu.", undefined, "TAKEOFF_ITEM_LIST_DPGF_CHANGED");
  }
  if (hasUsableDpgf(await resolveDpgfItemListSource(scope, service))) {
    throw conflict("Une DPGF exploitable fournit la liste des postes. Rechargez la liste des postes de l’affaire.",
      undefined, "TAKEOFF_ITEM_LIST_DPGF_AVAILABLE");
  }
  const candidate = reviewItemListTemplate(scope, stored?.revision ?? null, selected.template, stored?.registeredSources);
  // Bind the effect and the exact source publication, including a review whose postes are all retained.
  const digest = digestPosteFacts([selected.sources, candidate.revision.digest, candidate.sections]);
  if (reviewed && digest !== reviewed.digest) throw staleReview();
  return { candidate, selected, proof: { source, expectedRevision, dpgfGeneration, digest } };
}

export async function previewItemListTemplate(projectId: string, source: ItemListTemplateChoice): Promise<ItemListTemplatePreview> {
  const auth = await requireApplicationContext(projectId);
  const { candidate, selected, proof } = await evaluateApplication(auth, source);
  return {
    kind: "preview",
    review_token: sealReview(proof, auth.scope, auth.context.userId),
    expected_revision: proof.expectedRevision,
    source: { kind: source.kind, title: selected.template.title, version: selected.template.version },
    retained_count: candidate.retained_count,
    sections: candidate.sections,
  };
}

export async function confirmItemListTemplate(projectId: string, input: { reviewToken: string; intentKey: string }) {
  const auth = await requireApplicationContext(projectId);
  const { context, scope, service } = auth;
  const reviewed = openReview(input.reviewToken, scope, context.userId);
  const gestureSha256 = itemListGestureDigest({ kind: "apply_template", reviewToken: input.reviewToken });
  const replay = () => recordedByIntent(service, scope, input.intentKey, gestureSha256);
  const earlier = await replay();
  if (earlier) return earlier;

  const read = await readOrReceipt(async () => {
    try {
      const { candidate, selected, proof } = await evaluateApplication(auth, reviewed.source, reviewed);
      return await recordItemListRevision(service, {
        scope, actor: context.userId, expectedRevision: proof.expectedRevision, intentKey: input.intentKey, gestureSha256,
        cause: proof.expectedRevision === 0 ? "initial" : "proposal", sources: selected.sources, revision: candidate.revision,
        continuities: candidate.continuities,
        templateApplication: { ...selected.application, dpgfGeneration: proof.dpgfGeneration },
      });
    } catch (error) {
      // The author already had this source in a valid review. A vanished source makes that review stale.
      if (error instanceof ApiError && error.code === "TAKEOFF_PERSONAL_ITEM_TEMPLATE_NOT_FOUND") throw staleReview();
      throw error;
    }
  }, replay);
  return read.receipt ?? read.value;
}
