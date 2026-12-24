import { intakeDpgfActionSchema } from "@/lib/imports/pdf-zone-contract";
import { findCommandSchema, findReceiptSchema, findsViewSchema } from "@/lib/takeoff/unlisted-finds";
import { AFFAIRE_ANALYSIS_PROGRESS_PATH, analysisProgressCursorSchema, analysisProgressResponseSchema } from "@/lib/affaires/analysis-progress-contract";
import { affaireLinkedDpgfSourceResponseSchema } from "@/lib/estimates/linked-dpgf-contracts";
import {
  itemListAcceptRequestSchema,
  itemListAddRequestSchema,
  itemListRecordedSchema,
  itemListTemplateRequestSchema,
  itemListTemplateResultSchema,
  itemTemplateDiscardRequestSchema,
  itemTemplatePublishRequestSchema,
  itemTemplateSaveRequestSchema,
} from "@/lib/takeoff/item-list-contracts";
import { z, type ZodTypeAny } from "zod";
import { ifcChoiceSchema, saveIfcChoiceSchema } from "@/lib/cad/ifc-selection";
import { driveIdSchema,driveRequestSchema,driveConnectionRequestSchema,driveConnectionStateSchema,drivePurposeSchema } from "@/lib/affaires/google-drive/contracts";
import { purchaseOrderItemsResponseSchema } from "@/lib/purchase-orders/schemas";
import { createSupplyTypeSchema } from "@/lib/catalogue/supply-types";
import { catalogueImportContracts } from "@/lib/openapi/route-contracts-catalogue-import";
import { affaireHubContracts } from "@/lib/openapi/route-contracts-affaire-hub";

import {
  deliverySiteActionSchema,
  productActionSchema,
  supplierActionSchema,
} from "@/lib/catalogue/directory-schemas";
import {
  catalogueActionSchema,
  indicesActionSchema,
} from "@/lib/catalogue/schemas";
import {
  createMarginTierSchema,
  updateMarginTierSchema,
} from "@/lib/estimates/schemas";
import { mappingsActionSchema } from "@/lib/mappings/schemas";
import {
  createMembershipSchema,
  tenantRoleSchema,
  updateMembershipSchema,
} from "@/lib/memberships/schemas";
import type {
  OpenApiContentType,
  OpenApiHttpMethod,
  OpenApiOperationDefinition,
  OpenApiParameterDefinition,
  OpenApiRequestBodyDefinition,
  OpenApiResponseDefinition,
  OpenApiSchemaDefinition,
} from "@/lib/openapi/registry";
import { DATE_ONLY_PATTERN } from "@/lib/date-only";
import { jsonResponse, successResponseSchemaDefinition } from "@/lib/openapi/registry-helpers";

export const routeContractUuidSchema = z.string().uuid();
const uuidSchema = routeContractUuidSchema;
const dateOnlySchema = z.string().regex(DATE_ONLY_PATTERN);
const jsonRecordSchema = z.record(z.string(), z.unknown());

const orderLookupOutputSchema = z.object({ id: uuidSchema, name: z.string() });
const orderRelationOutputSchema = z.union([orderLookupOutputSchema, z.array(orderLookupOutputSchema)]).nullable();
const ordersDirectoryOutputSchema = z.object({ ok: z.literal(true), data: z.union([
  z.object({
    items: z.array(z.object({
      id: uuidSchema, reference: z.string(), created_at: z.string(),
      status: z.enum(["draft", "sent", "confirmed", "received", "canceled"]),
      expected_delivery_date: z.string().nullable(), edit_revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      total_ht_cents: z.number().int(), total_tax_cents: z.number().int(), total_ttc_cents: z.number().int(),
      suppliers: orderRelationOutputSchema, delivery_sites: orderRelationOutputSchema,
      // TI-691: how an order made from a material request is delivered, and its affaire (null otherwise).
      delivery_mode: z.enum(["site", "office", "counter"]).nullable(), project: orderRelationOutputSchema,
      devis_count: z.number().int(), has_devis: z.enum(["with", "without"]),
    })),
    suppliers: z.array(orderLookupOutputSchema).optional(), delivery_sites: z.array(orderLookupOutputSchema).optional(),
    totalOrders: z.number().int().nonnegative().optional(),
    pagination: z.object({ page: z.number().int().positive(), size: z.number().int().positive(), totalItems: z.number().int().nonnegative(), totalPages: z.number().int().positive() }).optional(),
  }),
  z.object({ suppliers: z.array(orderLookupOutputSchema), delivery_sites: z.array(orderLookupOutputSchema), totalOrders: z.number().int().nonnegative() }),
  purchaseOrderItemsResponseSchema.extend({ selection_count: z.number().int().nonnegative().optional() }),
]) });


export const genericOkResponseDefinition: OpenApiSchemaDefinition = {
  schemaName: "ApiGenericSuccessResponse",
  schema: z.object({ ok: z.literal(true), data: z.unknown() }),
  io: "output",
};
const genericJsonResponseDefinition: OpenApiSchemaDefinition = {
  schemaName: "ApiGenericJsonResponse",
  schema: z.unknown(),
  io: "output",
};
const genericErrorResponseDefinition: OpenApiSchemaDefinition = {
  schemaName: "ApiGenericErrorResponse",
  schema: z.unknown(),
  io: "output",
};
export const csvResponseDefinition: OpenApiSchemaDefinition = {
  schemaName: "CsvTextResponse",
  schema: z.string(),
  io: "output",
};

type ParameterContract = {
  name: string;
  schema: ZodTypeAny;
  description: string;
  required?: boolean;
};

type BodyContract = {
  schema: ZodTypeAny;
  description: string;
  contentType?: "application/json" | "multipart/form-data";
  required?: boolean;
  alternates?: Array<{
    schema: ZodTypeAny;
    contentType: "application/json" | "multipart/form-data";
  }>;
};

export type MultiContentRequestBodyDefinition = OpenApiRequestBodyDefinition & {
  additionalContents?: Array<{
    contentType: "application/json" | "multipart/form-data";
    schema: OpenApiSchemaDefinition;
  }>;
};

type SuccessContract = {
  status: string;
  description: string;
  contentType?: OpenApiContentType;
  rawJson?: boolean;
  schema?: OpenApiSchemaDefinition;
  contents?: Array<{
    contentType: OpenApiContentType;
    schema?: OpenApiSchemaDefinition;
  }>;
};

export type RouteContract = {
  id: string;
  method: OpenApiHttpMethod;
  path: string;
  summary: string;
  description: string;
  tags: string[];
  pathParameters?: ParameterContract[];
  queryParameters?: ParameterContract[];
  headerParameters?: ParameterContract[];
  body?: BodyContract;
  success?: SuccessContract[];
  rawErrors?: boolean;
  extraErrors?: Array<{ status: string; description: string }>;
};

function contractName(id: string, suffix: string): string {
  return `${id.replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join("")}${suffix}`;
}

function toParameter(
  id: string,
  location: "path" | "query" | "header",
  input: ParameterContract
): OpenApiParameterDefinition {
  return {
    in: location,
    name: input.name,
    description: input.description,
    required: location === "path" ? true : input.required ?? false,
    schemaName: contractName(
      id,
      `${contractName(input.name, "")}Parameter`
    ),
    schema: input.schema,
    io: "input",
  };
}

function toRequestBody(
  id: string,
  input: BodyContract
): MultiContentRequestBodyDefinition {
  return {
    schemaName: contractName(id, "Request"),
    schema: input.schema,
    io: "input",
    contentType: input.contentType ?? "application/json",
    required: input.required ?? true,
    description: input.description,
    additionalContents: input.alternates?.map((alternate, index) => ({
      contentType: alternate.contentType,
      schema: {
        schemaName: contractName(id, `AlternateRequest${index + 1}`),
        schema: alternate.schema,
        io: "input",
      },
    })),
  };
}

export function buildOpenApiRouteOperation(
  input: RouteContract
): OpenApiOperationDefinition {
  const responses: Record<string, OpenApiResponseDefinition> = {};
  (input.success ?? [
    { status: "200", description: "Operation executee avec succes." },
  ]).forEach((success) => {
    const contentType = success.contentType ?? "application/json";
    responses[success.status] = {
      description: success.description,
      contents:
        success.contents ??
        [
          {
            contentType,
            schema:
              success.schema ??
              (contentType === "application/json"
                ? success.rawJson
                  ? genericJsonResponseDefinition
                  : genericOkResponseDefinition
                : undefined),
          },
        ],
    };
  });
  if (input.rawErrors) {
    ["400", "401", "403", "404", "409", "500"].forEach((status) => {
      responses[status] = jsonResponse(
        "Erreur retournee par la route.",
        genericErrorResponseDefinition
      );
    });
  }
  input.extraErrors?.forEach((error) => {
    responses[error.status] = jsonResponse(
      error.description,
      genericErrorResponseDefinition
    );
  });

  return {
    method: input.method,
    path: input.path,
    summary: input.summary,
    description: input.description,
    tags: input.tags,
    parameters: [
      ...(input.pathParameters ?? []).map((parameter) =>
        toParameter(input.id, "path", parameter)
      ),
      ...(input.queryParameters ?? []).map((parameter) =>
        toParameter(input.id, "query", parameter)
      ),
      ...(input.headerParameters ?? []).map((parameter) =>
        toParameter(input.id, "header", parameter)
      ),
    ],
    requestBody: input.body ? toRequestBody(input.id, input.body) : undefined,
    responses,
  };
}

const projectIdParameter: ParameterContract = {
  name: "projectId",
  schema: uuidSchema,
  description: "Identifiant UUID de l'affaire.",
};
/** Jeton de concurrence exact de la version (updated_at), obligatoire pour une écriture. */
export const ifMatchRequiredHeaderParameter: ParameterContract = {
  name: "if-match",
  schema: z.string().trim().min(1, "Jeton de concurrence invalide."),
  description: "Jeton de concurrence obligatoire (updated_at).",
  required: true,
};
/** Page d'édition qui tient le bail du brouillon. */
export const draftLockSessionHeaderParameter: ParameterContract = {
  name: "x-estimate-draft-lock-session-id",
  schema: uuidSchema,
  description: "Identifiant UUID stable de la page d'edition qui tient le verrou du brouillon.",
  required: true,
};
export const versionIdParameter: ParameterContract = {
  name: "versionId",
  schema: uuidSchema,
  description: "Identifiant UUID de la version de devis.",
};
export const jobIdParameter: ParameterContract = {
  name: "jobId",
  schema: uuidSchema,
  description: "Identifiant UUID du job Takeoff.",
};

const bulkAffairesSchema = z.object({
  projectIds: z.array(z.string().regex(z.regexes.guid)).min(1).max(1000),
});
const affaireIntakeFormSchema = z
  .object({
    files: z.array(z.any()).min(1).max(20).optional(),
    file: z.any().optional(),
    bimSurvey: z.literal("1").optional().describe("Ajoute le CSV d’un relevé BIM comme annexe déjà classée. Envoyer un seul fichier CSV sans origine de plan."),
    planOrigins: z.string().max(100_000).optional().describe("Tableau JSON ordonné, une origine par PDF/DWG/DXF : source (autocad, gstarcad, other_cad, dalux_box, dalux_sync, dalux_tender), relativePath et importId (UUID commun). Champs facultatifs : sheetNumber, declaredRevision, daluxVersion (Dalux uniquement), distinctByFolder (true si le membre a distingué les feuilles par dossier)."),
  })
  .refine((input) => Boolean(input.file || input.files?.length));

const productTemplateRowSchema = z.object({
  reference: z.string().trim().min(1).max(255),
  designation: z.string().trim().min(1).max(500),
  family: z.string().trim().max(255).nullable().describe("Nom d'une famille du catalogue (type de fourniture) de l'entreprise."),
  product_type: z.string().trim().max(255).nullable(),
  material: z.string().trim().max(255).nullable(),
  grade: z.string().trim().max(255).nullable(),
  dimensions: z.string().trim().max(255).nullable(),
  standard: z.string().trim().max(255).nullable(),
  unit: z.string().trim().min(1).max(50).nullable(),
  unit_price_cents: z.number().int().min(0).max(2_147_483_647).nullable(),
  is_active: z.literal(true),
});
const supplierPriceTemplateRowSchema = z.object({
  product_reference: z.string().trim().min(1).max(255),
  supplier_name: z.string().trim().min(1).max(255),
  supplier_sku: z.string().trim().max(255).nullable(),
  unit_price_cents: z.number().int().positive(),
  unit: z.string().trim().min(1).max(50),
  currency: z.string().trim().length(3),
  valid_from: dateOnlySchema,
  min_quantity: z.number().positive().max(999999999),
  source_url: z.string().trim().url().max(2000).nullable(),
  comment: z.string().trim().max(2000).nullable(),
});
const productPriceTemplateImportSchema = z.object({
  products: z.array(productTemplateRowSchema).max(5000),
  prices: z.array(supplierPriceTemplateRowSchema).max(5000),
  preview_fingerprint: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});
const templateImportSummarySchema = z.object({
  created_products: z.number().int().nonnegative(),
  updated_products: z.number().int().nonnegative(),
  created_prices: z.number().int().nonnegative(),
  skipped_prices: z.number().int().nonnegative(),
  excluded_products: z.number().int().nonnegative(),
  excluded_prices: z.number().int().nonnegative(),
  batch_id: z.uuid().describe("Import enregistré dans l’historique : il peut être annulé et sert de filtre à la liste des produits."),
});
const templateUnresolvedName = z.object({
  name: z.string(),
  product_lines: z.number().int().nonnegative(),
  price_lines: z.number().int().nonnegative(),
});
const templateDiffValue = z.union([z.string(), z.number()]).nullable();
const templateImportPreviewSchema = z.object({
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  products: z.array(z.object({
    reference: z.string(),
    designation: z.string(),
    kind: z.enum(["create", "update", "unchanged", "excluded"]),
    changes: z.array(z.object({ field: z.string(), before: templateDiffValue, after: templateDiffValue })),
    price_proposal: z.object({ current_cents: z.number().int(), proposed_cents: z.number().int() }).nullable(),
    message: z.string().optional(),
  })),
  price_count: z.number().int().nonnegative(),
  prices: z.array(z.object({
    kind: z.enum(["create", "skip", "blocked", "excluded"]),
    current_cents: z.number().int().nullable(),
    current_unit: z.string().nullable(),
    message: z.string().nullable(),
  })),
  unresolved: z.object({ suppliers: z.array(templateUnresolvedName), families: z.array(templateUnresolvedName) }),
  can_create_suppliers: z.boolean(),
  can_create_families: z.boolean(),
});

const currencyRateCreateSchema = z.object({
  tenant_id: uuidSchema.optional(),
  from_currency: z.string().trim().min(1),
  to_currency: z.string().trim().min(1),
  rate: z.number().finite(),
  effective_date: z.string().trim().min(1).optional(),
  source: z.string().trim().min(1).optional(),
  is_active: z.boolean().optional(),
});
const currencyRatePatchSchema = z.object({
  tenant_id: uuidSchema.optional(),
  rate: z.number().finite().optional(),
  effective_date: z.string().trim().min(1).optional(),
  source: z.string().trim().min(1).optional(),
  is_active: z.boolean().optional(),
});
const featureFlagPatchSchema = z.object({
  tenant_id: uuidSchema.optional(),
  flag_key: z.string().trim().min(1).max(64),
  enabled: z.boolean(),
  value: z.string().nullable().optional(),
});

const tabularPdfRowSchema = z.object({
  rowIndex: z.number().int().min(0),
  cells: z.array(z.string()),
  position_uncertain: z.literal(true).optional().describe("La mise en page ne permet pas d’attribuer les cellules à leurs colonnes. Le tableau doit être relu."),
});
const tabularPdfTableSchema = z.object({
  page: z.number().int().positive(),
  tableIndex: z.number().int().min(0),
  title: z.string().nullable().optional(),
  headers: z.array(z.string()),
  rows: z.array(tabularPdfRowSchema),
});
const tabularPdfReviewSchema = z.object({
  sourceFileName: z.string().optional(),
  sourceDocumentId: z.string().nullable().optional(),
  tables: z.array(tabularPdfTableSchema).min(1),
});
const importJsonSchema = z
  .object({
    rows: z.array(jsonRecordSchema).optional(),
    tables: z.array(tabularPdfTableSchema).optional(),
    filename: z.string().optional(),
    sourceFormat: z.enum(["json", "csv", "xlsx", "pdf"]).optional(),
    sourceKind: z.enum(["tabular", "tabular_pdf"]).optional(),
    projectId: uuidSchema.nullable().optional(),
    storagePath: z.string().nullable().optional(),
    fileSizeBytes: z.number().int().min(0).nullable().optional(),
    // A workbook parsed in the browser: the worksheet row where its table starts (a value out of range is dropped).
    sheetFirstRow: z.number().int().min(1).max(1_048_576).nullable().optional(),
    validation: jsonRecordSchema.optional(),
  })
  .passthrough()
  .refine((input) => Boolean(input.rows || input.tables));
const importMultipartSchema = z.object({
  file: z.any(),
  reviewedPdfSelection: z.string().describe("Sélection JSON des tableaux et zones relues avec l’empreinte SHA-256 du PDF joint.").optional(),
  headerRowNumber: z.number().int().positive().optional(),
  projectId: uuidSchema.optional(),
  filename: z.string().optional(),
  sourceDocumentId: z.string().optional(),
});
const tabularPdfReviewFileSchema = z.object({
  file: z.any(),
  sourceDocumentId: z.string().optional(),
});

const tenantMembershipActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("set-role"),
    membership_id: uuidSchema,
    role: tenantRoleSchema,
  }),
  z.object({
    action: z.literal("set-default"),
    membership_id: uuidSchema,
  }),
]);

export const portalAcceptSchema = z.object({
  accepted_terms: z.literal(true),
  signature_base64: z
    .string()
    .startsWith("data:image/png;base64,")
    .max(700000)
    .optional(),
});
export const portalRejectSchema = z.object({ reason: z.string().max(1000).optional() });

export {
  createPurchaseOrderSchema as purchaseOrderCreateSchema,
  updatePurchaseOrderSchema as purchaseOrderUpdateSchema,
} from "@/lib/purchase-orders/schemas";
export const purchaseOrderDevisFormSchema = z.object({
  file: z.any(),
  name: z.string().optional(),
});
export const purchaseOrderDevisPatchSchema = z.object({ name: z.string().trim().min(1) });
export const purchaseOrderDevisReorderSchema = z.object({
  orderedIds: z.array(uuidSchema).min(1),
});


export const takeoffPlanSetUpdateSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  description: z.string().max(2000).nullable().optional(),
  metadata: jsonRecordSchema.optional(),
});
export const insertTemplateIntoVersionBodySchema = z.object({
  version_id: uuidSchema.optional(),
  after_item_id: uuidSchema.nullable().optional(),
});

const administrationContracts: RouteContract[] = [
  {
    id: "reconcile-takeoff-plan-dossier", method: "post", path: "/api/takeoff/plan-sets/{setId}/files/reconcile",
    summary: "Actualiser les pièces manquantes après un envoi de plans", tags: ["Takeoff"],
    description: "Vérifie les fichiers stockés et synchronise les pièces manquantes de l'affaire accessible.",
    pathParameters: [{ name: "setId", schema: uuidSchema, description: "Identifiant UUID du jeu de plans." }],
    success: [{ status: "200", description: "Dossier synchronisé.", schema: {
      schemaName: "TakeoffPlanDossierReconcileResponse", io: "output", schema: z.object({ ok: z.literal(true), data: z.object({ synchronized: z.literal(true), changed: z.boolean() }) }),
    } }],
  },
  {
    id: "read-affaire-analysis-progress", method: "get", path: AFFAIRE_ANALYSIS_PROGRESS_PATH,
    summary: "Suivre les analyses des affaires accessibles", tags: ["Affaires"],
    description: "Lecture privée sans cache des analyses du dossier et du métré dans le tenant actif. Page bornée des analyses en cours ou en attente et des fins des dernières 24 heures. Le suivi global découvre les jobs de métré autonomes pendant sept jours à partir de leur dernière mise à jour ou de la fin de leur dernière tentative quand une reprise est planifiée. Le navigateur acquitte les seules fins effectivement affichées, par leurs identifiants opaques. Chaque réponse 200 porte un ETag ; renvoyé dans If-None-Match, il vaut une réponse 304 sans corps tant qu’aucune ligne lue n’a changé, au plus 30 minutes et jamais au-delà du premier changement dû à l’heure seule.",
    queryParameters: [{ name: "cursor", schema: analysisProgressCursorSchema, description: "Curseur opaque nextCursor d’une réponse précédente du suivi." }],
    success: [{ status: "200", description: "Suivi des analyses des affaires accessibles, avec son ETag.", schema: {
      schemaName: "AffaireAnalysisProgressResponse", io: "output", schema: analysisProgressResponseSchema,
    } }, { status: "304", description: "Suivi inchangé depuis la réponse de l’ETag envoyé dans If-None-Match." }],
  },
  {
    id: "read-affaire-intake-workspace", method: "get", path: "/api/affaires/{projectId}/intake",
    summary: "Lire le dossier de l'affaire", tags: ["Affaires"],
    description: "Lecture privée sans cache des pièces, des manques et du brief. Les pièces en attente portent le statut awaiting_launch. launchRunning indique une analyse explicite en cours et briefPreparationDue permet de lancer la préparation du brief seul. Après activation, briefOutdated indique une publication périmée, launchConnectionUnavailable une interruption faute de connexion et historicalRetryAvailable sur une pièce indique une relance historique possible. La page la relit pendant l'ajout et l'analyse des pièces au lieu de rafraîchir son routeur. Avec plans=1, la réponse ajoute le résumé des plans et métrés quand le module est actif pour le tenant (null sinon) ; elle l'omet quand il n'a pas pu être lu.",
    pathParameters: [projectIdParameter],
    queryParameters: [{ name: "plans", schema: z.literal("1"), description: "Ajouter le résumé des plans et métrés de l'affaire." }],
    success: [{ status: "200", description: "Dossier de l'affaire, avec Cache-Control private/no-store." }],
  },
  {
    id: "reconcile-affaire-plan-dossier", method: "post", path: "/api/affaires/{projectId}/intake/reconcile-plans",
    summary: "Actualiser les plans du dossier", tags: ["Affaires"],
    description: "Synchronise les pièces manquantes et le brief avec les plans du projet accessible.", pathParameters: [projectIdParameter],
    success: [{ status: "200", description: "Dossier synchronisé.", schema: {
      schemaName: "AffairePlanDossierReconcileResponse", io: "output", schema: z.object({ ok: z.literal(true), data: z.object({ changed: z.boolean() }) }),
    } }],
  },
  {
    id: "import-affaire-intake-dpgf", method: "post", path: "/api/affaires/{projectId}/intake/files/{documentId}",
    summary: "Analyser ou importer la DPGF stockée du dossier", tags: ["Affaires"],
    description: "Analyse les octets stockés pour préserver la provenance de la pièce choisie.",
    pathParameters: [projectIdParameter, { name: "documentId", schema: uuidSchema, description: "Identifiant UUID de la pièce du dossier." }],
    body: { schema: intakeDpgfActionSchema,
      description: "Prévisualisation PDF, import des tableaux sélectionnés ou import des zones transcrites et validées sur la même version du document." },
    success: [{ status: "200", description: "Prévisualisation PDF." }, { status: "201", description: "Import créé." }],
  },
  {
    id: "read-affaire-intake-dpgf", method: "get", path: "/api/affaires/{projectId}/intake/files/{documentId}",
    summary: "Préparer la lecture d'une DPGF du dossier", tags: ["Affaires"],
    description: "Retourne une URL privée de courte durée pour une DPGF active et classifiée de l'affaire accessible. Une pièce liée depuis Google Drive n'a pas de copie : downloadUrl est null, sizeBytes est sa taille actuelle dans Drive, et l'analyse comme l'import la lisent côté serveur avec le compte du membre qui l'a liée.",
    pathParameters: [projectIdParameter, { name: "documentId", schema: uuidSchema, description: "Identifiant UUID de la pièce du dossier." }],
    success: [{ status: "200", description: "Pièce disponible pour l'import.", schema: {
      schemaName: "AffaireIntakeDpgfDownloadResponse", io: "output", schema: z.object({ ok: z.literal(true), data: z.object({
        documentId: uuidSchema, fileName: z.string(), mimeType: z.string().nullable(), sizeBytes: z.number().int().positive(), downloadUrl: z.string().url().nullable(),
      }) }),
    } }],
  },
  {
    id: "preview-affaire-intake-document", method: "get", path: "/api/affaires/{projectId}/intake/files/{documentId}/preview",
    summary: "Ouvrir une pièce active du dossier", tags: ["Affaires"],
    description: "Lecture privée sans cache, autorisée pour le lecteur de l’affaire dans son tenant actif. Les octets proviennent du stockage privé ou du compte Drive ayant lié la pièce. Les PDF, images PNG/JPEG/WebP et textes sont affichables ; les autres formats sont uniquement téléchargeables. Les pièces supprimées, en suppression ou non déposées sont refusées. Aucun jeton ni chemin Storage n’est exposé.",
    pathParameters: [projectIdParameter, { name: "documentId", schema: uuidSchema, description: "Identifiant UUID de la pièce du dossier." }],
    queryParameters: [{ name: "download", schema: z.literal("1"), description: "Forcer le téléchargement du fichier au lieu de l’aperçu." }],
    success: [{ status: "200", description: "Contenu binaire de la pièce, avec Content-Disposition inline ou attachment, Cache-Control private/no-store et X-Content-Type-Options nosniff.", contents: [
      { contentType: "application/pdf" }, { contentType: "image/png" }, { contentType: "image/jpeg" }, { contentType: "image/webp" }, { contentType: "text/plain" }, { contentType: "application/octet-stream" },
    ] }],
  },
  {
    id: "read-affaire-intake-document-drawing", method: "get", path: "/api/affaires/{projectId}/intake/files/{documentId}/drawing",
    summary: "Lire le dessin d’un DWG du dossier, converti en DXF", tags: ["Affaires"],
    description: "Lecture privée sans cache, avec la même autorisation que l’aperçu de la pièce. Le DWG (formats AutoCAD R13 à 2018, 50 Mo au plus, et dont le DXF ne dépasse pas 50 Mo, soit un DWG d’une dizaine de Mo) est converti en DXF dans un processus séparé (par LibreDWG à partir du format 2004, d’après sa lecture du dessin pour les formats R13, R14 et 2000), sans accès au disque, au réseau ni aux secrets du serveur, arrêté après 60 s ou quand l’appelant abandonne. Le DXF n’est pas conservé. Une pièce qui n’est pas un DWG est refusée (400) ; un DWG vide, trop lourd, d’un format antérieur à R13 ou non convertible est refusé avec sa raison (422) ; un serveur qui convertit déjà quatre DWG répond 503, et la demande peut être refaite.",
    pathParameters: [projectIdParameter, { name: "documentId", schema: uuidSchema, description: "Identifiant UUID de la pièce du dossier." }],
    success: [{ status: "200", description: "Dessin au format DXF, avec Content-Disposition attachment, Cache-Control private/no-store et X-Content-Type-Options nosniff.", contents: [{ contentType: "text/plain" }] }],
  },
  {
    id: "read-affaire-intake-ifc-selection", method: "get", path: "/api/affaires/{projectId}/intake/files/{documentId}/ifc-selection",
    summary: "Lire les réseaux retenus sur une maquette IFC", tags: ["Affaires"],
    description: "Lecture privée sans cache de la dernière sélection d’une pièce IFC active, avec les droits de lecture de l’affaire. La révision initiale vaut zéro et son choix est nul.",
    pathParameters: [projectIdParameter, { name: "documentId", schema: uuidSchema, description: "Identifiant UUID de la pièce du dossier." }],
    success: [{ status: "200", description: "Révision et choix des réseaux.",
      schema: { schemaName: "AffaireIfcChoiceResponse", schema: z.object({ ok: z.literal(true), data: ifcChoiceSchema }), io: "output" } }],
  },
  {
    id: "save-affaire-intake-ifc-selection", method: "patch", path: "/api/affaires/{projectId}/intake/files/{documentId}/ifc-selection",
    summary: "Enregistrer les réseaux retenus sur la maquette IFC", tags: ["Affaires"],
    description: "Écriture de même origine sur une pièce IFC active, avec les droits de modification de l’affaire. Un choix concurrent différent ou une pièce modifiée entraîne un conflit. Aucune modification du brief ou du devis.",
    pathParameters: [projectIdParameter, { name: "documentId", schema: uuidSchema, description: "Identifiant UUID de la pièce du dossier." }],
    body: { schema: saveIfcChoiceSchema, description: "Révision lue, empreintes SHA-256 du fichier et de la liste ordonnée de réseaux, un bit par ligne à garder. Corps JSON limité à 12 Kio." },
    success: [{ status: "200", description: "Révision enregistrée avec le choix des réseaux.",
      schema: { schemaName: "AffaireIfcSavedChoiceResponse", schema: z.object({ ok: z.literal(true), data: saveIfcChoiceSchema }), io: "output" } }],
  },
  {
    id: "read-affaire-intake-document-transcription", method: "get", path: "/api/affaires/{projectId}/intake/files/{documentId}/transcription",
    summary: "Lire la transcription automatique d’une pièce du dossier", tags: ["Affaires"],
    description: "Lecture privée sans cache, avec la même autorisation que l’aperçu de la pièce. Les nouvelles transcriptions des images et des pages scannées de PDF utilisent GPT-6.3 Astra avec un effort élevé sur la source autorisée pour la lecture. Chaque résultat conserve le modèle et l’effort utilisés. Le texte reste à vérifier sur la pièce originale. La mention « [illisible] » signale un passage incertain. Le champ transcription vaut null en l’absence de lecture, notamment pour un PDF texte ou un tableur. Le champ pending indique qu’une lecture peut suivre l’analyse en cours ou qu’une relance est en cours, même si une transcription existe déjà. Une lecture partielle ou échouée donne son code d’erreur. Une pièce supprimée, en suppression ou non déposée est refusée (404).",
    pathParameters: [projectIdParameter, { name: "documentId", schema: uuidSchema, description: "Identifiant UUID de la pièce du dossier." }],
    success: [{ status: "200", description: "Transcription de la pièce, ou null.", schema: {
      schemaName: "AffaireIntakeDocumentTranscriptionResponse", io: "output", schema: z.object({ ok: z.literal(true), data: z.object({
        transcription: z.object({
          status: z.enum(["completed", "partial", "failed"]),
          pages: z.array(z.object({ page: z.number().int().positive(), text: z.string(), illegible: z.number().int().nonnegative() })),
          pagesNeeded: z.number().int().positive(), pagesSkipped: z.number().int().nonnegative(),
          model: z.string().nullable(), reasoningEffort: z.string().nullable(), errorCode: z.string().nullable(), readAt: z.string(),
        }).nullable(),
        pending: z.boolean(),
      }) }),
    } }],
  },
  {
    id: "read-affaire-google-drive", method: "get", path: "/api/affaires/{projectId}/intake/google-drive",
    summary: "Lire les comptes Google Drive et les liens Drive de cette affaire",
    description: "Disponibilité OAuth, comptes Google enregistrés du membre (sans jeton), dossier Drive lié et fichiers Drive liés à cette affaire accessible.", tags: ["Affaires"],
    pathParameters: [projectIdParameter],
  },
  {
    id: "import-affaire-google-drive", method: "post", path: "/api/affaires/{projectId}/intake/google-drive",
    summary: "Parcourir Drive, gérer des liens, vérifier la version d’une pièce ou retirer un compte", tags: ["Affaires"],
    description: "Drive désactivé par défaut. Autorisation tenant/affaire à chaque opération. Les opérations de sélection désignent un compte Google enregistré du membre, jamais un jeton. Lier un fichier n’en copie pas le contenu. check_version désigne la pièce active de l’affaire par son documentId et lit ses métadonnées avec le compte qui l’a liée. Le champ versionStatus vaut unchanged, newer ou unknown. Le contrôle ne modifie pas la pièce et ne déclenche aucune analyse. disconnect retire le compte puis révoque son accès chez Google, sauf s'il reste connecté ailleurs dans MergeOne ; la réponse indique revoked et stillUsed.",
    pathParameters: [projectIdParameter],
    body: { schema: driveRequestSchema, description: "Au plus 20 fichiers par lien, 50 Mo par fichier. Origine identique requise." },
  },
  {
    id: "read-affaire-google-drive-file", method: "get", path: "/api/affaires/{projectId}/intake/google-drive/files/{fileId}",
    summary: "Lire ou télécharger un fichier depuis le sélecteur Drive", tags: ["Affaires"],
    description: "Vérifie le droit de gérer l’affaire et que le compte Drive appartient au membre du tenant actif. Lit le fichier actuel depuis ce compte. Les Google Docs, Sheets et Slides sont exportés en PDF (10 Mo maximum). Les fichiers d’origine compatibles avec le dossier sont limités à 50 Mo. Aucune pièce n’est créée dans l’affaire.",
    pathParameters: [projectIdParameter, { name: "fileId", schema: driveIdSchema, description: "Identifiant du fichier Google Drive." }],
    queryParameters: [{ name: "connectionId", schema: uuidSchema, description: "Identifiant du compte Drive personnel." }],
    success: [{ status: "200", description: "Fichier en téléchargement. Réponse privée sans cache.", contents: [
      { contentType: "application/pdf" }, { contentType: "image/png" }, { contentType: "image/jpeg" },
      { contentType: "image/webp" }, { contentType: "text/plain" }, { contentType: "application/octet-stream" },
    ] }],
  },
  {
    id: "start-google-drive-authorization", method: "get", path: "/api/google-drive/oauth/start",
    summary: "Ajouter un compte Google Drive", tags: ["Affaires"],
    description: "Connecte un seul compte Google par membre et entreprise, en lecture par défaut. Le mode write ajoute un accès drive.file du même compte, pour les fichiers choisis. État lié à la génération serveur, accès durable et PKCE.",
    queryParameters: [{ name: "returnTo", schema: z.string().max(512), description: "Page du tableau de bord où revenir après Google.", required: false },{name:"purpose",schema:drivePurposeSchema,description:"read par défaut ; write demande le consentement d'écriture du même compte.",required:false}],
    success: [{ status: "307", description: "Redirection vers Google, ou vers la page de retour si Drive est désactivé." }],
  },
  {
    id:"get-google-drive-connection",method:"get",path:"/api/google-drive/connection",tags:["Affaires"],summary:"Lire le compte Drive du membre dans son entreprise active",description:"Retourne le compte personnel, ses droits et la disponibilité de Google Drive sans ses jetons.",
    success:[{status:"200",description:"Compte et disponibilité, sans jeton.",schema:{schemaName:"GoogleDriveConnectionStateResponse",io:"output",schema:z.object({ok:z.literal(true),data:driveConnectionStateSchema})}}],
  },
  {
    id:"manage-google-drive-connection",method:"post",path:"/api/google-drive/connection",tags:["Affaires"],summary:"Gérer le compte Drive et ses écritures explicites",
    description:"Vérifie le membre, le tenant et la version affichée. Retirer le compte (disconnect) le supprime puis révoque son accès chez Google, sauf si le même compte Google reste connecté ailleurs dans MergeOne ; la réponse indique revoked et stillUsed, et un échec chez Google n'empêche pas le retrait. Désactiver l'écriture efface son jeton, sans révoquer tout le compte Google. Le Picker reçoit uniquement un jeton drive.file court. Commentaire et renommage sont limités aux fichiers autorisés par Google, avec vérification des capacités du fichier. Même origine obligatoire, réponse privée sans cache.",
    body:{schema:driveConnectionRequestSchema,description:"Action explicite du propriétaire ; aucun jeton fourni par le navigateur."},
  },
  {
    id: "complete-google-drive-authorization", method: "get", path: "/api/google-drive/oauth/callback",
    summary: "Terminer l'ajout d'un compte Google Drive", tags: ["Affaires"],
    description: "Retour de Google : vérifie l'état signé et le membre, échange le code côté serveur et enregistre le jeton chiffré. La page de retour ne reçoit qu'un code de résultat.",
    queryParameters: [
      { name: "state", schema: z.string().max(512), description: "État anti-rejeu émis au démarrage.", required: false },
      { name: "code", schema: z.string().max(2048), description: "Code d'autorisation Google.", required: false },
      { name: "error", schema: z.string().max(256), description: "Refus ou erreur renvoyé par Google.", required: false },
    ],
    success: [{ status: "307", description: "Redirection vers la page de retour avec le résultat drive=connected|refused|scope|offline|expired|disabled|failed." }],
  },
  {
    id: "get-affaire-dpgf-source",
    method: "get",
    path: "/api/affaires/{projectId}/dpgf-source",
    summary: "Lire la source DPGF liee a une affaire",
    description: "Retourne la source DPGF rattachee a l'affaire accessible.",
    tags: ["Affaires"],
    pathParameters: [projectIdParameter],
    success: [{ status: "200", description: "Source DPGF validée, ou absence explicite.",
      schema: { schemaName: "AffaireLinkedDpgfSourceResponse", schema: z.object({ ok: z.literal(true), data: affaireLinkedDpgfSourceResponseSchema }), io: "output" } }],
  },
  {
    id: "get-takeoff-unlisted-finds", method: "get", path: "/api/affaires/{projectId}/takeoff/items/finds",
    summary: "Consulter les ouvrages vus hors liste", description: "Sources lisibles par le membre, décisions et faits de la lecture. Avec « lecture » et « plan » (les deux ensemble), ceux de cette lecture de ce plan seulement : ses ouvrages et ses décisions, les avis du plan.",
    tags: ["Takeoff"], pathParameters: [projectIdParameter],
    queryParameters: [
      { name: "lecture", schema: z.string().uuid(), description: "Lecture (métré) dont lire les ouvrages ; avec « plan »." },
      { name: "plan", schema: z.string().uuid(), description: "Identité logique du plan de cette lecture ; avec « lecture »." },
    ],
    success: [{ status: "200", description: "Ouvrages et décisions visibles.",
      schema: { schemaName: "TakeoffUnlistedFinds", schema: z.object({ ok: z.literal(true), data: findsViewSchema }), io: "output" } }],
    extraErrors: [{ status: "422", description: "« lecture » ou « plan » n’est pas un identifiant, ou l’un est donné sans l’autre." }],
  },
  {
    id: "decide-takeoff-unlisted-finds", method: "post", path: "/api/affaires/{projectId}/takeoff/items/finds",
    summary: "Ajouter ou écarter des ouvrages hors liste, ou annuler une mise à l’écart",
    description: "Le membre et l’entreprise viennent de la session. Écriture réservée aux éditeurs de la liste.",
    tags: ["Takeoff"], pathParameters: [projectIdParameter],
    body: { schema: findCommandSchema, description: "Ouvrage publié et décision du membre." },
    success: [{ status: "200", description: "Décision enregistrée.",
      schema: { schemaName: "TakeoffFindReceipt", schema: z.object({ ok: z.literal(true), data: findReceiptSchema }), io: "output" } }],
  },
  {
    id: "get-affaire-takeoff-item-list", method: "get", path: "/api/affaires/{projectId}/takeoff/item-list",
    summary: "Lire la liste des postes d'une affaire", tags: ["Takeoff"],
    description: "Lecteurs de l'affaire. La révision enregistrée de la liste (immuable), son historique, ses sources (l'import DPGF de l'affaire et les décisions de structure de sa confirmation, la version du gabarit ou l’origine plan et page des postes validés) résolues par le serveur sous la règle de l'affaire, les continuités acceptées, et la révision que les sources proposent maintenant, jamais appliquée seule. Aucun prix n'est lu.",
    pathParameters: [projectIdParameter],
  },
  {
    id: "apply-affaire-takeoff-template", method: "post", path: "/api/affaires/{projectId}/takeoff/item-list/templates",
    summary: "Prévisualiser ou confirmer l’application d’un gabarit à une affaire", tags: ["Takeoff"],
    description: "L’éditeur de l’affaire choisit un gabarit personnel ou celui de l’entreprise. L’aperçu indique les postes ajoutés, conservés et les conflits d’unité. La confirmation refuse un aperçu périmé, conserve les postes en place et fige le titre et la version du gabarit.",
    pathParameters: [projectIdParameter],
    body: { schema: itemListTemplateRequestSchema, description: "Choix du gabarit pour l’aperçu, ou preuve d’aperçu et clé d’intention pour la confirmation." },
    success: [{ status: "200", description: "Aperçu de l’application ou reçu de la révision.",
      schema: { schemaName: "TakeoffItemListTemplateResponse", schema: z.object({ ok: z.literal(true), data: itemListTemplateResultSchema }), io: "output" } }],
  },
  {
    id: "accept-affaire-takeoff-item-list-revision", method: "post", path: "/api/affaires/{projectId}/takeoff/item-list/revisions",
    summary: "Accepter la révision proposée de la liste des postes", tags: ["Takeoff"],
    description: "Opérateur du métré de l'affaire (administrateur, ou ingénieur propriétaire). Le serveur recalcule la proposition depuis les sources : 409 si la liste ou la proposition a changé depuis la lecture (révision attendue, empreinte de la proposition) ou si une continuité n'est plus proposée. Les postes gardent leur identité ; une continuité acceptée enregistre la nouvelle origine sur le poste existant. La même clé d'intention rend la même révision.",
    pathParameters: [projectIdParameter],
    body: { schema: itemListAcceptRequestSchema, description: "Révision lue (0 avant la première), empreinte de la proposition affichée, clé d'intention et continuités confirmées." },
    success: [{ status: "200", description: "Révision enregistrée ou rejouée.",
      schema: { schemaName: "TakeoffItemListRecordedResponse", schema: z.object({ ok: z.literal(true), data: itemListRecordedSchema }), io: "output" } }],
  },
  {
    id: "add-affaire-takeoff-item-list-item", method: "post", path: "/api/affaires/{projectId}/takeoff/item-list/items",
    summary: "Ajouter un poste à la liste d'une affaire", tags: ["Takeoff"],
    description: "Opérateur du métré de l'affaire, à toute date (avant, pendant ou après une analyse, après un premier envoi). Désignation, unité ou « à préciser », base de mesure, discriminants et section ; ni quantité ni prix. L'auteur est le membre de la session. Sans liste enregistrée, la première liste des sources est enregistrée d'abord. Un double clic (même clé d'intention) rend la même révision ; 409 si la liste a changé depuis la lecture.",
    pathParameters: [projectIdParameter],
    body: { schema: itemListAddRequestSchema, description: "Révision lue, clé d'intention et définition du poste." },
    success: [{ status: "200", description: "Révision enregistrée ou rejouée.",
      schema: { schemaName: "TakeoffItemListAddedResponse", schema: z.object({ ok: z.literal(true), data: itemListRecordedSchema }), io: "output" } }],
  },
  {
    id: "get-takeoff-item-template", method: "get", path: "/api/takeoff/item-templates/{templateKey}",
    summary: "Lire le gabarit de postes et son brouillon", tags: ["Takeoff"],
    description: "Administrateurs de l'entreprise. La dernière version publiée (ou celle livrée avec l'application), le brouillon en cours et ce que sa publication ajouterait, retirerait et modifierait, par identifiant de poste.",
    pathParameters: [{ name: "templateKey", schema: z.enum(["plomberie"]), description: "Clé du gabarit." }],
  },
  {
    id: "save-takeoff-item-template-draft", method: "put", path: "/api/takeoff/item-templates/{templateKey}/draft",
    summary: "Enregistrer le brouillon du gabarit", tags: ["Takeoff"],
    description: "Administrateurs de l'entreprise. Enregistre le brouillon sur la révision et la version publiée lues ; 409 si un autre enregistrement ou une publication est intervenu entre-temps. Les identifiants de familles et de postes sont uniques et conservés de version en version.",
    pathParameters: [{ name: "templateKey", schema: z.enum(["plomberie"]), description: "Clé du gabarit." }],
    body: { schema: itemTemplateSaveRequestSchema, description: "Révision du brouillon lue (0 sans brouillon), version publiée de départ et définition." },
  },
  {
    id: "discard-takeoff-item-template-draft", method: "delete", path: "/api/takeoff/item-templates/{templateKey}/draft",
    summary: "Abandonner le brouillon du gabarit", tags: ["Takeoff"],
    description: "Administrateurs de l'entreprise. Retire le brouillon lu ; la version publiée reste inchangée.",
    pathParameters: [{ name: "templateKey", schema: z.enum(["plomberie"]), description: "Clé du gabarit." }],
    body: { schema: itemTemplateDiscardRequestSchema, description: "Révision du brouillon lue." },
  },
  {
    id: "publish-takeoff-item-template", method: "post", path: "/api/takeoff/item-templates/{templateKey}/publish",
    summary: "Publier le brouillon du gabarit", tags: ["Takeoff"],
    description: "Administrateurs de l'entreprise. Publie le brouillon lu comme nouvelle version : les prochaines affaires la lisent, une affaire existante se voit proposer l'écart sur sa liste. Aucun effet sur les devis, analyses ou demandes déjà scellées. La même clé d'intention rend la même version.",
    pathParameters: [{ name: "templateKey", schema: z.enum(["plomberie"]), description: "Clé du gabarit." }],
    body: { schema: itemTemplatePublishRequestSchema, description: "Révision du brouillon lue et clé d'intention." },
  },
  {
    id: "download-affaire-dce", method: "get", path: "/api/affaires/{projectId}/intake/dce",
    summary: "Consulter le prétri ou télécharger un original du dossier de consultation",
    description: "Accès en écriture à l’affaire requis. Sans preview, id (empreinte SHA-256 du dépôt) et index (position de la pièce à partir de zéro) renvoient le fichier en pièce jointe. Pour une consultation JSON avec X-MergeOne-DCE: 1, utiliser preview=list pour les dépôts, preview=open avec id pour le dernier tri enregistré (draft), le dernier reçu d’ajout (choice) et les groupes disponibles, preview=read avec id, index et pages (1 à 10, 1 par défaut) pour les groupes de cinq pièces déjà analysés. Ces trois consultations ne lancent aucune extraction. Sur demande, preview=office avec id et index renvoie le texte Word (DOC ou DOCX, 10 Mio, 500 000 caractères) ou les valeurs Excel (XLS, XLSX ou XLSM, 16 Mio, paramètre sheet à partir de zéro, 0 par défaut). Le champ truncated signale une lecture partielle. Avec le même en-tête, preview=drawing avec id et index convertit un DWG (50 Mio maximum) en DXF temporaire (192 Mio maximum) renvoyé en application/octet-stream. Les IFC sont lus à partir du flux original. Aucune écriture.",
    tags: ["Affaires"], pathParameters: [projectIdParameter],
  },
  {
    id: "prepare-affaire-dce", method: "post", path: "/api/affaires/{projectId}/intake/dce",
    summary: "Conserver et trier un dossier de consultation de 2 Gio",
    description: "En-tête X-MergeOne-DCE: 1 requis. Inventaire de 4 000 fichiers au plus. Fragments de 3 Mio vérifiés par SHA-256. Seules les pièces exploitables retenues lors de la validation peuvent rejoindre le dossier de travail.",
    tags: ["Affaires"], pathParameters: [projectIdParameter],
    body: { contentType: "multipart/form-data", schema: z.object({ command: z.string(), part: z.any().optional() }),
      description: "Commande JSON. Utiliser list pour les dépôts, begin pour un inventaire court ou stage par groupes de 500 fichiers puis assemble avec leurs empreintes ordonnées. Pour la commande part, joindre le fragment dans le champ part. Si la réponse à begin ou assemble annonce X-MergeOne-DCE-Parts égal à 16, la commande parts accepte un id de dépôt et un tableau parts de 2 à 16 couples index et part. Concaténer les fragments distincts dans cet ordre dans le champ binaire part, pour un maximum de 512 Kio au total. open renvoie le nombre de fichiers, read les fichiers et leurs indices de classement par groupes de cinq. Avec cached à vrai, pages permet de lire de 1 à 10 groupes déjà analysés dans une requête (1 par défaut). La commande draft enregistre le tri sans copier de fichier. Fournir id, revision (0 au premier enregistrement), receipt (dernier reçu d’ajout ou null) et selection avec lots, decisions (keep, reference, skip ou review par fichier) et confirmed (indices manuels croissants à partir de zéro). Réutiliser la revision renvoyée. En cas de conflit, relire open. Ajouter au dossier de travail avec approve, copy et finish une fois toutes les pièces classées." },
  },
  {
    id: "create-affaire-intake-files",
    method: "post",
    path: "/api/affaires/{projectId}/intake/files",
    summary: "Deposer les fichiers d'intake d'une affaire",
    description:
      "Accepte un lot multipart et conserve les originaux, y compris DWG/DXF/RVT/IFC/FCStd (50 Mo par fichier). Le classement des pièces déposées et la préparation du brief se lancent séparément. La préparation est disponible après validation des catégories. Les originaux CAO/BIM nécessitent un export pour l’aperçu et le métré.",
    tags: ["Affaires"],
    pathParameters: [projectIdParameter],
    body: {
      schema: affaireIntakeFormSchema,
      description: "Fichier unique `file` ou lot `files` (maximum 20 fichiers et 100 Mo cumulés). Le champ facultatif `planOrigins` conserve la provenance déclarée pour chaque plan.",
      contentType: "multipart/form-data",
    },
    success: [{ status: "201", description: "Résultat par fichier. Un contenu identique déjà présent ou en cours d’ajout dans cette affaire est refusé sans nouvelle copie (status rejected, rejectionReason explicite, documentId existant). Pour un plan avec provenance, la livraison est inscrite dans l’historique de l’original. Le nom seul ne définit pas un doublon. Les liens Drive gardent leur identité fournisseur." }],
  },
  {
    id: "delete-affaire",
    method: "delete",
    path: "/api/affaires/{projectId}",
    summary: "Supprimer une affaire brouillon",
    description: "Supprime atomiquement une affaire eligible en brouillon.",
    tags: ["Affaires"],
    pathParameters: [projectIdParameter],
  },
  {
    id: "bulk-archive-affaires",
    method: "post",
    path: "/api/affaires/bulk-archive",
    summary: "Archiver des affaires brouillon",
    description: "Archive jusqu'a 1 000 affaires et retourne les echecs par affaire.",
    tags: ["Affaires"],
    body: { schema: bulkAffairesSchema, description: "Identifiants des affaires a archiver." },
  },
  {
    id: "bulk-delete-affaires",
    method: "post",
    path: "/api/affaires/bulk-delete",
    summary: "Supprimer des affaires brouillon",
    description: "Supprime jusqu'a 1 000 affaires et retourne les echecs par affaire.",
    tags: ["Affaires"],
    body: { schema: bulkAffairesSchema, description: "Identifiants des affaires a supprimer." },
  },
  {
    id: "list-audit-logs",
    method: "get",
    path: "/api/audit",
    summary: "Lister les journaux d'audit",
    description: "Retourne les journaux accessibles, du plus recent au plus ancien.",
    tags: ["Administration"],
    rawErrors: true,
    queryParameters: [
      { name: "table_name", schema: z.string(), description: "Table a filtrer." },
      {
        name: "estimate_version_id",
        schema: uuidSchema,
        description: "Version de devis a filtrer.",
      },
      {
        name: "limit",
        schema: z.number().int().positive().max(200),
        description: "Nombre maximal de journaux (50 par defaut, 200 maximum).",
      },
    ],
    success: [{ status: "200", description: "Journaux d'audit retournes.", rawJson: true }],
  },
  {
    id: "list-catalogue",
    method: "get",
    path: "/api/catalogue",
    summary: "Lister le catalogue",
    description:
      "Retourne les articles de l’entreprise active dans la liste simple ou la vue paginée enrichie. Sans entreprise active, répond 403.",
    tags: ["Catalogue"],
    queryParameters: [
      { name: "view", schema: z.literal("page"), description: "Active la vue paginee." },
      { name: "id", schema: z.string().uuid(), description: "Identifiant exact de l'article." },
      { name: "search", schema: z.string(), description: "Recherche de la liste simple." },
      { name: "limit", schema: z.number().int().positive().max(500), description: "Limite de la liste simple." },
      { name: "include_inactive", schema: z.boolean(), description: "Inclut les articles inactifs." },
      { name: "validated_only", schema: z.boolean(), description: "Liste simple : ecarte les articles brouillons (recherches qui chiffrent sans choix de l'operateur)." },
      { name: "q", schema: z.string().max(200), description: "Recherche de la vue paginee." },
      { name: "material", schema: z.array(z.string()), description: "Filtres matiere repetables." },
      { name: "supply_type", schema: z.array(z.string().uuid()), description: "Filtres famille repetables : identifiants des types de fourniture." },
      { name: "unit", schema: z.array(z.string()), description: "Filtres unite repetables." },
      { name: "price_status", schema: z.array(z.enum(["fresh", "aging", "stale", "none"])), description: "Filtres fraicheur du prix." },
      { name: "reference_price", schema: z.array(z.enum(["set", "missing"])), description: "Vue paginee : prix de reference retenu (set) ou manquant (missing : 0 EUR jamais valide), repetable." },
      { name: "status", schema: z.array(z.enum(["active", "archived"])), description: "Filtres statut." },
      { name: "catalogue_status", schema: z.array(z.enum(["draft", "validated"])), description: "Filtres etat de validation (brouillon, valide)." },
      { name: "import_batch", schema: z.string().uuid(), description: "Vue paginee : les articles qu'un import de l'entreprise active a crees (classeur de chiffrage) ou crees et mis a jour (modele produits et tarifs)." },
      { name: "sort", schema: z.enum(["designation", "material", "unit_price_cents", "best_supplier_price_cents", "updated_at", "reliability_score"]), description: "Colonne de tri." },
      { name: "dir", schema: z.enum(["asc", "desc"]), description: "Direction du tri." },
      { name: "page", schema: z.number().int().positive(), description: "Page demandee." },
      { name: "size", schema: z.union([z.literal(25), z.literal(50), z.literal(100)]), description: "Taille de page." },
    ],
  },
  {
    id: "mutate-catalogue",
    method: "post",
    path: "/api/catalogue",
    summary: "Modifier le catalogue",
    description: "Cree, met a jour, supprime ou lie des lignes mappees au catalogue.",
    tags: ["Catalogue"],
    body: { schema: catalogueActionSchema, description: "Action catalogue discriminee." },
    success: [
      { status: "200", description: "Action catalogue executee." },
      { status: "201", description: "Article catalogue cree." },
    ],
  },
  {
    id: "import-catalogue-template",
    method: "post",
    path: "/api/catalogue/template-import",
    summary: "Importer un template produits et prix",
    description: "Applique ensemble les produits et les tarifs fournisseurs et enregistre l’import dans l’historique des imports du catalogue (batch_id), d’où il peut être annulé. Un échec annule toutes les écritures.",
    tags: ["Catalogue"],
    body: { schema: productPriceTemplateImportSchema, description: "Lignes produits et tarifs fournisseurs." },
    success: [{ status: "201", description: "Gabarit importé.",
      schema: successResponseSchemaDefinition("ApiProductPriceTemplateImport", templateImportSummarySchema),
    }],
  },
  {
    id: "preview-catalogue-template",
    method: "post",
    path: "/api/catalogue/template-import/preview",
    summary: "Comparer un gabarit de produits et tarifs au catalogue",
    description: "Lit les différences dans l’entreprise active et retourne une empreinte de l’aperçu avant confirmation.",
    tags: ["Catalogue"],
    body: { schema: productPriceTemplateImportSchema, description: "Lignes produits et tarifs fournisseurs sélectionnées." },
    success: [{ status: "200", description: "Aperçu calculé.",
      schema: successResponseSchemaDefinition("ApiProductPriceTemplatePreview", templateImportPreviewSchema),
    }],
  },
  {
    id: "list-currency-rates",
    method: "get",
    path: "/api/currency-rates",
    summary: "Lister les taux de change",
    description: "Liste les taux du tenant courant ou explicitement cible.",
    tags: ["Parametres"],
    queryParameters: [
      { name: "tenant_id", schema: uuidSchema, description: "Tenant cible." },
      { name: "from_currency", schema: z.string().min(1), description: "Devise source." },
      { name: "to_currency", schema: z.string().min(1), description: "Devise cible." },
      { name: "effective_date", schema: z.string().min(1), description: "Date d'effet." },
      { name: "include_inactive", schema: z.enum(["true", "false"]), description: "Inclut les taux inactifs." },
    ],
  },
  {
    id: "create-currency-rate",
    method: "post",
    path: "/api/currency-rates",
    summary: "Creer un taux de change",
    description: "Cree un taux de change dans le tenant autorise.",
    tags: ["Parametres"],
    body: { schema: currencyRateCreateSchema, description: "Taux et periode d'effet." },
    success: [{ status: "201", description: "Taux cree." }],
  },
  {
    id: "patch-currency-rate",
    method: "patch",
    path: "/api/currency-rates/{rateId}",
    summary: "Mettre a jour un taux de change",
    description: "Met a jour au moins une propriete du taux cible.",
    tags: ["Parametres"],
    pathParameters: [{ name: "rateId", schema: uuidSchema, description: "Identifiant du taux." }],
    body: { schema: currencyRatePatchSchema, description: "Champs du taux a modifier." },
  },
  {
    id: "delete-currency-rate",
    method: "delete",
    path: "/api/currency-rates/{rateId}",
    summary: "Desactiver un taux de change",
    description: "Supprime logiquement le taux cible dans le tenant autorise.",
    tags: ["Parametres"],
    pathParameters: [{ name: "rateId", schema: uuidSchema, description: "Identifiant du taux." }],
    queryParameters: [{ name: "tenant_id", schema: uuidSchema, description: "Tenant cible." }],
  },
  {
    id: "list-feature-flags",
    method: "get",
    path: "/api/feature-flags",
    summary: "Lister les feature flags",
    description: "Liste les feature flags du tenant autorise.",
    tags: ["Administration"],
    queryParameters: [
      { name: "tenant_id", schema: uuidSchema, description: "Tenant cible." },
      { name: "include_inactive", schema: z.boolean(), description: "Inclut les flags inactifs." },
    ],
  },
  {
    id: "patch-feature-flag",
    method: "patch",
    path: "/api/feature-flags",
    summary: "Basculer un feature flag",
    description: "Active, desactive ou renseigne la valeur d'un feature flag du tenant.",
    tags: ["Administration"],
    body: { schema: featureFlagPatchSchema, description: "Cle, etat et valeur optionnelle du flag." },
  },
  {
    id: "list-indices",
    method: "get",
    path: "/api/indices",
    summary: "Lister les indices materiaux",
    description: "Retourne les indices materiaux selon recherche et limite.",
    tags: ["Catalogue"],
    queryParameters: [
      { name: "search", schema: z.string(), description: "Recherche textuelle." },
      { name: "limit", schema: z.number().int().positive().max(1000), description: "Nombre maximal d'indices." },
    ],
  },
  {
    id: "mutate-indices",
    method: "post",
    path: "/api/indices",
    summary: "Modifier les indices materiaux",
    description: "Cree, met a jour, supprime ou importe en lot des indices.",
    tags: ["Catalogue"],
    body: { schema: indicesActionSchema, description: "Action indices discriminee." },
    success: [
      { status: "200", description: "Action indices executee." },
      { status: "201", description: "Indice cree." },
    ],
  },
  {
    id: "list-mappings",
    method: "get",
    path: "/api/mappings",
    summary: "Lister les mappings DPGF",
    description: "Retourne les mappings et templates accessibles.",
    tags: ["Imports"],
    queryParameters: [
      { name: "import_id", schema: uuidSchema, description: "Import cible optionnel." },
      { name: "limit", schema: z.number().int().positive().max(200), description: "Nombre maximal de mappings." },
    ],
  },
  {
    id: "mutate-mappings",
    method: "post",
    path: "/api/mappings",
    summary: "Previsualiser ou enregistrer un mapping",
    description: "Execute l'action de mapping DPGF discriminee demandee.",
    tags: ["Imports"],
    body: { schema: mappingsActionSchema, description: "Action et donnees du mapping." },
    success: [
      { status: "200", description: "Action de lecture ou validation executee." },
      { status: "201", description: "Mapping ou template cree." },
    ],
  },
  {
    id: "create-margin-tier",
    method: "post",
    path: "/api/margin-tiers",
    summary: "Creer une tranche de marge",
    description: "Ajoute une tranche au bareme de marge du tenant.",
    tags: ["Parametres"],
    body: { schema: createMarginTierSchema, description: "Seuil, multiplicateur et position." },
    success: [{ status: "201", description: "Tranche creee." }],
  },
  {
    id: "patch-margin-tier",
    method: "patch",
    path: "/api/margin-tiers/{tierId}",
    summary: "Modifier une tranche de marge",
    description: "Met a jour une tranche du bareme de marge.",
    tags: ["Parametres"],
    pathParameters: [{ name: "tierId", schema: uuidSchema, description: "Identifiant de la tranche." }],
    body: { schema: updateMarginTierSchema, description: "Champs de tranche a modifier." },
  },
  {
    id: "delete-margin-tier",
    method: "delete",
    path: "/api/margin-tiers/{tierId}",
    summary: "Supprimer une tranche de marge",
    description: "Supprime une tranche du bareme de marge.",
    tags: ["Parametres"],
    pathParameters: [{ name: "tierId", schema: uuidSchema, description: "Identifiant de la tranche." }],
  },
];

const importAndMembershipContracts: RouteContract[] = [
  {
    id: "list-imports",
    method: "get",
    path: "/api/imports",
    summary: "Lister les imports DPGF",
    description: "Retourne les imports accessibles, avec filtre affaire optionnel.",
    tags: ["Imports"],
    queryParameters: [
      { name: "project_id", schema: uuidSchema, description: "Affaire cible (nom canonique)." },
      { name: "projectId", schema: uuidSchema, description: "Alias camelCase de `project_id`." },
    ],
  },
  {
    id: "create-import",
    method: "post",
    path: "/api/imports",
    summary: "Creer un import DPGF",
    description:
      "Converge un payload JSON ou un fichier tabulaire multipart vers le pipeline d'import canonique.",
    tags: ["Imports"],
    body: {
      schema: importJsonSchema,
      description: "Lignes JSON ou tables PDF approuvees.",
      alternates: [
        { schema: importMultipartSchema, contentType: "multipart/form-data" },
      ],
    },
    success: [{ status: "201", description: "Import cree." }],
    extraErrors: [{ status: "413", description: "Corps JSON superieur a 50 Mio ou multipart superieur a 51 Mio." },
      { status: "415", description: "Content-Type non supporte." }],
  },
  {
    id: "review-tabular-pdf",
    method: "post",
    path: "/api/imports/tabular-pdf/review",
    summary: "Revoir des tables PDF extraites",
    description: "Construit la revue tabulaire sans persistance depuis les tables extraites.",
    tags: ["Imports"],
    body: { schema: tabularPdfReviewSchema, description: "Tables PDF et provenance source." },
    extraErrors: [{ status: "413", description: "Corps JSON superieur a 10 Mio." }],
  },
  {
    id: "review-tabular-pdf-file",
    method: "post",
    path: "/api/imports/tabular-pdf/review-file",
    extraErrors: [{ status: "413", description: "Corps multipart superieur a 51 Mio." }],
    summary: "Extraire et revoir un fichier PDF tabulaire",
    description: "Extrait les tables d'un PDF fourni puis retourne une revue sans persistance.",
    tags: ["Imports"],
    body: {
      schema: tabularPdfReviewFileSchema,
      description: "PDF source et identifiant documentaire optionnel.",
      contentType: "multipart/form-data",
    },
  },
  {
    id: "list-memberships",
    method: "get",
    path: "/api/memberships",
    summary: "Lister les membres du tenant",
    description: "Retourne les membres du tenant courant. Les candidats sont recherches uniquement par email Auth complet, sans nom ni role de profil.",
    tags: ["Administration"],
    queryParameters: [
      { name: "search", schema: z.string().max(254), description: "Email de connexion complet du compte a ajouter. Une recherche partielle ne retourne aucun candidat." },
    ],
  },
  {
    id: "create-membership",
    method: "post",
    path: "/api/memberships",
    summary: "Ajouter un membre au tenant",
    description: "Cree un membership avec le role demande.",
    tags: ["Administration"],
    body: { schema: createMembershipSchema, description: "Utilisateur et role a attribuer." },
    success: [{ status: "201", description: "Membership cree." }],
  },
  {
    id: "patch-membership",
    method: "patch",
    path: "/api/memberships/{membershipId}",
    summary: "Modifier le role d'un membre",
    description: "Met a jour le role du membership cible.",
    tags: ["Administration"],
    pathParameters: [{ name: "membershipId", schema: uuidSchema, description: "Identifiant du membership." }],
    body: { schema: updateMembershipSchema, description: "Nouveau role du membre." },
  },
  {
    id: "delete-membership",
    method: "delete",
    path: "/api/memberships/{membershipId}",
    summary: "Retirer un membre du tenant",
    description: "Supprime le membership cible sous controle administrateur.",
    tags: ["Administration"],
    pathParameters: [{ name: "membershipId", schema: uuidSchema, description: "Identifiant du membership." }],
  },
  {
    id: "list-tenant-memberships",
    method: "get",
    path: "/api/tenants/memberships",
    summary: "Administrer les memberships du tenant actif",
    description: "Retourne le tenant actif et ses memberships enrichis des profils.",
    tags: ["Administration"],
  },
  {
    id: "mutate-tenant-membership",
    method: "post",
    path: "/api/tenants/memberships",
    summary: "Changer un role ou le tenant par defaut",
    description: "Execute l'action administrative `set-role` ou `set-default`.",
    tags: ["Administration"],
    body: { schema: tenantMembershipActionSchema, description: "Action de membership du tenant actif." },
  },
];

const directoryAndOrdersContracts: RouteContract[] = [
  {
    id: "mutate-products",
    method: "post",
    path: "/api/products",
    summary: "Creer ou mettre a jour un produit",
    description:
      "Cree un article du referentiel ou met a jour ses champs, y compris l'archivage. L'unite d'un article qui a des conditionnements de vente ne change pas : 409 PRODUCT_UNIT_HAS_PACKAGINGS, retirer d'abord ses conditionnements. A la creation, une reference laissee vide prend le format de la nomenclature de l'entreprise quand un administrateur l'a enregistree et activee et que l'article indique ce que ce format demande, sinon le numero automatique ; une reference ainsi formee ne contient que des majuscules, des chiffres, des tirets et le point decimal d'une mesure. Une reference deja prise repond 409, avec l'article qui la porte (PRODUCT_REFERENCE_TAKEN) quand il est lisible. La reference d'un article existant est figee : seul un administrateur la corrige, et un autre membre qui la change recoit 403 PRODUCT_REFERENCE_LOCKED, et sa reference inchangee n'est pas reecrite ; tout membre qui modifie la fiche en donne une a un article qui n'en a pas, et recoit 409 PRODUCT_REFERENCE_LOCKED si l'article en a recu une entre-temps. workbook_source_reference, le code du classeur sous lequel l'article a ete importe, ne s'ecrit qu'a null, par un administrateur (403 pour tout autre role, meme avec d'autres champs) : le prochain import de ce code propose alors un nouvel article.",
    tags: ["Catalogue"],
    body: { schema: productActionSchema, description: "Action produit discriminee." },
    success: [
      { status: "200", description: "Produit mis a jour." },
      { status: "201", description: "Produit cree." },
    ],
  },
  {
    id: "list-suppliers",
    method: "get",
    path: "/api/suppliers",
    summary: "Lister les fournisseurs",
    description:
      "Liste tous les fournisseurs actifs de l’entreprise active. La vue usage compte les bons de commande de cette entreprise liés au fournisseur demandé et retourne 404 si ce fournisseur est inconnu ou hors de l’entreprise active.",
    tags: ["Catalogue"],
    queryParameters: [
      { name: "view", schema: z.enum(["list", "usage"]), description: "Vue liste ou usage." },
      { name: "scope", schema: z.literal("active"), description: "Accepté pour compatibilité. La liste utilise toujours l’entreprise active." },
      { name: "id", schema: uuidSchema, description: "Identifiant fournisseur pour la vue usage." },
    ],
  },
  {
    id: "mutate-suppliers",
    method: "post",
    path: "/api/suppliers",
    summary: "Creer, modifier ou supprimer un fournisseur",
    description:
      "Cree ou met a jour un fournisseur, ou le supprime / archive selon les commandes liees.",
    tags: ["Catalogue"],
    body: { schema: supplierActionSchema, description: "Action fournisseur discriminee." },
    success: [
      { status: "200", description: "Fournisseur mis a jour ou retire." },
      { status: "201", description: "Fournisseur cree." },
    ],
  },
  {
    id: "mutate-delivery-sites",
    method: "post",
    path: "/api/delivery-sites",
    summary: "Supprimer, archiver ou restaurer un chantier",
    description:
      "Reserve aux administrateurs (403 sinon). delete supprime un chantier de l'entreprise active qu'aucun bon de commande ne cite, sinon l'archive. archive l'archive seulement, meme sans bon de commande. Aucun bon n'est modifie ni supprime. restore rend un chantier archive. mode indique ce qui a ete fait. 404 pour un chantier inconnu ou d'une autre entreprise.",
    tags: ["Catalogue"],
    body: { schema: deliverySiteActionSchema, description: "Action chantier." },
    success: [{ status: "200", description: "Chantier supprime, archive ou restaure.", schema: successResponseSchemaDefinition(
      "DeliverySiteActionResult", z.object({ id: uuidSchema, mode: z.enum(["deleted", "archived", "restored"]) }),
    ) }],
  },
  {
    id: "list-supply-types",
    method: "get",
    path: "/api/catalogue/supply-types",
    summary: "Lister les types de fourniture",
    description:
      "Retourne les types de fourniture du tenant, communs aux lignes de devis et aux articles du catalogue, avec le fournisseur que chacun prefere (preferred_supplier_id, preferred_supplier_name, null sans fournisseur prefere).",
    tags: ["Catalogue"],
  },
  {
    id: "create-supply-type",
    method: "post",
    path: "/api/catalogue/supply-types",
    summary: "Creer un type de fourniture",
    description:
      "Cree un type de fourniture (administrateur). Un nom deja pris par un type du tenant, a la casse, aux accents, a la ponctuation et au pluriel pres, est refuse.",
    tags: ["Catalogue"],
    body: { schema: createSupplyTypeSchema, description: "Nom du type de fourniture." },
    success: [{ status: "201", description: "Type de fourniture cree." }],
  },
  {
    id: "list-orders",
    method: "get",
    path: "/api/orders",
    summary: "Lister les bons de commande",
    description:
      "Vue page paginee avec filtres et tri globaux, lookups complets, inventaire compatible (list) ou export integral filtre (export, limite explicite de 10000 lignes). Les vues page, lookups, list et export portent sur l’entreprise active : ses commandes, ses fournisseurs et ses chantiers. La vue items lit les commandes demandées par identifiant, dans l’entreprise active (403 sinon).",
    tags: ["Achats"],
    success: [{ status: "200", description: "Commandes ou lignes avec quantités, unités, provenance et montants persistés.", rawJson: true,
      schema: { schemaName: "OrdersDirectoryResponse", schema: ordersDirectoryOutputSchema, io: "output" },
    }],
    headerParameters: [{
      name: "x-order-directory-scope",
      schema: z.string().regex(/^[0-9a-f]{64}$/),
      description: "Empreinte facultative de l’utilisateur et de l’entreprise du répertoire affiché. Pour page, lookups et export, une valeur différente de la session active produit 409. Les droits restent ceux de la session.",
    }],
    queryParameters: [
      { name: "view", schema: z.enum(["list", "page", "items", "lookups", "export"]), description: "Vue inventaire complet, page, lignes, lookups ou export filtre complet." },
      { name: "q", schema: z.string().max(200), description: "Recherche litterale de reference, insensible a la casse et aux accents." },
      { name: "page", schema: z.number().int().min(1).max(1000000), description: "Numero de page, a partir de 1 (view=page)." },
      { name: "size", schema: z.number().int().min(1).max(100), description: "Taille de page, 50 par defaut (view=page)." },
      { name: "sort", schema: z.enum(["created_at", "expected_delivery_date", "total_ht_cents", "reference"]), description: "Critere de tri global, creation par defaut." },
      { name: "direction", schema: z.enum(["asc", "desc"]), description: "Direction du tri, decroissante par defaut." },
      { name: "status", schema: z.array(z.enum(["draft", "sent", "confirmed", "received", "canceled"])).max(5), description: "Statuts retenus, parametre repete." },
      { name: "supplier_id", schema: uuidSchema, description: "Identifiant fournisseur." },
      { name: "delivery_site_id", schema: uuidSchema, description: "Identifiant chantier." },
      { name: "has_devis", schema: z.enum(["with", "without"]), description: "Presence ou absence de devis joint." },
      { name: "date_from", schema: dateOnlySchema, description: "Date minimale de creation incluse (UTC)." },
      { name: "date_to", schema: dateOnlySchema, description: "Date maximale de creation incluse (UTC)." },
      {
        name: "order_id",
        schema: z.array(uuidSchema),
        description: "Identifiants de commande pour la vue lignes.",
      },
    ],
  },
];

const estimateEmailDispatchContracts: RouteContract[] = [
  {
    id: "reconcile-estimate-email-dispatch",
    method: "post",
    path: "/api/estimates/{versionId}/email-dispatch/reconcile",
    summary: "Rapprocher un envoi email de devis",
    description:
      "Marque un dispatch email inconnu ou en echec comme envoye ou echoue apres rapprochement manuel.",
    tags: ["Estimate Versions"],
    pathParameters: [
      {
        name: "versionId",
        schema: uuidSchema,
        description: "Identifiant de la version de devis.",
      },
    ],
    body: {
      schema: z.object({
        dispatchId: uuidSchema,
        resolution: z.enum(["sent", "failed"]),
      }),
      description: "Identifiant du dispatch et resolution manuelle.",
    },
  },
];

export const baseAdditionalOpenApiOperationsRegistry: OpenApiOperationDefinition[] = [
  ...administrationContracts,
  ...importAndMembershipContracts,
  ...directoryAndOrdersContracts,
  ...catalogueImportContracts,
  ...affaireHubContracts,
  ...estimateEmailDispatchContracts,
].map(buildOpenApiRouteOperation);
