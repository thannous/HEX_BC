import { z } from "zod";

import { checkoutOffsetSchema, checkoutRevisionSchema, purchaseOrderCheckoutSchema, sharedCheckoutChargesSchema, shareCheckoutChargesSchema } from "@/lib/purchase-orders/checkout-contracts";

import type { MaterialRequestLineAlertCode } from "@/lib/material-requests/alerts";
import { affaireSupplyCostSchema } from "@/lib/material-requests/supply-cost-contracts";
import {
  MATERIAL_REQUEST_DELIVERY_PLACES,
  MATERIAL_REQUEST_FILE_MIME_TYPES,
  MATERIAL_REQUEST_FILE_REJECTION_REASONS,
  MATERIAL_REQUEST_IMPUTATIONS,
  MATERIAL_REQUEST_LINE_STATUSES,
  MATERIAL_REQUEST_MAX_FILES,
  MATERIAL_REQUEST_MAX_LINES,
  MATERIAL_REQUEST_PRODUCT_MATCHES,
  bulkUpdateMaterialRequestLinesSchema,
  createMaterialRequestLineArticleSchema,
  completeMaterialRequestFilesSchema,
  createMaterialRequestLinesSchema,
  createMaterialRequestSchema,
  createMaterialRequestTechnicianSchema,
  materialRequestLineInputSchema,
  linkMaterialRequestLineArticleSchema,
  materialRequestLineIdsSchema,
  prepareMaterialRequestFilesSchema,
  replaceMaterialRequestLinesSchema,
  updateMaterialRequestFileSchema,
  updateMaterialRequestLineSchema,
  updateMaterialRequestSchema,
  updateMaterialRequestTechnicianSchema,
  type MaterialRequest,
  type MaterialRequestArticleCandidate,
  type MaterialRequestArticleSummary,
  type MaterialRequestFile,
  type MaterialRequestFileUploads,
  type MaterialRequestLine,
  type MaterialRequestLineArticleResult,
  type MaterialRequestListItem,
  type MaterialRequestTechnician,
  type MaterialRequestUpdateResult,
} from "@/lib/material-requests/contracts";
import {
  MATERIAL_REQUEST_PHOTO_ANALYSIS_MAX_BYTES,
  materialRequestPhotoAnalysisInputSchema,
  type MaterialRequestPhotoAnalysis,
  type MaterialRequestPhotoAnalysisAvailability,
} from "@/lib/material-requests/photo-analysis";
import { materialRequestQuoteComparisonSchema, quoteComparisonSettingsSchema } from "@/lib/material-requests/quote-comparison";
import { materialRequestWorkbookPreviewSchema } from "@/lib/material-requests/workbook-preview-contract";
import {
  LINE_SUPPLIER_REASONS,
  productPreferredSupplierSchema,
  retainLineSuppliersSchema,
  saveArticleSupplierItemSchema,
  supplyTypePreferredSupplierSchema,
  type ArticleSupplierItem,
  type ArticleSupplierItemSaved,
  type ArticleSuppliers,
  type LineSupplierProposal,
  type LineSupplierProposals,
  type LineSupplierReference,
  type RetainLineSuppliersResult,
} from "@/lib/material-requests/supplier-contracts";
import {
  MATERIAL_REQUEST_QUOTE_FILE_MIME_TYPES,
  MATERIAL_REQUEST_QUOTE_MAX_FILES,
  MATERIAL_REQUEST_QUOTE_MESSAGE_MAX,
  MATERIAL_REQUEST_QUOTE_STATUSES,
  createQuoteSchema,
  updateQuoteSchema,
  type MaterialRequestQuote,
  type MaterialRequestQuoteRetained,
} from "@/lib/material-requests/quote-contracts";
import {
  MATERIAL_REQUEST_ORDER_NOT_READY_REASONS,
  createMaterialRequestOrdersSchema,
  type MaterialRequestOrdersCreated,
  type MaterialRequestOrdersSummary,
} from "@/lib/material-requests/order-contracts";
import type { SupplyTypeListItem } from "@/lib/catalogue/supply-types";
import {
  createProductPackagingSchema,
  updateProductPackagingSchema,
  type ProductPackagings,
} from "@/lib/catalogue/packagings";
import {
  confirmPurchaseOrderSchema,
  purchaseOrderPricePerSchema,
  receivePurchaseOrderSchema,
  type PurchaseOrderConfirmed,
  type PurchaseOrderReceived,
} from "@/lib/purchase-orders/lifecycle-contracts";
import type { PurchaseOrderPricePer } from "@/lib/purchase-orders/line-kinds";
import type { PurchaseOrderSent } from "@/lib/purchase-orders/send";
import { sendPurchaseOrderSchema } from "@/lib/purchase-orders/send-contracts";
import {
  consultationTemplateInputSchema,
  type ConsultationTemplateRecord,
  type ConsultationTemplates,
} from "@/lib/material-requests/consultation-template-contracts";
import {
  jsonBody, jsonResponse, pathParameter, queryParameter, schemaDefinition,
  successResponseSchemaDefinition, type OpenApiOperationDefinition, type OpenApiResponseDefinition,
} from "@/lib/openapi/registry-helpers";

// TI-690: material requests of an affaire and the tenant's technicians. The record schemas restate the
// contract types of src/lib/material-requests/contracts.ts; their annotations fail to compile if they drift.

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const timestamp = z.string();
// How many units a price is for (TI-691): a price stays in whole cents.
const pricePer: z.ZodType<PurchaseOrderPricePer> = purchaseOrderPricePerSchema;

const technician: z.ZodType<MaterialRequestTechnician> = z.object({
  id: uuid, name: z.string(), current_project_id: uuid.nullable(), is_active: z.boolean(),
});
const requestShape = {
  id: uuid, project_id: uuid, technician_id: uuid.nullable(), requested_on: date, needed_on: date.nullable(),
  delivery_place: z.enum(MATERIAL_REQUEST_DELIVERY_PLACES).nullable(), is_urgent: z.boolean(),
  presumed_material: z.string().nullable(), material_confirmed: z.boolean(), presumed_supplier_id: uuid.nullable(),
  supplier_confirmed: z.boolean(), source_text: z.string().nullable(), note: z.string().nullable(),
  created_at: timestamp, updated_at: timestamp,
};
const request: z.ZodType<MaterialRequest> = z.object(requestShape);
const summaryShape = {
  ...requestShape, technician_name: z.string().nullable(), line_count: z.number().int().min(0),
  validated_line_count: z.number().int().min(0), file_count: z.number().int().min(0),
};
// TI-691: the lines no standing purchase order holds yet, and whether one holds any.
const listItem: z.ZodType<MaterialRequestListItem> = z.object({
  ...summaryShape, to_order_line_count: z.number().int().min(0).nullable(), has_orders: z.boolean(),
});
// Images and PDFs can also belong to a supplier quote.
const file = z.object({
  id: uuid, request_id: uuid, quote_id: uuid.nullable(), file_name: z.string(), mime_type: z.enum(MATERIAL_REQUEST_FILE_MIME_TYPES),
  byte_size: z.number().int().positive(), rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  created_at: timestamp,
});
const quoteFile: z.ZodType<MaterialRequestFile> = file.extend({ mime_type: z.enum(MATERIAL_REQUEST_QUOTE_FILE_MIME_TYPES) });
const line: z.ZodType<MaterialRequestLine> = z.object({
  id: uuid, request_id: uuid, position: z.number().int().positive(), original_text: z.string().nullable(),
  quantity: z.number().positive().nullable(), quantity_doubtful: z.boolean(), unit: z.string().nullable(),
  dimension: z.string().nullable(), no_dimension: z.boolean(), product_type: z.string().nullable(),
  material: z.string().nullable(), material_precision: z.string().nullable(), reference: z.string().nullable(),
  supplier_id: uuid.nullable(), zone: z.string().nullable(), imputation: z.enum(MATERIAL_REQUEST_IMPUTATIONS),
  overhead_category: z.string().nullable(), duplicate_acknowledged: z.boolean(),
  status: z.enum(MATERIAL_REQUEST_LINE_STATUSES), validated_at: timestamp.nullable(),
  product_id: uuid.nullable(), product_match: z.enum(MATERIAL_REQUEST_PRODUCT_MATCHES).nullable(),
  unit_price_ht_cents: z.number().int().min(0).nullable(), price_per: pricePer, price_quote_id: uuid.nullable(),
});
const articleSummary: z.ZodType<MaterialRequestArticleSummary> = z.object({
  id: uuid, reference: z.string().nullable(), designation: z.string(), product_type: z.string().nullable(),
  material: z.string().nullable(), dimensions: z.string().nullable(), unit: z.string().nullable(),
  catalogue_status: z.enum(["draft", "validated"]), created_from_material_request: z.boolean(),
  supply_type_name: z.string().nullable(),
  // TI-690: the article's usual sale packaging, null when it has none.
  usual_packaging: z.object({ label: z.string(), quantity: z.number().positive(), unit: z.string() }).nullable(),
});
const candidate: z.ZodType<MaterialRequestArticleCandidate> = z.object({
  article: articleSummary, score: z.number().int().min(0).max(100), via: z.enum(["reference", "alias", "ranked"]),
  reasons: z.array(z.string()), warnings: z.array(z.string()),
});
const articleResult: z.ZodType<MaterialRequestLineArticleResult> = z.object({
  line, article: articleSummary, alias_learned: z.string().nullable(),
});
const uploads: z.ZodType<MaterialRequestFileUploads> = z.object({
  uploads: z.array(z.object({
    file: z.object({ id: uuid, file_name: z.string(), mime_type: z.enum(MATERIAL_REQUEST_FILE_MIME_TYPES), byte_size: z.number().int().positive() }),
    path: z.string(),
    token: z.string(),
  })),
});
const updateResult: z.ZodType<MaterialRequestUpdateResult> = z.object({ request, reopened_line_ids: z.array(uuid) });
// TI-691: suppliers of the lines (src/lib/material-requests/supplier-contracts.ts).
const supplierReference: z.ZodType<LineSupplierReference> = z.object({
  supplier_sku: z.string().nullable(), product_url: z.string().nullable(),
});
const supplierProposal: z.ZodType<LineSupplierProposal> = z.object({
  supplier_id: uuid, supplier_name: z.string(), reason: z.enum(LINE_SUPPLIER_REASONS), confirmed: z.boolean(),
  supplier_sku: z.string().nullable(), product_url: z.string().nullable(),
});
const retainedSuppliers: z.ZodType<RetainLineSuppliersResult> = z.object({ lines: z.array(line), skipped: z.array(uuid) });
const supplierProposals: z.ZodType<LineSupplierProposals> = z.object({
  lines: z.record(z.string(), supplierProposal.nullable()),
  references: z.record(z.string(), supplierReference),
});
const articleSupplierItem: z.ZodType<ArticleSupplierItem> = z.object({
  id: uuid, supplier_id: uuid, supplier_name: z.string(), supplier_sku: z.string().nullable(),
  product_url: z.string().nullable(), is_active: z.boolean(), reference_needs_review: z.boolean(), has_price: z.boolean(),
});
const articleSuppliers: z.ZodType<ArticleSuppliers> = z.object({
  items: z.array(articleSupplierItem), preferred_supplier_id: uuid.nullable(),
});
const articleSupplierSaved: z.ZodType<ArticleSupplierItemSaved> = z.object({
  item: articleSupplierItem, preferred_supplier_id: uuid.nullable(),
});
// TI-691: quotes of a request (src/lib/material-requests/quote-contracts.ts).
const quote: z.ZodType<MaterialRequestQuote> = z.object({
  id: uuid, request_id: uuid, supplier_id: uuid, supplier_name: z.string(), status: z.enum(MATERIAL_REQUEST_QUOTE_STATUSES),
  with_references: z.boolean(), message: z.string(), requested_at: timestamp, received_at: timestamp.nullable(),
  amount_ht_cents: z.number().int().min(0).nullable(), shipping_ht_cents: z.number().int().min(0).nullable(),
  discount_ht_cents: z.number().int().min(0).nullable(), notes: z.string().nullable(), retained_at: timestamp.nullable(),
  closed_at: timestamp.nullable(),
  lines: z.array(z.object({ line_id: uuid, unit_price_ht_cents: z.number().int().min(0).nullable(), price_per: pricePer })),
  files: z.array(quoteFile),
});
const quoteRetained: z.ZodType<MaterialRequestQuoteRetained> = z.object({
  item: quote, lines: z.array(line), closed_quote_ids: z.array(uuid),
});
// TI-691, delivery 3a: purchase orders from a request (src/lib/material-requests/order-contracts.ts).
const ordersSummary: z.ZodType<MaterialRequestOrdersSummary> = z.object({
  ready_line_ids: z.array(uuid),
  not_ready: z.array(z.object({ line_id: uuid, reason: z.enum(MATERIAL_REQUEST_ORDER_NOT_READY_REASONS) })),
  ordered: z.array(z.object({
    line_id: uuid, purchase_order_id: uuid, purchase_order_reference: z.string(), status: z.string(), can_open: z.boolean(),
  })),
  orders: z.array(z.object({
    id: uuid, reference: z.string(), supplier_name: z.string(), status: z.string(), total_ht_cents: z.number().int(),
    line_count: z.number().int().min(0), can_open: z.boolean(),
  })),
  can_create: z.boolean(),
});
const ordersCreated: z.ZodType<MaterialRequestOrdersCreated> = z.object({
  orders: z.array(z.object({
    id: uuid, reference: z.string(), supplier_name: z.string(), status: z.string(), line_count: z.number().int().min(1),
    total_ht_cents: z.number().int().min(0),
  })),
  replayed: z.boolean(),
});
const supplyTypeItem: z.ZodType<SupplyTypeListItem> = z.object({
  id: uuid, code: z.string(), name: z.string(), preferred_supplier_id: uuid.nullable(),
  preferred_supplier_name: z.string().nullable(),
});
const detailShape = {
  request, technician: technician.nullable(), files: z.array(file), lines: z.array(line),
  articles: z.record(z.string(), articleSummary),
};
const deleted = z.object({ deleted: z.literal(true) });
// The AI reading of a photo (src/lib/material-requests/photo-analysis.ts).
const photoAnalysisAvailability: z.ZodType<MaterialRequestPhotoAnalysisAvailability> = z.object({
  status: z.enum(["disabled", "unavailable", "available"]), message: z.string(),
});
const photoAnalysis: z.ZodType<MaterialRequestPhotoAnalysis> = z.object({
  file_id: uuid, lines: z.array(materialRequestLineInputSchema), model: z.string(),
});

// Every alert code, by construction: a code added to alerts.ts fails to compile here until it is listed.
const alertCodes: Record<MaterialRequestLineAlertCode, true> = {
  quantity_missing: true, quantity_doubtful: true, unit_missing: true, type_missing: true, dimension_missing: true,
  material_missing: true, material_unconfirmed: true, material_conflict: true, possible_duplicate: true,
};
const alertCode = z.enum(Object.keys(alertCodes) as [MaterialRequestLineAlertCode, ...MaterialRequestLineAlertCode[]]);

const failure = schemaDefinition("ApiMaterialRequestError", z.object({
  ok: z.literal(false),
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
}), "output");
const blocked = schemaDefinition("ApiMaterialRequestLinesBlocked", z.object({
  ok: z.literal(false),
  error: z.object({
    code: z.literal("MATERIAL_REQUEST_LINES_BLOCKED"),
    message: z.string(),
    details: z.object({
      blocked: z.array(z.object({ id: uuid, codes: z.array(alertCode).min(1) })).min(1),
    }),
  }),
}), "output");

const fileRejected = schemaDefinition("ApiMaterialRequestFileRejected", z.object({
  ok: z.literal(false),
  error: z.object({
    code: z.literal("MATERIAL_REQUEST_FILE_REJECTED"),
    message: z.string(),
    details: z.object({
      rejected: z.array(z.object({ id: uuid, reason: z.enum(MATERIAL_REQUEST_FILE_REJECTION_REASONS) })).min(1),
    }),
  }),
}), "output");

const success = (name: string, description: string, data: z.ZodType) =>
  jsonResponse(description, successResponseSchemaDefinition(name, data));
const refusal = (description: string): OpenApiResponseDefinition => jsonResponse(description, failure);
const readRefusals = {
  "403": refusal("FORBIDDEN : l'affaire n'est lisible que par son propriétaire, un administrateur ou un directeur."),
  "404": refusal("NOT_FOUND : affaire d'un autre tenant ou archivée, ou identifiant d'une autre affaire."),
};
const writeRefusals = {
  "403": refusal("FORBIDDEN : l'écriture demande le propriétaire de l'affaire ou un administrateur, avec le rôle admin ou engineer."),
  "404": readRefusals["404"],
};

// TI-691: the consultation message templates, the member's own and the company's (consultation-template.ts).
const consultationTemplates = "/api/consultation-message-templates";
const templateRecord: z.ZodType<ConsultationTemplateRecord> = z.object({ message_template: z.string(), line_template: z.string() });
const templatesRead: z.ZodType<ConsultationTemplates> = z.object({
  tenant_id: uuid, personal: templateRecord.nullable(), company: templateRecord.nullable(), can_edit_company: z.boolean(), available: z.boolean(),
});
const templateInput = jsonBody({
  name: "ConsultationTemplateInput",
  description: "Les deux textes, enregistrés ensemble. Le message contient {lignes} une fois et la ligne {désignation} ; les autres champs peuvent se répéter ; 2000 et 300 caractères au plus, jamais vides. Ni tenant ni membre : la base les fixe.",
  schema: consultationTemplateInputSchema,
});
const templateInvalid = refusal("CONSULTATION_TEMPLATE_INVALID : modèle vide, trop long, sans {lignes} ou {désignation}, ou avec {lignes} écrit deux fois ; le message dit quoi corriger. Rien n'est écrit.");
const templateTags = ["Demandes de matériel"];
const templateTenant = queryParameter({
  name: "tenant_id", description: "Entreprise dont les textes ont été lus (tenant_id de la lecture). Absent : l'entreprise active.",
  schemaName: "ConsultationTemplateTenant", schema: uuid.optional(),
});
const templateTenantChanged = refusal("CONSULTATION_TEMPLATE_TENANT_CHANGED : tenant_id n'est plus l'entreprise active de l'appelant. Rien n'est écrit.");

const project = pathParameter({ name: "projectId", description: "Affaire du tenant actif.", schemaName: "MaterialRequestProjectId", schema: uuid });
const requestId = pathParameter({ name: "requestId", description: "Demande de cette affaire.", schemaName: "MaterialRequestId", schema: uuid });
const lineId = pathParameter({ name: "lineId", description: "Ligne de cette demande.", schemaName: "MaterialRequestLineId", schema: uuid });
const fileId = pathParameter({ name: "fileId", description: "Original ou fichier d'un devis de cette demande.", schemaName: "MaterialRequestFileId", schema: uuid });
const quoteId = pathParameter({ name: "quoteId", description: "Devis de cette demande.", schemaName: "MaterialRequestQuoteId", schema: uuid });
const productId = pathParameter({ name: "productId", description: "Article du tenant actif.", schemaName: "MaterialRequestProductId", schema: uuid });
const aliasId = pathParameter({ name: "aliasId", description: "Nom usuel de cet article.", schemaName: "ProductAliasId", schema: uuid });
const packagingId = pathParameter({ name: "packagingId", description: "Conditionnement de vente de cet article.", schemaName: "ProductPackagingId", schema: uuid });
const supplyTypeId = pathParameter({ name: "supplyTypeId", description: "Type de fourniture du tenant actif.", schemaName: "SupplyTypeId", schema: uuid });
const technicianId = pathParameter({ name: "technicianId", description: "Technicien du tenant actif.", schemaName: "MaterialRequestTechnicianId", schema: uuid });

const base = "/api/affaires/{projectId}/material-requests";
const one = `${base}/{requestId}`;
const technicians = "/api/material-request-technicians";
const tags = ["Demandes de matériel"];

// TI-691, delivery 3b-1: ordering and receiving an order of an affaire (src/lib/purchase-orders/lifecycle-contracts.ts).
const purchaseOrderId = pathParameter({ name: "id", description: "Bon de commande d'une affaire, lisible par l'appelant.", schemaName: "PurchaseOrderLifecycleId", schema: uuid });
const orderConfirmed: z.ZodType<PurchaseOrderConfirmed> = z.object({
  id: uuid, status: z.literal("confirmed"), edit_revision: z.number().int().min(0), order_date: date,
  // AAAA-MM-JJ, or « TBD » for a delivery still to be determined (the draft editor's value).
  expected_delivery_date: z.string().nullable(), total_ht_cents: z.number().int(), total_tax_cents: z.number().int(),
  total_ttc_cents: z.number().int(),
});
const orderReceived: z.ZodType<PurchaseOrderReceived> = z.object({
  id: uuid, status: z.literal("received"), edit_revision: z.number().int().min(0),
});
// The send of a draft order to its supplier by e-mail (src/lib/purchase-orders/send-contracts.ts).
const orderSent: z.ZodType<PurchaseOrderSent> = z.object({
  send: z.object({
    id: uuid, status: z.enum(["sending", "sent", "failed", "unconfirmed"]), recipient: z.string(), subject: z.string(),
    redirected: z.boolean(), requested_by_name: z.string().nullable(), requested_at: z.string(), settled_at: z.string().nullable(),
  }),
  order: z.object({
    id: uuid, status: z.enum(["draft", "sent", "confirmed", "received", "canceled"]), edit_revision: z.number().int().min(0),
  }),
  replayed: z.boolean(),
});
const lifecycleRights = refusal("FORBIDDEN : seuls l'auteur du bon et les administrateurs, avec le rôle admin ou engineer, l'écrivent.");
const lifecycleNotFound = refusal("NOT_FOUND : bon introuvable ou illisible pour l'appelant.");
const lifecycleTags = ["Achats"];
const linesData = z.object({ lines: z.array(line) });
const articleRule = "Rattacher, changer ou retirer l'article d'une ligne validée la ramène en brouillon.";
const linePriced = refusal("MATERIAL_REQUEST_LINE_PRICED : la ligne a un devis retenu, sans retour possible dans cette livraison ; son fournisseur est celui du devis, ce qu'elle commande (article, type, dimension ou sans dimension, matière, précision, référence, unité, quantité) ne change plus, et elle ne se supprime plus seule (sa demande, si). Refusé seul ou dans une sélection, rien n'est écrit ; zone, imputation, mots du technicien, doute sur la quantité et doublon vu restent modifiables. details : line_ids, positions.");
const quoteBusy = "MATERIAL_REQUEST_QUOTE_BUSY : une autre modification était en cours (la base a levé un interblocage) ; rien n'est écrit, réessayer.";
const quoteReadOnly = refusal("MATERIAL_REQUEST_QUOTE_READ_ONLY : le devis est retenu ou clos ; il ne se modifie plus, ses fichiers compris. details.status.");
const lineOrdered = "MATERIAL_REQUEST_LINE_ORDERED : la ligne est dans un bon de commande qui n'est pas annulé ; elle ne revient pas en brouillon, ni rouverte ni par une modification de ce qu'elle dit (zone, imputation, mots du technicien) : « La ligne N est dans le bon C-… : elle ne peut plus être rouverte. » Rien n'est écrit, même dans une sélection. details : line_ids, positions, references.";
const draftRule = "Modifier ce que dit une ligne validée (tout sauf duplicate_acknowledged et supplier_id, le fournisseur d'achat choisi par le bureau) la ramène en brouillon ; renvoyer les mêmes valeurs ne change rien.";
// Sale packagings of an article (src/lib/catalogue/packagings.ts): informative, never read by a quantity or a price.
const productPackagings: z.ZodType<ProductPackagings> = z.object({
  items: z.array(z.object({ id: uuid, label: z.string(), quantity: z.number().positive(), is_usual: z.boolean(), unit: z.string() })),
  can_edit: z.boolean(),
});
const packagingRule = "Un conditionnement est un libellé (1 à 80 caractères, espaces retirés) et une quantité strictement positive, trois décimales au plus, exprimée dans l'unité de l'article (« Barre » et 6 pour une barre de 6 m d'un article au mètre linéaire), que le conditionnement garde (unit) : l'unité d'un article qui a des conditionnements ne change plus tant qu'ils existent (PRODUCT_UNIT_HAS_PACKAGINGS à la modification de l'article). Purement informatif : aucune quantité, aucun prix, devis, bon ni demande ne le lit. Droits : ceux de la modification de l'article, dans le tenant actif. La réponse est la liste entière, dans l'ordre d'ajout.";
const packagingDuplicate = "CONFLICT : « Ce conditionnement existe déjà pour cet article. » (même libellé, casse et accents ignorés, et même quantité), ou un autre conditionnement a été marqué usuel au même moment ; rien n'est écrit.";
const catalogueEditorRefusals = {
  "403": refusal("FORBIDDEN : réservé aux administrateurs et aux ingénieurs ; un ingénieur ne modifie que les articles qu'il a ajoutés, sauf si un administrateur a ouvert la base commune (TI-689)."),
  "404": refusal("NOT_FOUND : article ou fournisseur d'un autre tenant, ou inconnu."),
};

export const materialRequestOperations: OpenApiOperationDefinition[] = [
  {
    tags: templateTags, method: "get", path: consultationTemplates, summary: "Lire les modèles du message de consultation",
    description: "Le modèle personnel de l'appelant dans son tenant actif et le modèle général de l'entreprise (null quand il n'y en a pas), sans leur auteur. tenant_id : l'entreprise lue, à renvoyer avec chaque écriture. Le message suit le modèle personnel, sinon celui de l'entreprise, sinon le message d'origine. can_edit_company : l'appelant administre son tenant actif. available : false tant que les modèles ne sont pas installés dans la base lue (migration non appliquée) ; aucun modèle n'existe alors et le message d'origine s'applique.",
    responses: {
      "200": success("ApiConsultationTemplates", "Modèles en vigueur.", templatesRead),
      "500": refusal("CONSULTATION_TEMPLATE_READ_FAILED : la lecture a échoué côté serveur ; rien n'est remplacé par le message d'origine."),
    },
  },
  {
    tags: templateTags, method: "put", path: `${consultationTemplates}/personal`, summary: "Enregistrer son modèle de message de consultation",
    description: "Remplace le modèle personnel de l'appelant dans son tenant actif ; personne d'autre ne le lit ni ne le modifie. Les consultations déjà enregistrées gardent leur texte.",
    requestBody: templateInput,
    parameters: [templateTenant],
    responses: { "200": success("ApiConsultationTemplatePersonalSaved", "Modèle enregistré.", z.object({ personal: templateRecord })), "400": templateInvalid, "409": templateTenantChanged },
  },
  {
    tags: templateTags, method: "delete", path: `${consultationTemplates}/personal`, summary: "Rétablir le modèle par défaut",
    description: "Supprime le modèle personnel de l'appelant (sans effet s'il n'y en a pas) : le modèle de l'entreprise s'applique, sinon le message d'origine.",
    parameters: [templateTenant],
    responses: { "200": success("ApiConsultationTemplatePersonalReset", "Modèle personnel supprimé.", z.object({ personal: z.null() })), "409": templateTenantChanged },
  },
  {
    tags: templateTags, method: "put", path: `${consultationTemplates}/company`, summary: "Enregistrer le modèle de message de l'entreprise",
    description: "Réservé aux administrateurs du tenant actif (rôle de leur adhésion ; un administrateur global sans ce rôle est refusé). Remplace le modèle général, appliqué aux membres sans modèle personnel ; leurs modèles personnels ne changent pas.",
    requestBody: templateInput,
    parameters: [templateTenant],
    responses: {
      "200": success("ApiConsultationTemplateCompanySaved", "Modèle de l'entreprise enregistré.", z.object({ company: templateRecord })),
      "400": templateInvalid,
      "403": refusal("TENANT_CONSULTATION_MESSAGE_TEMPLATE_ADMIN_ONLY : seuls les administrateurs du tenant actif modifient son modèle."),
      "409": templateTenantChanged,
    },
  },
  {
    tags: templateTags, method: "delete", path: `${consultationTemplates}/company`, summary: "Rétablir le message d'origine pour l'entreprise",
    description: "Réservé aux administrateurs du tenant actif. Supprime le modèle général (sans effet s'il n'y en a pas) : les membres sans modèle personnel reçoivent le message d'origine.",
    parameters: [templateTenant],
    responses: {
      "200": success("ApiConsultationTemplateCompanyReset", "Modèle de l'entreprise supprimé.", z.object({ company: z.null() })),
      "403": refusal("TENANT_CONSULTATION_MESSAGE_TEMPLATE_ADMIN_ONLY : seuls les administrateurs du tenant actif modifient son modèle."),
      "409": templateTenantChanged,
    },
  },
  {
    tags, method: "get", path: base, summary: "Lister les demandes de matériel d'une affaire",
    description: "Demandes de l'affaire, la plus récente d'abord, avec leurs compteurs, les techniciens du tenant et le droit d'écriture de l'appelant.",
    parameters: [project],
    responses: {
      "200": success("ApiMaterialRequestList", "Demandes de l'affaire.", z.object({ items: z.array(listItem), technicians: z.array(technician), canWrite: z.boolean() })),
      ...readRefusals,
    },
  },
  {
    tags, method: "post", path: base, summary: "Enregistrer une demande de matériel",
    description: "Crée la demande au nom de l'appelant. Technicien et fournisseur présumé doivent appartenir au tenant actif ; une confirmation exige la valeur qu'elle confirme.",
    parameters: [project],
    requestBody: jsonBody({ name: "MaterialRequestCreate", description: "En-tête de la demande ; chaque champ est facultatif.", schema: createMaterialRequestSchema }),
    responses: { "201": success("ApiMaterialRequestCreated", "Demande créée, sans ligne ni original.", z.object(detailShape)), ...writeRefusals },
  },
  {
    tags, method: "get", path: one, summary: "Ouvrir une demande de matériel",
    description: "La demande, son technicien, ses originaux, ses lignes dans l'ordre, le résumé de chaque article rattaché à une ligne (articles, par identifiant), les matières connues du catalogue du tenant et ses fournisseurs actifs. photoAnalysis dit à qui peut écrire si l'analyse IA des photos peut lui être proposée : disabled (instance sans IA, rien n'est proposé), unavailable (forfait ChatGPT à connecter, message à afficher) ou available ; null pour un lecteur.",
    parameters: [project, requestId],
    responses: {
      "200": success("ApiMaterialRequestDetail", "Demande et listes de choix.", z.object({
        ...detailShape, canWrite: z.boolean(), materialOptions: z.array(z.string()),
        // label: what a picker shows, the name with what tells two suppliers of the same name apart (TI-691).
        supplierOptions: z.array(z.object({ id: uuid, name: z.string(), label: z.string() })),
        // Whether the screen may offer the AI reading of the photos; null for a reader.
        photoAnalysis: photoAnalysisAvailability.nullable(),
      })),
      ...readRefusals,
    },
  },
  {
    tags, method: "patch", path: one, summary: "Modifier l'en-tête d'une demande",
    description: "Seuls les champs envoyés changent. Changer ou vider la matière ou le fournisseur présumé retire sa confirmation ; une confirmation envoyée avec la nouvelle valeur est enregistrée après elle. Renvoyer la même valeur conserve la confirmation. Une confirmation porte sur la valeur vue par son auteur : envoyée avec la valeur, elle ne confirme que celle-ci ; envoyée seule, elle confirme la valeur enregistrée, sauf si expected_presumed_material ou expected_presumed_supplier_id (facultatifs) précise la valeur affichée, auquel cas rien n'est écrit si elle a changé. La matière est facultative : changer, vider ou ne plus confirmer la matière présumée laisse validées les lignes validées, et reopened_line_ids est un tableau vide (conservé pour les clients existants).",
    parameters: [project, requestId],
    requestBody: jsonBody({ name: "MaterialRequestUpdate", description: "Au moins un champ.", schema: updateMaterialRequestSchema }),
    responses: {
      "200": success("ApiMaterialRequestUpdated", "Demande enregistrée et lignes ramenées en brouillon.", updateResult),
      ...writeRefusals,
      "409": refusal("MATERIAL_REQUEST_PRESUMPTION_CHANGED : la matière ou le fournisseur présumé a été modifié entre-temps ; la confirmation n'est pas enregistrée, recharger la demande."),
    },
  },
  {
    tags, method: "delete", path: one, summary: "Supprimer une demande",
    description: "Supprime la demande, ses lignes et ses originaux, octets compris. Refusé tant qu'un bon de commande qui n'est pas annulé porte une de ses lignes (TI-691) : rien n'est supprimé, originaux compris.",
    parameters: [project, requestId],
    responses: {
      "200": success("ApiMaterialRequestDeleted", "Demande supprimée.", deleted), ...writeRefusals,
      "409": refusal("MATERIAL_REQUEST_ORDERED : des lignes sont dans un bon de commande qui n'est pas annulé ; l'annuler ou supprimer le brouillon d'abord. details.references."),
    },
  },
  {
    tags, method: "post", path: `${one}/files`, summary: "Préparer le dépôt d'originaux",
    description: `Les originaux ne passent pas par l'application : le navigateur les envoie au stockage. Cet appel vérifie ce qui est annoncé (de 1 à ${MATERIAL_REQUEST_MAX_FILES} fichiers Excel (.xlsx), PDF ou images JPEG, PNG ou WebP de 20 Mo au plus, nom et type concordants, ${MATERIAL_REQUEST_MAX_FILES} originaux conservés par demande), enregistre une ligne invisible par fichier et signe un envoi par fichier avec la session de l'appelant, sans écrasement possible. Le navigateur envoie ensuite chaque fichier avec uploadToSignedUrl(path, token, fichier) sur le bucket material-requests, puis appelle files/complete. Un seul fichier refusé refuse le lot. Avec quote_id (TI-691), le lot répond à un devis de cette demande encore demandé ou reçu : PDF ou images, ${MATERIAL_REQUEST_QUOTE_MAX_FILES} fichiers conservés par devis, à part des originaux, listés avec le devis et jamais parmi les originaux ; même chemin de stockage (tenant/affaire/demande/fichier/nom).`,
    parameters: [project, requestId],
    requestBody: jsonBody({ name: "MaterialRequestFilesPrepare", description: "Nom, type déclaré et taille de chaque fichier ; quote_id pour la réponse d'un devis.", schema: prepareMaterialRequestFilesSchema }),
    responses: {
      "201": success("ApiMaterialRequestFilesPrepared", "Un envoi signé par fichier, valable deux heures.", uploads),
      ...writeRefusals,
      "404": refusal("NOT_FOUND : affaire, demande ou devis d'ailleurs."),
      "409": quoteReadOnly,
      "413": refusal("PAYLOAD_TOO_LARGE : un fichier annoncé dépasse 20 Mo."),
      "422": refusal(`MATERIAL_REQUEST_HEIC_UNSUPPORTED : photo HEIC, à convertir en JPEG avant l'envoi (l'écran le fait). MATERIAL_REQUEST_FILE_LIMIT : la demande garderait plus de 12 originaux. MATERIAL_REQUEST_QUOTE_FILE_LIMIT : le devis garderait plus de ${MATERIAL_REQUEST_QUOTE_MAX_FILES} fichiers. MATERIAL_REQUEST_UPLOADS_PENDING : plus de 24 fichiers attendraient leurs octets sur cette demande.`),
    },
  },
  {
    tags, method: "post", path: `${one}/files/complete`, summary: "Terminer le dépôt d'originaux",
    description: "Vérifie dans le stockage chaque fichier préparé : présent, de la taille annoncée, et conforme au format annoncé. Les images et PDF sont vérifiés par leur signature et un .xlsx par les entrées de classeur dans son archive. Tout ou rien : si un fichier échoue, aucun du lot n'est conservé (lignes et octets retirés) ; sinon le lot devient visible en une seule écriture. Un original n'est listé, compté et servi qu'après cet appel. Un fichier déjà conservé, nommé à nouveau, est retourné sans être relu.",
    parameters: [project, requestId],
    requestBody: jsonBody({ name: "MaterialRequestFilesComplete", description: "Identifiants reçus à la préparation.", schema: completeMaterialRequestFilesSchema }),
    responses: {
      "200": success("ApiMaterialRequestFilesCompleted", "Originaux conservés, dans l'ordre demandé.", z.object({ files: z.array(file) })),
      ...writeRefusals,
      "409": refusal("MATERIAL_REQUEST_UPLOAD_CHANGED : un fichier du lot a été annulé entre-temps ; ceux déjà visibles le restent, recharger la demande. MATERIAL_REQUEST_QUOTE_READ_ONLY : le devis du lot a été retenu ou clos pendant l'envoi ; le lot est retiré."),
      "422": jsonResponse("MATERIAL_REQUEST_FILE_REJECTED : chaque fichier refusé et sa raison (missing, size, type) ; aucun du lot n'est conservé. Même statut, code MATERIAL_REQUEST_FILE_LIMIT, sans details.rejected, quand le lot ferait dépasser 12 originaux (MATERIAL_REQUEST_QUOTE_FILE_LIMIT : les fichiers de son devis) : il est alors écarté en entier.", fileRejected),
    },
  },
  {
    tags, method: "get", path: `${one}/files/{fileId}`, summary: "Lire un original ou le fichier d'un devis",
    description: "Octets d'un original (image, PDF ou Excel) ou d'un fichier de devis, servis par l'application à qui peut lire l'affaire : aucune URL signée. Réponse privée, non stockable, sans détection de type, avec le type vérifié au dépôt. Une image est servie inline ; un PDF ou un Excel l'est en pièce jointe (Content-Disposition: attachment), jamais affiché directement dans l'origine de l'application. Un fichier dont les octets ne sont pas conservés répond 404.",
    parameters: [project, requestId, fileId],
    responses: {
      "200": { description: "Fichier d'origine, jamais réécrit.", contents: MATERIAL_REQUEST_FILE_MIME_TYPES.map((contentType) => ({ contentType })) },
      ...readRefusals,
    },
  },
  {
    tags, method: "patch", path: `${one}/files/{fileId}`, summary: "Tourner un original",
    description: "Rotation d'affichage par quarts de tour pour une image ; les octets conservés ne changent pas. La rotation d’un PDF ou d’un fichier Excel répond 400. Le fichier d'un devis retenu ou clos ne tourne plus.",
    parameters: [project, requestId, fileId],
    requestBody: jsonBody({ name: "MaterialRequestFileUpdate", description: "Rotation en degrés.", schema: updateMaterialRequestFileSchema }),
    responses: {
      "200": success("ApiMaterialRequestFileUpdated", "Rotation enregistrée.", z.object({ file })),
      ...writeRefusals,
      "400": refusal("BAD_REQUEST : la rotation est réservée aux images."),
      "409": quoteReadOnly,
    },
  },
  {
    tags, method: "delete", path: `${one}/files/{fileId}`, summary: "Supprimer un original",
    description: "Retire l'original de toute lecture, puis supprime ses octets et sa ligne. Vaut aussi pour un fichier préparé mais pas encore conservé : c'est ainsi qu'un dépôt s'annule, et un envoi encore en cours n'aboutit plus. Le fichier d'un devis se supprime de même tant que le devis est demandé ou reçu ; il reste une fois le devis retenu ou clos.",
    parameters: [project, requestId, fileId],
    responses: { "200": success("ApiMaterialRequestFileDeleted", "Original supprimé.", deleted), ...writeRefusals, "409": quoteReadOnly },
  },
  {
    tags, method: "get", path: `${one}/files/{fileId}/workbook-preview`, summary: "Prévisualiser les lignes d’un original Excel",
    description: "Lit un XLSX joint aux originaux d’une demande, sans rien écrire. sheet_names liste chaque feuille visible qui contient une cellule ; par défaut, la première dont la ligne d’en-tête est reconnue est lue, sinon la première feuille visible. La ligne d’en-tête est cherchée dans les 50 premières lignes (header_detected), ou choisie avec header_row ; sans l’une ni l’autre, header_row vaut null, columns et rows sont vides et first_rows donne les premières lignes non vides pour la choisir. columns liste les colonnes sous l’en-tête : celles qui ont un titre et celles qui ont des valeurs sans titre (header vide), avec trois valeurs d’exemple et has_parts quand une cellule échantillonnée contient un séparateur « · » ou « ; ». detected_columns donne la reconnaissance automatique par rôle et mapped_columns les colonnes lues ; sans désignation lue, rows est vide. Sans paramètre columns, la reconnaissance automatique choisit : marques de note et ponctuation ignorées, et quand deux colonnes peuvent servir le même rôle, le meilleur synonyme puis la plus à gauche. Chaque ligne proposée porte la ligne en brouillon, le nom de fournisseur écrit (supplier_name), la case cochée par défaut (selected) et ses remarques : rounded (quantité fractionnaire arrondie à l’unité supérieure), no_quantity (vide ou zéro, décochée), quantity_too_large (au-delà du plafond d’une ligne : importée sans quantité, décochée), reference_dropped (la cellule ne contient pas un code seul : importée sans référence ; un nombre est lu par ses chiffres, une notation scientifique n’est jamais un code), dimension_part_dropped (avec split_dimension : partie de la cellule dimension qui exprime un doute, écartée de la dimension et de la précision), written_doubt (« à confirmer », « à vérifier »… dans la désignation ou la dimension), already_present (même désignation et dimension qu’une ligne de la demande, même matière quand les deux en ont une : décochée). issues liste les lignes écartées et pourquoi, dont la colonne et la plus petite limite d’une cellule trop longue (fournisseur : 255 caractères). suppliers résout chaque nom distinct de la colonne fournisseur comme l’import du classeur de chiffrage : un nom associé (supplier_aliases) décide, sinon un seul fournisseur actif de ce nom ; recognized remplit line.supplier_id, unknown et ambiguous restent à reconnaître, inactive_alias signale un nom associé à un fournisseur désactivé (remark dit quoi faire). supplier_rights dit si l’appelant peut associer un nom ou créer un fournisseur (POST /api/catalogue/supplier-aliases, POST /api/suppliers) et pourquoi sinon. L’ajout des brouillons se fait ensuite via POST lines.",
    parameters: [project, requestId, fileId, queryParameter({
      name: "sheet", description: "Nom exact d’une feuille visible. Par défaut, la première feuille reconnue, sinon la première feuille visible.",
      schemaName: "MaterialRequestWorkbookSheet", schema: z.string(),
    }), queryParameter({
      name: "header_row",
      description: "Numéro Excel de la ligne d’en-tête, de 1 à 50, quand elle n’est pas reconnue ou pour en choisir une autre. Absent : recherche automatique.",
      schemaName: "MaterialRequestWorkbookHeaderRow", schema: z.number().int().min(1).max(50),
    }), queryParameter({
      name: "split_dimension",
      description: "true : découpe la cellule de la dimension aux séparateurs « · » et « ; ». La première partie devient la dimension, les suivantes la précision (material_precision, avec leurs séparateurs), une partie qui exprime un doute (« à confirmer », « à valider »…) est écartée des deux et signalée ; la cellule entière suit alors la désignation dans original_text quand la limite le permet. Rien n’est interprété (« 32 » reste « 32 »). false ou absent : la cellule est gardée entière.",
      schemaName: "MaterialRequestWorkbookSplitDimension", schema: z.enum(["true", "false"]),
    }), queryParameter({
      name: "columns",
      description: "Colonnes à lire par rôle, séparées par des virgules : designation:B,quantity:E,supplier:K. Rôles : designation (requis), dimension, quantity, unit, supplier, reference, material, zone. Un rôle absent n’est pas lu ; une colonne sert un seul rôle ; une colonne sans titre peut être choisie. Absent : reconnaissance automatique.",
      schemaName: "MaterialRequestWorkbookColumns", schema: z.string(),
    })],
    responses: {
      "200": success("ApiMaterialRequestWorkbookPreview", "Aperçu des lignes et contrôles à effectuer.", materialRequestWorkbookPreviewSchema),
      ...writeRefusals,
      "400": refusal("BAD_REQUEST : paramètre columns mal formé (rôle ou colonne répété, désignation absente) ou header_row hors des 50 premières lignes ; le message donne la raison en français."),
      "404": refusal("NOT_FOUND : original Excel absent de cette demande ou inaccessible."),
      "422": refusal("UNPROCESSABLE_ENTITY : classeur illisible ou trop volumineux, sans feuille visible contenant une cellule, ou feuille demandée absente ou masquée."),
      "503": refusal("MATERIAL_REQUEST_WORKBOOK_BUSY : d’autres aperçus sont en cours. Réessayer dans quelques instants."),
    },
  },
  {
    tags, method: "post", path: `${one}/files/{fileId}/analysis`, summary: "Lire un original avec l'IA",
    description: `Fait lire un original de la demande (photo ou PDF) par un modèle de vision, avec le forfait ChatGPT ou la clé API OpenAI personnelle choisie dans le profil de l'appelant, et répond des lignes en brouillon dans l'ordre de lecture : les mots du technicien (original_text) à côté de ce qui a été lu (quantité, unité, dimension, type, matière, précision, référence, zone). Rien n'est écrit : l'écran ajoute ces lignes par POST lines ou lines/replace, et le bureau relit chaque ligne face à l'original. Un champ qui n'est pas écrit reste absent ; une quantité raturée ou arrondie est marquée quantity_doubtful. Un original par appel, de ${MATERIAL_REQUEST_PHOTO_ANALYSIS_MAX_BYTES / (1024 * 1024)} Mo au plus ; la rotation d'affichage d'une photo est indiquée au modèle, ses octets partent tels quels. L'annulation de la requête HTTP interrompt l'appel fournisseur. Seules les photos et les PDF originaux de la demande sont analysés. Après validation des réglages de lecture, un fichier Excel, le fichier d'un devis et un original en cours de dépôt ou de suppression répondent 404. Un original sans article répond lines vide.`,
    parameters: [project, requestId, fileId],
    requestBody: jsonBody({ name: "MaterialRequestPhotoAnalysisInput", schema: materialRequestPhotoAnalysisInputSchema, required: false,
      description: "Source, modèle et effort pour une lecture. Avec la clé API, envoyer son identifiant de connexion et les préférences de lecture. Un effort null utilise celui du modèle. Une requête sans source utilise le forfait ChatGPT si le profil désigne le forfait ChatGPT, y compris par défaut en l’absence de réglage enregistré. Si le modèle et l’effort sont omis, la lecture suit les préférences photo valides pour le forfait, puis les réglages du forfait." }),
    responses: {
      "200": success("ApiMaterialRequestPhotoAnalysis", "Lignes lues, non enregistrées.", photoAnalysis),
      ...writeRefusals,
      "409": refusal("MATERIAL_REQUEST_PHOTO_ANALYSIS_UNAVAILABLE : aucune lecture ne peut être lancée pour l'appelant ici (instance sans IA, forfait ou clé API à configurer) ; le message dit quoi faire. details.status : disabled ou unavailable. MATERIAL_REQUEST_PHOTO_SETTINGS_UNAVAILABLE : la source ou la connexion a changé, les préférences de la clé API sont absentes, ou le profil ne peut pas être lu. Si la requête omet la source et que le profil désigne la clé API, la même erreur demande de confirmer les réglages avant l'envoi. Rechargez la demande pour reprendre."),
      "413": refusal("MATERIAL_REQUEST_PHOTO_TOO_LARGE : l'original est trop lourd pour être envoyé au modèle."),
      "422": refusal("MATERIAL_REQUEST_PHOTO_UNREADABLE : le PDF ne peut pas être ouvert (verrouillé, endommagé ou vide). MATERIAL_REQUEST_ANALYSIS_MODEL_UNAVAILABLE : le modèle ou l’effort demandé n’est pas disponible pour cette source."),
      "503": refusal("MATERIAL_REQUEST_PHOTO_ANALYSIS_FAILED : la lecture n'a pas donné de lignes. details.reason : AI_QUOTA, AI_RATE_LIMIT, AI_REQUEST_REJECTED, TIMEOUT, INVALID_ANSWER, PROVIDER_ERROR ou un code AI_KEY_* pour la clé API. Rien n'est réessayé automatiquement."),
    },
  },
  {
    tags, method: "post", path: `${one}/lines`, summary: "Ajouter des lignes à une demande",
    description: `Lignes en brouillon, ajoutées après les lignes existantes dans l'ordre reçu ; une ligne vide est acceptée. Une demande compte ${MATERIAL_REQUEST_MAX_LINES} lignes au plus.`,
    parameters: [project, requestId],
    requestBody: jsonBody({ name: "MaterialRequestLinesCreate", description: "Lignes à ajouter.", schema: createMaterialRequestLinesSchema }),
    responses: {
      "201": success("ApiMaterialRequestLinesCreated", "Lignes ajoutées.", linesData),
      ...writeRefusals,
      "409": refusal("CONFLICT : d'autres lignes viennent d'être ajoutées ; recharger la demande."),
      "422": refusal(`MATERIAL_REQUEST_LINE_LIMIT : la demande dépasserait ${MATERIAL_REQUEST_MAX_LINES} lignes ; aucune n'est ajoutée.`),
    },
  },
  {
    tags, method: "patch", path: `${one}/lines`, summary: "Appliquer une modification à une sélection de lignes",
    description: `Applique les mêmes valeurs aux lignes désignées et retourne ces lignes. ${draftRule}`,
    parameters: [project, requestId],
    requestBody: jsonBody({ name: "MaterialRequestLinesBulkUpdate", description: "Lignes de la demande et valeurs à appliquer.", schema: bulkUpdateMaterialRequestLinesSchema }),
    responses: { "200": success("ApiMaterialRequestLinesUpdated", "Lignes de la sélection.", linesData), ...writeRefusals,
      "409": refusal(`${linePriced.description} ${lineOrdered}`) },
  },
  {
    tags, method: "post", path: `${one}/lines/delete`, summary: "Supprimer une sélection de lignes",
    description: "Supprime les brouillons désignés dans une seule transaction et renvoie leurs identifiants. Le lot entier est refusé si une ligne manque, est validée, ou figure dans un devis ou un bon de commande. Les positions des autres lignes sont conservées.",
    parameters: [project, requestId],
    requestBody: jsonBody({ name: "MaterialRequestLinesDelete", description: "Lignes sélectionnées dans cette demande.", schema: materialRequestLineIdsSchema }),
    responses: {
      "200": success("ApiMaterialRequestLinesDeleted", "Identifiants des lignes supprimées.", z.object({ deleted_ids: z.array(uuid) })),
      ...writeRefusals,
      "409": refusal("MATERIAL_REQUEST_LINES_CHANGED : une ligne désignée ne fait plus partie de la demande. MATERIAL_REQUEST_LINES_KEPT : au moins une ligne est validée ou appartient à un devis ou un bon de commande. Aucune ligne n’est supprimée."),
    },
  },
  {
    tags, method: "patch", path: `${one}/lines/{lineId}`, summary: "Modifier une ligne",
    description: `Seuls les champs envoyés changent. ${draftRule} Changer le type, la dimension, la matière, la zone ou l'imputation retire le « doublon vu » de l’ancienne description. Pour acquitter, expected_duplicate peut indiquer la description affichée. Une requête qui modifie et acquitte une ligne enregistre d’abord la modification, puis applique la confirmation à la description écrite. Statut, position et validation ne se modifient pas ici.`,
    parameters: [project, requestId, lineId],
    requestBody: jsonBody({ name: "MaterialRequestLineUpdate", description: "Au moins un champ à modifier.", schema: updateMaterialRequestLineSchema }),
    responses: { "200": success("ApiMaterialRequestLineUpdated", "Ligne enregistrée.", z.object({ line })), ...writeRefusals,
      "409": refusal(`${linePriced.description} ${lineOrdered} MATERIAL_REQUEST_LINE_CHANGED indique que la description a changé avant l’acquittement. Relire la ligne. Si le conflit survient après l’édition de la ligne, l’édition a déjà été enregistrée.`) },
  },
  {
    tags, method: "delete", path: `${one}/lines/{lineId}`, summary: "Supprimer une ligne",
    description: "Supprime la ligne ; les positions des autres lignes ne changent pas. Une ligne qu'un devis retenu a chiffrée ne se supprime plus seule.",
    parameters: [project, requestId, lineId],
    responses: { "200": success("ApiMaterialRequestLineDeleted", "Ligne supprimée.", deleted), ...writeRefusals, "409": linePriced },
  },
  {
    tags, method: "get", path: `${one}/quotes`, summary: "Lister les devis d'une demande",
    description: "Toutes les consultations de la demande, closes et retenue comprises, la plus récente d'abord (requested_at) : fournisseur, variante (with_references), message tel que copié, dates, total HT et notes, lignes demandées dans l'ordre de la demande avec leur prix unitaire HT en centimes (null tant qu'il n'est pas chiffré), fichiers de la réponse.",
    parameters: [project, requestId],
    responses: { "200": success("ApiMaterialRequestQuotes", "Devis de la demande.", z.object({ items: z.array(quote) })), ...readRefusals },
  },
  {
    tags, method: "post", path: `${one}/quotes`, summary: "Enregistrer la consultation d'un fournisseur",
    description: `Le bureau consulte un fournisseur par un message qu'il copie dans WhatsApp (MergeOne n'envoie rien) : avec les références pour le fournisseur habituel, sans elles et avec les désignations complètes pour mettre des fournisseurs en concurrence. Le devis est enregistré « demandé » avec ses lignes (1 à ${MATERIAL_REQUEST_MAX_LINES} lignes de cette demande, chacune une fois ; elles ne changent plus ensuite), en une seule écriture, tout ou rien. Un fournisseur n'a qu'un devis demandé ou reçu à la fois par demande ; une fois son devis retenu ou clos, il peut être consulté à nouveau.`,
    parameters: [project, requestId],
    requestBody: jsonBody({ name: "MaterialRequestQuoteCreate", description: `Fournisseur actif du tenant, lignes, variante et message copié (${MATERIAL_REQUEST_QUOTE_MESSAGE_MAX} caractères au plus).`, schema: createQuoteSchema }),
    responses: {
      "201": success("ApiMaterialRequestQuoteCreated", "Devis demandé.", z.object({ item: quote })),
      ...writeRefusals,
      "400": refusal("BAD_REQUEST : fournisseur archivé. VALIDATION_ERROR : aucune ligne, ligne nommée deux fois, message vide ou trop long."),
      "404": refusal("NOT_FOUND : affaire ou demande d'ailleurs, ligne d'une autre demande, fournisseur d'un autre tenant."),
      "409": refusal(`MATERIAL_REQUEST_QUOTE_SUPPLIER_OPEN : ce fournisseur a déjà un devis demandé ou reçu pour cette demande ; rien n'est écrit. ${quoteBusy}`),
      "422": refusal("MATERIAL_REQUEST_QUOTE_LINES_ALREADY_RETAINED : une ligne a déjà un devis retenu (details : positions, line_ids) ; rien n'est écrit."),
    },
  },
  {
    tags, method: "post", path: `${one}/quotes/{quoteId}/files/{fileId}/comparison`,
    summary: "Comparer une pièce du devis avec le message envoyé",
    description: "Compare un PDF ou une image jointe au devis avec le message enregistré pour ce fournisseur. Retourne les quantités comparables, les écarts techniques et leurs citations. Une pièce par appel, sans modification du devis ni de la demande.",
    parameters: [project, requestId, quoteId, fileId],
    requestBody: jsonBody({ name: "QuoteComparisonSettings", schema: quoteComparisonSettingsSchema,
      description: "Source, modèle et effort pour l’analyse. Avec une clé API personnelle, renseigner la connexion et ses préférences." }),
    responses: {
      "200": success("ApiMaterialRequestQuoteComparison", "Comparaison à vérifier, non enregistrée.", materialRequestQuoteComparisonSchema),
      ...writeRefusals,
      "400": refusal("BAD_REQUEST : pièce illisible ou de type incompatible."),
      "409": refusal("MATERIAL_REQUEST_PHOTO_ANALYSIS_UNAVAILABLE : la source IA est indisponible. MATERIAL_REQUEST_PHOTO_SETTINGS_UNAVAILABLE : le profil ne peut pas être lu ou les réglages de la source ont changé. Rechargez la demande pour reprendre."),
      "413": refusal("La pièce dépasse la taille acceptée pour la comparaison."),
      "422": refusal("MATERIAL_REQUEST_ANALYSIS_MODEL_UNAVAILABLE : le modèle ou l’effort demandé n’est pas disponible pour cette source."),
      "503": refusal("MATERIAL_REQUEST_QUOTE_COMPARISON_FAILED : la lecture ou la comparaison a échoué."),
    },
  },
  {
    tags, method: "patch", path: `${one}/quotes/{quoteId}`, summary: "Chiffrer un devis",
    description: "Prix HT des lignes du devis, total HT et notes, en centimes entiers, tant que le devis est demandé ou reçu ; received: true le marque reçu (daté par la base). Le prix d'une ligne vaut pour price_per unités (1, 10, 100 ou 1 000 ; 1 par défaut) : une vis à 0,034 € s'écrit 340 centimes pour 100 ; price_per omis garde celui de la ligne. Le montant d'une ligne, quantité × prix / price_per arrondi au centime (demi loin de zéro), n'est pas calculé ici. Seuls les champs envoyés changent, null efface ; une seule écriture, tout ou rien.",
    parameters: [project, requestId, quoteId],
    requestBody: jsonBody({ name: "MaterialRequestQuoteUpdate", description: "Au moins un champ.", schema: updateQuoteSchema }),
    responses: {
      "200": success("ApiMaterialRequestQuoteUpdated", "Devis enregistré.", z.object({ item: quote })),
      ...writeRefusals,
      "404": refusal("NOT_FOUND : devis d'une autre demande, ou ligne que le devis ne demande pas (details : positions, line_ids)."),
      "409": refusal(`MATERIAL_REQUEST_QUOTE_READ_ONLY : le devis est retenu ou clos ; il ne se modifie plus, ses fichiers compris. ${quoteBusy}`),
    },
  },
  {
    tags, method: "post", path: `${one}/quotes/{quoteId}/retain`, summary: "Retenir un devis",
    description: "Un seul devis retenu par ligne. En une transaction : le devis reçu, toutes ses lignes chiffrées et validées (retenir fige ce qu'elles commandent ; un devis peut être demandé et chiffré pour des lignes en brouillon), devient « retenu » (daté et signé par la base) ; ses lignes prennent son fournisseur, leur prix HT, la quantité pour laquelle il vaut et son identifiant (unit_price_ht_cents, price_per, price_quote_id), une ligne validée le restant ; une ligne d'affaire sans matière propre reçoit la matière présumée de la demande si elle était confirmée avant la demande de devis et n'a pas changé depuis, et reste sans matière sinon (la matière est facultative), une ligne de frais généraux n'est pas touchée ; ce qu'elles commandent ne change plus ensuite (aucun retour dans cette livraison) ; chaque autre devis demandé ou reçu de la demande qui partage une ligne avec lui est clos (closed_quote_ids) et reste lisible. Le coût imputé ensuite est ce prix, jamais un prix du catalogue. Un devis retenu ne se rouvre pas.",
    parameters: [project, requestId, quoteId],
    responses: {
      "200": success("ApiMaterialRequestQuoteRetained", "Devis retenu, ses lignes et les devis clos.", quoteRetained),
      ...writeRefusals,
      "404": refusal("NOT_FOUND : devis d'une autre demande."),
      "409": refusal(`MATERIAL_REQUEST_QUOTE_READ_ONLY : le devis est déjà retenu ou clos. ${quoteBusy}`),
      "422": refusal("MATERIAL_REQUEST_QUOTE_NOT_RECEIVED : le devis n'est pas encore reçu. MATERIAL_REQUEST_QUOTE_LINES_UNPRICED : des lignes n'ont pas de prix (details : positions, line_ids). MATERIAL_REQUEST_QUOTE_LINES_ALREADY_RETAINED : une ligne a déjà un devis retenu. MATERIAL_REQUEST_QUOTE_LINES_NOT_VALIDATED : des lignes ne sont pas validées (details : positions, line_ids). MATERIAL_REQUEST_QUOTE_WITHOUT_LINES : le devis ne demande plus aucune ligne. MATERIAL_REQUEST_QUOTE_DISCOUNT_TOO_LARGE : la remise dépasse les lignes et le port du devis (details : shipping_ht_cents, discount_ht_cents). Rien n'est écrit."),
    },
  },
  {
    tags, method: "get", path: `${one}/orders`, summary: "Situation des commandes d'une demande",
    description: "Pour les lecteurs de la demande (propriétaire de l'affaire, administrateur, directeur), dans l'ordre de la demande : les lignes prêtes à commander (validées, chiffrées par un devis retenu, dans aucun bon de commande non annulé), les autres avec la première chose qui leur manque (not_validated, no_supplier, not_priced ; le libellé est celui de l'écran), les lignes commandées avec leur bon et son statut, et chaque bon portant une ligne de la demande, annulés compris, du plus ancien au plus récent : référence, fournisseur, statut, total HT du bon, nombre de lignes de la demande qu'il porte. can_create dit si l'appelant peut créer les brouillons (il écrit la demande et peut commander : rôle admin ou engineer). Les bons sont décrits même quand l'appelant ne peut pas les ouvrir (un bon n'est lisible que par son auteur et les administrateurs).",
    parameters: [project, requestId],
    responses: { "200": success("ApiMaterialRequestOrders", "Situation des lignes et bons de la demande.", ordersSummary), ...readRefusals },
  },
  {
    tags, method: "get", path: "/api/affaires/{projectId}/supply-cost", summary: "Coût des fournitures d'une affaire",
    description: "Pour les lecteurs de l'affaire (propriétaire, administrateur, directeur), par famille de fourniture, puis « non classé » (lignes sans famille de fourniture vérifiable) et le port et les remises : le budget fournitures de la version acceptée par le client et le coût de ses bons de commande. budget_version : la version acceptée qui fait le budget (la plus haute si plusieurs, accepted_count dit combien), quelle que soit sa variante ; null quand aucune version n'est acceptée, et alors chaque budget_cents est null (pas de budget). Budget d'une ligne chiffrée : quantité × prix d'achat FO × provision FO × K FO (moteur 3 ; quantité × prix × K FO avant), arrondi au centime par ligne ; une ligne non chiffrée compte 0. Un bon compte une seule fois par rattachement direct ou par sa version de devis, dans le même tenant. Deux rattachements doivent désigner la même affaire. ordered_cents : bons confirmés ou reçus ; pending_cents : brouillons et bons envoyés. Le coût reprend les montants HT enregistrés sur les lignes du bon. Un bon issu du devis sans famille de fourniture enregistrée utilise la famille de la ligne source vérifiée, puis celle de l’article si disponible. Bons annulés et frais généraux exclus. Une remise compte en négatif. not_counted.unresolved_orders : nombre de bons écartés faute de rattachement certain et lisibles par l’appelant, sans identifiants ni montants. not_counted.estimate_orders : ancien champ de compatibilité, renvoie zéro. Une affaire archivée n'est pas trouvée (404). Le détail forecast porte sur les quantités du devis accepté restant hors bons non annulés du périmètre order_scope (all pour les administrateurs, own pour les seuls bons du lecteur). Les hausses de coût d’achat HT sont classées par montant, puis viennent les articles à vérifier. Le prix de l’offre est exprimé dans son unité d’achat. forecast vaut null sans budget et available vaut false si le détail est indisponible. Montants en centimes.",
    parameters: [project],
    responses: { "200": success("ApiAffaireSupplyCost", "Budget et commandé par famille de fourniture.", affaireSupplyCostSchema), ...readRefusals },
  },
  {
    tags, method: "post", path: `${one}/orders`, summary: "Créer les brouillons de commande d'une demande",
    description: "Un brouillon de bon de commande par fournisseur à partir des lignes prêtes, en une transaction : tous de l'affaire de la demande, sans chantier, avec le lieu de livraison de la demande (delivery_mode : site, office, counter) et une note qui la nomme ; les lignes en frais généraux suivent dans le brouillon de leur fournisseur, imputées aux frais généraux. Chaque ligne : article, référence chez ce fournisseur (sinon celle de l'article), libellé catalogue de la ligne, quantité, unité, prix HT et lot du devis retenu (jamais un prix du catalogue), TVA 20 %, famille de fourniture, imputation, ligne de la demande. Montant d'une ligne : quantité × prix ÷ lot, arrondi au centime le plus proche, la moitié s'éloignant de zéro. Une ligne n'est commandée qu'une fois parmi les bons non annulés ; annuler son bon la rend de nouveau prête. La même clé renvoie les mêmes brouillons (200, replayed, chaque bon avec son statut actuel) et ne crée rien ; une nouvelle clé par clic.",
    parameters: [project, requestId],
    requestBody: jsonBody({ name: "MaterialRequestOrdersCreate", description: "Clé d'idempotence (UUID).", schema: createMaterialRequestOrdersSchema }),
    responses: {
      "201": success("ApiMaterialRequestOrdersCreated", "Brouillons créés, un par fournisseur (status draft).", ordersCreated),
      "200": success("ApiMaterialRequestOrdersReplayed", "Même clé : les brouillons déjà créés, replayed vrai.", ordersCreated),
      ...writeRefusals,
      "409": refusal("MATERIAL_REQUEST_LINE_ALREADY_ORDERED : une ligne vient d'être commandée par ailleurs. MATERIAL_REQUEST_ORDER_KEY_TAKEN : la clé a servi à un autre membre. MATERIAL_REQUEST_ORDER_BUSY : une autre écriture était en cours, réessayer. Rien n'est créé."),
      "422": refusal("MATERIAL_REQUEST_ORDER_NOTHING_READY : aucune ligne prête. MATERIAL_REQUEST_ORDER_SUPPLIER_INACTIVE : le fournisseur de lignes prêtes est archivé (details.supplier_names). MATERIAL_REQUEST_ORDER_TOTAL_NEGATIVE : la remise d'un devis retenu dépasse ce que son brouillon contient de ce devis (details.supplier_names). Rien n'est créé."),
    },
  },
  {
    tags, method: "post", path: `${one}/quotes/{quoteId}/close`, summary: "Clore un devis",
    description: "Clôt à la main un devis demandé ou reçu (daté par la base) ; il reste lisible et libère le fournisseur pour une nouvelle consultation. Un devis déjà clos est retourné tel quel.",
    parameters: [project, requestId, quoteId],
    responses: {
      "200": success("ApiMaterialRequestQuoteClosed", "Devis clos.", z.object({ item: quote })),
      ...writeRefusals,
      "404": refusal("NOT_FOUND : devis d'une autre demande."),
      "409": quoteReadOnly,
    },
  },
  {
    tags, method: "post", path: `${one}/lines/validate`, summary: "Valider des lignes",
    description: "Tout ou rien : les alertes sont calculées sur toutes les lignes de la demande (un doublon peut être hors sélection). Si une ligne désignée garde une alerte bloquante, aucune n'est validée. La matière est facultative : une ligne se valide sans matière ; le doublon n'est vérifié que par l'application. Auteur et date de validation sont fixés par le serveur.",
    parameters: [project, requestId],
    requestBody: jsonBody({ name: "MaterialRequestLinesValidate", description: "Lignes à valider.", schema: materialRequestLineIdsSchema }),
    responses: {
      "200": success("ApiMaterialRequestLinesValidated", "Lignes désignées, toutes validées.", linesData),
      ...writeRefusals,
      "422": jsonResponse("MATERIAL_REQUEST_LINES_BLOCKED : chaque ligne retenue et ses alertes bloquantes ; rien n'est validé.", blocked),
    },
  },
  {
    tags, method: "post", path: `${one}/lines/replace`, summary: "Remplacer les lignes en brouillon",
    description: `Remplace toutes les lignes de la demande, que l'écran nomme dans replaced_ids, par les lignes issues d'un nouveau découpage du message ou d'une lecture IA des originaux, en brouillon à partir de la position 1 ; la réponse donne toutes les lignes de la demande ensuite. Refusé sans rien écrire si les lignes ne sont plus celles nommées (une autre session en a ajouté ou supprimé), ou si l'une est validée, chiffrée par un devis retenu ou demandée dans un devis. Deux écritures : la suppression des brouillons, puis l'ajout ; si l'ajout échoue, la demande reste sans ligne avec ses originaux et son message. ${MATERIAL_REQUEST_MAX_LINES} lignes au plus de part et d'autre.`,
    parameters: [project, requestId],
    requestBody: jsonBody({ name: "MaterialRequestLinesReplace", description: "Lignes remplacées et lignes nouvelles.", schema: replaceMaterialRequestLinesSchema }),
    responses: {
      "200": success("ApiMaterialRequestLinesReplaced", "Toutes les lignes de la demande, dans l'ordre.", linesData),
      ...writeRefusals,
      "409": refusal("MATERIAL_REQUEST_LINES_CHANGED : les lignes ont changé entre-temps ; recharger la demande. MATERIAL_REQUEST_LINES_KEPT : une ligne est validée, ou dans un devis ou un bon de commande ; rien n'est remplacé."),
      "422": refusal(`MATERIAL_REQUEST_LINE_LIMIT : la demande dépasserait ${MATERIAL_REQUEST_MAX_LINES} lignes.`),
    },
  },
  {
    tags, method: "post", path: `${one}/lines/reopen`, summary: "Rouvrir des lignes validées",
    description: "Ramène en brouillon les lignes désignées ; auteur et date de validation sont effacés. Une ligne chiffrée par un devis retenu se rouvre et se revalide de même : son prix et ce qu'elle commande ne changent pas.",
    parameters: [project, requestId],
    requestBody: jsonBody({ name: "MaterialRequestLinesReopen", description: "Lignes à rouvrir.", schema: materialRequestLineIdsSchema }),
    responses: { "200": success("ApiMaterialRequestLinesReopened", "Lignes désignées, en brouillon.", linesData), ...writeRefusals,
      "409": refusal(lineOrdered) },
  },
  {
    tags, method: "post", path: `${one}/lines/retain-suppliers`, summary: "Retenir le fournisseur de plusieurs lignes",
    description: `Écrit, en une seule opération, tout ou rien, le fournisseur choisi de chaque ligne désignée qui n'en a pas encore, et seulement d'elle (un choix refusé n'en écrit aucun) : une ligne à laquelle une autre session a donné un fournisseur entre-temps garde le sien. Une ligne d'une autre demande n'est pas écrite. Les lignes non écrites sont listées dans skipped. Les fournisseurs appartiennent au tenant actif ; ${MATERIAL_REQUEST_MAX_LINES} lignes au plus, chacune nommée une fois. Le fournisseur n'est pas ce que dit la ligne : une ligne validée le reste.`,
    parameters: [project, requestId],
    requestBody: jsonBody({ name: "MaterialRequestLinesRetainSuppliers", description: "Ligne et fournisseur retenu pour elle.", schema: retainLineSuppliersSchema }),
    responses: {
      "200": success("ApiMaterialRequestLinesSuppliersRetained", "Lignes écrites, dans l'ordre de la demande, et lignes laissées telles quelles.", retainedSuppliers),
      ...writeRefusals,
      "400": refusal("BAD_REQUEST : fournisseur d'un autre tenant, ligne nommée deux fois, ou lot vide ou trop grand ; rien n'est écrit."),
    },
  },
  {
    tags, method: "get", path: `${one}/candidates`, summary: "Proposer des articles pour les lignes d'une demande",
    description: "Pour chaque ligne sans article (brouillon ou validée), jusqu'à cinq articles actifs du catalogue du tenant, brouillons compris : par référence (interne ou fournisseur), puis par nom usuel appris, puis par proximité du type, de la matière et de la dimension. La matière de la ligne, sinon la matière présumée de la demande (confirmée ou non ; hors frais généraux), guide les propositions. Rien n'est rattaché sans le geste du bureau.",
    parameters: [project, requestId],
    responses: {
      "200": success("ApiMaterialRequestCandidates", "Propositions par identifiant de ligne ; une ligne sans proposition a une liste vide.", z.object({ lines: z.record(z.string(), z.array(candidate)) })),
      ...readRefusals,
    },
  },
  {
    tags, method: "get", path: `${one}/lines/{lineId}/candidates`, summary: "Chercher des articles pour une ligne",
    description: "Propositions pour une ligne, rattachée ou non. q remplace, le temps de la recherche, les mots du type de la ligne ; sa dimension, sa matière et sa référence guident toujours la recherche. Avec q, un article d'une autre dimension, matière ou angle est aussi proposé, avec un avertissement, après ceux qui concordent. Un q vide équivaut à son absence.",
    parameters: [
      project, requestId, lineId,
      queryParameter({ name: "q", description: "Mots cherchés à la main (200 caractères au plus).", schemaName: "MaterialRequestLineCandidatesQuery", schema: z.string().min(1).max(200) }),
    ],
    responses: {
      "200": success("ApiMaterialRequestLineCandidates", "Propositions, la plus sûre d'abord.", z.object({ candidates: z.array(candidate).max(10) })),
      ...readRefusals,
    },
  },
  {
    tags, method: "put", path: `${one}/lines/{lineId}/article`, summary: "Rattacher une ligne à un article",
    description: `Le libellé du catalogue devient celui de la ligne : type, matière, précision (nuance et norme), dimension et unité viennent de l'article ; une colonne vide de l'article garde la valeur de la ligne. Une dimension donnée par l'article décoche « sans dimension ». Une autre unité que celle de la ligne marque la quantité à vérifier (quantity_doubtful). Les mots du technicien (original_text, rempli à partir d'eux s'il était vide) et sa référence restent. Le libellé de la ligne avant son premier rattachement est conservé côté serveur. Avec learn_alias à true seulement (choix du bureau au rattachement ; absent vaut non), ses mots de type deviennent un nom usuel de l'article pour tout le tenant, sauf s'ils disent déjà son type ou sa désignation, y compris lors d'un nouveau rattachement ; le rattachement tient même si ce nom ne peut être enregistré. ${articleRule}`,
    parameters: [project, requestId, lineId],
    requestBody: jsonBody({ name: "MaterialRequestLineArticleLink", description: "Article actif du tenant et voie par laquelle il a été choisi.", schema: linkMaterialRequestLineArticleSchema }),
    responses: {
      "200": success("ApiMaterialRequestLineArticleLinked", "Ligne rattachée, article et nom usuel appris (null si rien de nouveau).", articleResult),
      ...writeRefusals,
      "404": refusal("NOT_FOUND : affaire, demande ou ligne d'ailleurs, ou article absent, archivé ou d'un autre tenant."),
      "409": refusal("MATERIAL_REQUEST_LINE_CHANGED : la ligne a changé entre-temps (autre session) ; rien n'est écrit, recharger la demande. MATERIAL_REQUEST_LINE_PRICED : la ligne a un devis retenu, son article ne change plus."),
    },
  },
  {
    tags, method: "post", path: `${one}/lines/{lineId}/article`, summary: "Créer l'article d'une ligne et l'y rattacher",
    description: `Crée l'article en brouillon du catalogue, marqué comme créé depuis une demande (le catalogue l'affiche « Nouveau » jusqu'à sa validation), avec une famille de fourniture obligatoire ; la désignation vaut par défaut type, matière et dimension. Réservé à qui peut ajouter des articles (TI-689 : administrateurs et ingénieurs). Puis rattache la ligne comme PUT, voie « created », et n'apprend un nom usuel qu'avec learn_alias à true. ${articleRule}`,
    parameters: [project, requestId, lineId],
    requestBody: jsonBody({ name: "MaterialRequestLineArticleCreate", description: "Article à créer.", schema: createMaterialRequestLineArticleSchema }),
    responses: {
      "201": success("ApiMaterialRequestLineArticleCreated", "Article créé et ligne rattachée.", articleResult),
      ...writeRefusals,
      "400": refusal("BAD_REQUEST : famille de fourniture absente du référentiel du tenant."),
      "409": refusal("CONFLICT : « Cette référence interne existe déjà. Choisissez une autre référence ou laissez le champ vide. » MATERIAL_REQUEST_LINE_CHANGED : la ligne a changé entre-temps ; l'article créé est retiré. MATERIAL_REQUEST_LINE_PRICED : la ligne a un devis retenu ; rien n'est créé."),
    },
  },
  {
    tags, method: "delete", path: `${one}/lines/{lineId}/article`, summary: "Détacher l'article d'une ligne",
    description: `La ligne retrouve le libellé qu'elle avait avant son premier rattachement (les propositions sont recalculées sur lui) ; une ligne rattachée sans libellé conservé garde ses colonnes. ${articleRule}`,
    parameters: [project, requestId, lineId],
    responses: {
      "200": success("ApiMaterialRequestLineArticleUnlinked", "Ligne sans article.", z.object({ line })),
      ...writeRefusals,
      "409": refusal("MATERIAL_REQUEST_LINE_CHANGED : la ligne a changé entre-temps (autre session) ; rien n'est écrit, recharger la demande. MATERIAL_REQUEST_LINE_PRICED : la ligne a un devis retenu, son article ne change plus."),
    },
  },
  {
    tags, method: "get", path: `${one}/supplier-proposals`, summary: "Proposer un fournisseur pour les lignes d'une demande",
    description: "Pour chaque ligne qui a un article et pas encore de fournisseur, le premier fournisseur actif du tenant parmi, dans cet ordre : celui que le technicien a nommé (fournisseur présumé de la demande, confirmé ou non), l'exception de l'article, le fournisseur préféré de sa famille de fourniture, celui de la dernière commande confirmée ou reçue de l'article. Une source dont le fournisseur est archivé ou a été retiré de l'article (sa référence chez lui est inactive) est passée. Null quand aucune source n'en donne. confirmed est faux pour le fournisseur nommé par le technicien tant que la demande ne l'a pas confirmé (à confirmer), vrai sinon. supplier_sku et product_url sont la référence et l'adresse de l'article chez ce fournisseur si elle est active. references donne de même, pour chaque ligne qui a déjà un article et un fournisseur, la référence active de l'article chez ce fournisseur. Rien n'est écrit : le bureau choisit le fournisseur de la ligne par la modification d'une ligne, ou retient plusieurs propositions par lines/retain-suppliers, et peut toujours le changer ; une ligne validée le reste.",
    parameters: [project, requestId],
    responses: {
      "200": success("ApiMaterialRequestSupplierProposals", "Proposition par identifiant de ligne (null : aucune source) et référence des lignes qui ont un fournisseur.", supplierProposals),
      ...readRefusals,
    },
  },
  {
    tags: ["Catalogue"], method: "get", path: "/api/products/{productId}/supplier-items", summary: "Lister les fournisseurs d'un article",
    description: "Fournisseurs de l'article avec sa référence et son adresse chez chacun, actifs d'abord puis par nom ; has_price dit si un prix du tarif utilise cette référence ; preferred_supplier_id est l'exception de l'article (null sans exception). Lisible par tout membre du tenant actif.",
    parameters: [productId],
    responses: {
      "200": success("ApiArticleSupplierItems", "Fournisseurs de l'article et son exception.", articleSuppliers),
      "404": refusal("NOT_FOUND : article d'un autre tenant ou inconnu."),
    },
  },
  {
    tags: ["Catalogue"], method: "put", path: "/api/products/{productId}/supplier-items", summary: "Enregistrer la référence d'un article chez un fournisseur",
    description: "Ajoute ou modifie, sans prix, la référence (1 à 255 caractères, espaces retirés) et l'adresse http(s) (2 000 caractères au plus) de l'article chez le fournisseur. Clé par clé : omise, la valeur enregistrée est gardée ; null (ou vide) l'efface. Une référence active garde une référence ou une adresse : un nouveau fournisseur en demande une, et l'enregistrement ne peut effacer la dernière. is_active vaut true s'il est omis ; false retire ce fournisseur de l'article sans rien supprimer ni demander de référence (une référence qui ne porte que des prix se retire telle quelle), et retire aussi l'exception de l'article si elle désigne ce fournisseur. Les prix restent enregistrés mais ne sont plus proposés tant que le fournisseur est retiré de l’article ; enregistrer un prix le rétablit. Droits : ceux de la modification de l'article.",
    parameters: [productId],
    requestBody: jsonBody({ name: "ArticleSupplierItemSave", description: "Fournisseur du tenant et référence chez lui.", schema: saveArticleSupplierItemSchema }),
    responses: {
      "200": success("ApiArticleSupplierItemSaved", "Référence enregistrée et exception de l'article après l'enregistrement.", articleSupplierSaved),
      ...catalogueEditorRefusals,
      "409": refusal("CONFLICT : une modification concurrente empêche l’enregistrement de la référence fournisseur. Réessayez."),
    },
  },
  {
    tags: ["Catalogue"], method: "patch", path: "/api/products/{productId}/preferred-supplier", summary: "Choisir le fournisseur de l'article",
    description: "Exception de l'article : proposée aux lignes de demandes de matériel avant le fournisseur préféré de sa famille de fourniture. Le fournisseur doit avoir une référence active pour l'article. null la retire. Droits : ceux de la modification de l'article.",
    parameters: [productId],
    requestBody: jsonBody({ name: "ProductPreferredSupplier", description: "Fournisseur du tenant, ou null.", schema: productPreferredSupplierSchema }),
    responses: {
      "200": success("ApiProductPreferredSupplier", "Exception enregistrée.", z.object({ preferred_supplier_id: uuid.nullable() })),
      ...catalogueEditorRefusals,
      "422": refusal("PRODUCT_PREFERRED_SUPPLIER_ITEM_REQUIRED : ce fournisseur n'a pas de référence active pour l'article (aucune, ou retirée) ; rien n'est écrit."),
    },
  },
  {
    tags: ["Catalogue"], method: "patch", path: "/api/catalogue/supply-types/{supplyTypeId}", summary: "Choisir le fournisseur préféré d'un type de fourniture",
    description: "Fournisseur proposé aux lignes de demandes de matériel dont l'article est de ce type, sauf exception de l'article. null le retire. Réservé aux administrateurs et aux ingénieurs du tenant actif.",
    parameters: [supplyTypeId],
    requestBody: jsonBody({ name: "SupplyTypePreferredSupplier", description: "Fournisseur du tenant, ou null.", schema: supplyTypePreferredSupplierSchema }),
    responses: {
      "200": success("ApiSupplyTypePreferredSupplier", "Type de fourniture et son fournisseur préféré.", z.object({ item: supplyTypeItem })),
      "403": refusal("FORBIDDEN : réservé aux administrateurs et aux ingénieurs."),
      "404": refusal("NOT_FOUND : type de fourniture ou fournisseur d'un autre tenant, ou inconnu."),
    },
  },
  {
    tags: ["Catalogue"], method: "get", path: "/api/products/{productId}/aliases", summary: "Lister les noms usuels d'un article",
    description: "Noms appris par le bureau en rattachant des lignes de demandes de matériel, du plus ancien au plus récent. Lisible par tout membre du tenant actif.",
    parameters: [productId],
    responses: {
      "200": success("ApiProductAliases", "Noms usuels de l'article.", z.object({ items: z.array(z.object({ id: uuid, alias: z.string(), created_at: timestamp })) })),
      "404": refusal("NOT_FOUND : article d'un autre tenant ou inconnu."),
    },
  },
  {
    tags: ["Catalogue"], method: "delete", path: "/api/products/{productId}/aliases/{aliasId}", summary: "Retirer un nom usuel d'un article",
    description: "Un administrateur retire tout nom usuel ; un autre membre, ceux qu'il a appris.",
    parameters: [productId, aliasId],
    responses: {
      "200": success("ApiProductAliasDeleted", "Nom usuel retiré.", deleted),
      "403": refusal("FORBIDDEN : ni administrateur, ni auteur du nom usuel."),
      "404": refusal("NOT_FOUND : article ou nom usuel d'un autre tenant, ou d'un autre article."),
    },
  },
  {
    tags: ["Catalogue"], method: "get", path: "/api/products/{productId}/packagings", summary: "Lister les conditionnements de vente d'un article",
    description: "Conditionnements de l'article dans l'ordre d'ajout, quantité exprimée dans l'unité de l'article, au plus un usuel (is_usual). can_edit dit si l'appelant peut les modifier (droits de la modification de l'article, TI-689). Lisible par tout membre du tenant actif.",
    parameters: [productId],
    responses: {
      "200": success("ApiProductPackagings", "Conditionnements de l'article et droit de l'appelant.", productPackagings),
      "404": refusal("NOT_FOUND : article d'un autre tenant ou inconnu."),
    },
  },
  {
    tags: ["Catalogue"], method: "post", path: "/api/products/{productId}/packagings", summary: "Ajouter un conditionnement de vente à un article",
    description: `${packagingRule} is_usual à true le rend usuel et retire la mention de celui qui l'avait.`,
    parameters: [productId],
    requestBody: jsonBody({ name: "ProductPackagingCreate", description: "Libellé, quantité et, au besoin, mention usuelle.", schema: createProductPackagingSchema }),
    responses: {
      "201": success("ApiProductPackagingCreated", "Conditionnement ajouté ; liste entière de l'article.", productPackagings),
      ...catalogueEditorRefusals,
      "409": refusal(`${packagingDuplicate} PRODUCT_PACKAGING_UNIT_CHANGED : l'unité de l'article a changé pendant l'ajout ; rien n'est écrit, recharger l'article.`),
      "422": refusal("PRODUCT_PACKAGING_UNIT_REQUIRED : l'article n'a pas d'unité (brouillon) ; rien n'est écrit."),
    },
  },
  {
    tags: ["Catalogue"], method: "patch", path: "/api/products/{productId}/packagings/{packagingId}", summary: "Modifier un conditionnement de vente",
    description: `${packagingRule} Clé par clé : omise, la valeur enregistrée est gardée. is_usual à true déplace la mention usuelle sur ce conditionnement ; false la retire.`,
    parameters: [productId, packagingId],
    requestBody: jsonBody({ name: "ProductPackagingUpdate", description: "Au moins un champ.", schema: updateProductPackagingSchema }),
    responses: {
      "200": success("ApiProductPackagingUpdated", "Conditionnement modifié ; liste entière de l'article.", productPackagings),
      "403": catalogueEditorRefusals["403"],
      "404": refusal("NOT_FOUND : article ou conditionnement d'un autre tenant, ou d'un autre article."),
      "409": refusal(packagingDuplicate),
    },
  },
  {
    tags: ["Catalogue"], method: "delete", path: "/api/products/{productId}/packagings/{packagingId}", summary: "Retirer un conditionnement de vente",
    description: "Supprime le conditionnement. Droits : ceux de la modification de l'article. La réponse est la liste restante.",
    parameters: [productId, packagingId],
    responses: {
      "200": success("ApiProductPackagingDeleted", "Conditionnement retiré ; liste restante de l'article.", productPackagings),
      "403": catalogueEditorRefusals["403"],
      "404": refusal("NOT_FOUND : article ou conditionnement d'un autre tenant, ou d'un autre article."),
    },
  },
  {
    tags, method: "get", path: technicians, summary: "Lister les techniciens du tenant",
    description: "Liste de noms, actifs ou non, lisible par tout membre du tenant actif. Les techniciens n'ont pas de compte.",
    responses: { "200": success("ApiMaterialRequestTechnicians", "Techniciens par nom.", z.object({ items: z.array(technician) })) },
  },
  {
    tags, method: "post", path: technicians, summary: "Ajouter un technicien",
    description: "Réservé aux rôles admin et engineer. Un nom est unique dans le tenant, quelles que soient sa casse et ses espaces.",
    requestBody: jsonBody({ name: "MaterialRequestTechnicianCreate", description: "Nom et, au besoin, chantier actuel.", schema: createMaterialRequestTechnicianSchema }),
    responses: {
      "201": success("ApiMaterialRequestTechnicianCreated", "Technicien ajouté.", z.object({ item: technician })),
      "403": refusal("FORBIDDEN : rôle admin ou engineer requis."),
      "409": refusal("MATERIAL_REQUEST_TECHNICIAN_EXISTS : « Ce technicien existe déjà. »"),
    },
  },
  {
    tags, method: "patch", path: `${technicians}/{technicianId}`, summary: "Modifier un technicien",
    description: "Nom, chantier actuel ou activité. Un technicien se désactive, il ne se supprime pas.",
    parameters: [technicianId],
    requestBody: jsonBody({ name: "MaterialRequestTechnicianUpdate", description: "Au moins un champ.", schema: updateMaterialRequestTechnicianSchema }),
    responses: {
      "200": success("ApiMaterialRequestTechnicianUpdated", "Technicien enregistré.", z.object({ item: technician })),
      "403": refusal("FORBIDDEN : rôle admin ou engineer requis."),
      "409": refusal("MATERIAL_REQUEST_TECHNICIAN_EXISTS : « Ce technicien existe déjà. »"),
    },
  },
  {
    tags, method: "get", path: `${technicians}/{technicianId}/requests`, summary: "Lire les dernières demandes d'un technicien",
    description: "Ses demandes les plus récentes dans les affaires non archivées que l'appelant peut lire, avec leurs lignes dans l'ordre.",
    parameters: [
      technicianId,
      queryParameter({ name: "limit", description: "Nombre de demandes, 10 par défaut, 20 au plus.", schemaName: "MaterialRequestTechnicianHistoryLimit", schema: z.number().int().min(1).max(20) }),
    ],
    responses: {
      "200": success("ApiMaterialRequestTechnicianHistory", "Demandes du technicien, la plus récente d'abord.", z.object({
        items: z.array(z.object({ request: z.object({ ...summaryShape, project_name: z.string() }), lines: z.array(line) })),
      })),
    },
  },
  {
    tags: lifecycleTags, method: "get", path: "/api/purchase-orders/{id}/checkout", summary: "Préparer le panier fournisseur d’un bon d’affaire",
    description: "Lit les articles du brouillon, de la sélection visible ou d’une répartition existante. Les autres brouillons du même fournisseur sont proposés page par page.",
    parameters: [purchaseOrderId,
      queryParameter({ name: "orders", description: "Identifiants des bons sélectionnés séparés par des virgules, 20 au plus.", schemaName: "PurchaseOrderCheckoutSelection", schema: z.string() }),
      queryParameter({ name: "offset", description: "Index du premier brouillon de la page, 0 par défaut.", schemaName: "PurchaseOrderCheckoutOffset", schema: checkoutOffsetSchema }),
    ],
    responses: {
      "200": success("ApiPurchaseOrderCheckout", "Panier et bons disponibles.", purchaseOrderCheckoutSchema),
      "403": lifecycleRights,
      "404": lifecycleNotFound,
    },
  },
  {
    tags: lifecycleTags, method: "post", path: "/api/purchase-orders/{id}/checkout", summary: "Répartir le port et la remise communs",
    description: "Applique atomiquement le prorata au centime entre des bons brouillons distincts, du même fournisseur, sur la base de leurs montants articles HT. Une nouvelle répartition remplace les lignes générées de la même sélection.",
    parameters: [purchaseOrderId],
    requestBody: jsonBody({ name: "SharePurchaseOrderCheckoutCharges", description: "Bons, révisions et montants HT en centimes.", schema: shareCheckoutChargesSchema }),
    responses: {
      "200": success("ApiPurchaseOrderCheckoutShared", "Répartition enregistrée, avec ses montants par bon.", sharedCheckoutChargesSchema),
      "403": lifecycleRights,
      "409": refusal("Un bon a changé, appartient à une autre sélection ou contient déjà un port ou une remise de ce type."),
      "422": refusal("Aucun montant d’article HT sur les bons sélectionnés, ou remise commune excessive."),
    },
  },
  {
    tags: lifecycleTags, method: "delete", path: "/api/purchase-orders/{id}/checkout", summary: "Retirer le brouillon de la répartition",
    description: "Retire les frais répartis du brouillon identifié. Les autres bons conservent leurs montants enregistrés.",
    parameters: [purchaseOrderId],
    requestBody: jsonBody({ name: "DetachPurchaseOrderCheckout", description: "Révision du brouillon relu.", schema: checkoutRevisionSchema }),
    responses: {
      "200": success("ApiPurchaseOrderCheckoutDetached", "État du retrait.", z.object({ detached: z.boolean() })),
      "403": lifecycleRights,
      "409": refusal("Le bon a changé depuis sa lecture."),
    },
  },
  {
    tags: lifecycleTags, method: "post", path: "/api/purchase-orders/{id}/confirmation", summary: "Confirmer la commande d'un brouillon d'affaire",
    description: "Enregistre qu'un brouillon de bon de commande d'une affaire a été passé : le prix réel et le lot des lignes données (les autres gardent le leur), la date de commande (aujourd'hui au plus tard, heure de Paris), la livraison annoncée (pas avant la commande ; absente, la date du brouillon reste, et elle non plus ne précède pas la commande, sauf « TBD »), la référence du fournisseur et la preuve, un document déjà joint au bon (POST /api/purchase-orders/{id}/devis). Le brouillon devient confirmé ; ses lignes et son en-tête sont alors figés. Montant d'une ligne : quantité × prix ÷ lot, arrondi au centime le plus proche, la moitié s'éloignant de zéro. Dans un brouillon, le prix d'une ligne de demande ne change qu'ici.",
    parameters: [purchaseOrderId],
    requestBody: jsonBody({ name: "PurchaseOrderConfirmation", description: "Révision lue, dates, référence, preuve et prix réels.", schema: confirmPurchaseOrderSchema }),
    responses: {
      "200": success("ApiPurchaseOrderConfirmed", "Bon confirmé, avec ses totaux au prix réel.", orderConfirmed),
      "403": lifecycleRights,
      "404": lifecycleNotFound,
      "409": refusal("PURCHASE_ORDER_CONFIRMATION_NOT_DRAFT : le bon n'est plus un brouillon. PURCHASE_ORDER_REVISION_CONFLICT : le bon a changé depuis sa lecture. PURCHASE_ORDER_ITEMS_INVALID : une ligne n'est pas de ce bon ou est donnée deux fois. Rien n'est écrit."),
      "422": refusal("PURCHASE_ORDER_AFFAIRE_ONLY : bon sans affaire. PURCHASE_ORDER_CONFIRMATION_DATE_INVALID : commande dans le futur ou livraison avant la commande. PURCHASE_ORDER_CONFIRMATION_PROOF_REQUIRED : aucun document de ce bon. PURCHASE_ORDER_CONFIRMATION_EMPTY : aucun article. PURCHASE_ORDER_TOTAL_NEGATIVE : les remises dépassent les articles. PURCHASE_ORDER_AMOUNT_OUT_OF_RANGE : montant hors capacité. Rien n'est écrit."),
    },
  },
  {
    tags: lifecycleTags, method: "post", path: "/api/purchase-orders/{id}/send", summary: "Envoyer un bon de commande à son fournisseur par e-mail",
    description: "Envoie un bon de commande en brouillon (d'une affaire ou non) à une adresse, le bon en pièce jointe PDF. Le destinataire, laissé vide, est l'adresse de la fiche du fournisseur. Le bon devient envoyé seulement quand le service d'e-mail a accepté le message ; l'envoi reste lisible sur le bon (qui, quand, à qui). Tant que les e-mails sortants sont redirigés (réglage par défaut du serveur), le message part vers la boîte de test, le destinataire écrit dans son objet, et send.redirected vaut true : le destinataire n'a rien reçu. idempotency_key identifie une demande d'envoi : la même demande renvoyée après son acceptation répond ce qui a été envoyé (replayed: true), sans rien renvoyer. Un bon d'affaire envoyé se confirme ensuite comme un brouillon.",
    parameters: [purchaseOrderId],
    requestBody: jsonBody({ name: "PurchaseOrderSend", description: "Révision lue, clé de la demande, destinataire, objet et message.", schema: sendPurchaseOrderSchema }),
    responses: {
      "200": success("ApiPurchaseOrderSent", "Message accepté par le service d'e-mail : l'envoi et le bon tels qu'ils sont enregistrés.", orderSent),
      "403": lifecycleRights,
      "404": lifecycleNotFound,
      "409": refusal("PURCHASE_ORDER_SEND_NOT_DRAFT : le bon n'est plus un brouillon. PURCHASE_ORDER_REVISION_CONFLICT : le bon a changé depuis sa lecture. PURCHASE_ORDER_SEND_IN_PROGRESS : un envoi de ce bon est en cours. PURCHASE_ORDER_SEND_UNCONFIRMED : un envoi précédent, demandé il y a plus de cinq minutes, n'a jamais été confirmé ; il est noté comme tel et rien n'est envoyé cette fois-ci. PURCHASE_ORDER_SEND_KEY_SPENT : cette demande a déjà reçu sa réponse."),
      "422": refusal("PURCHASE_ORDER_SEND_NO_RECIPIENT : fournisseur sans adresse valide et destinataire vide. PURCHASE_ORDER_SEND_OTHER_COMPANY : le bon nomme un fournisseur, un chantier ou une affaire d'une autre société. PURCHASE_ORDER_SEND_EMPTY : aucun article. Rien n'est écrit."),
      "500": refusal("PURCHASE_ORDER_SEND_RECORD_FAILED : le message est parti mais son enregistrement a échoué ; ne pas renvoyer. PURCHASE_ORDER_SEND_RENDER_FAILED : le PDF n'a pas pu être produit, rien n'est écrit."),
      "503": refusal("EMAIL_PROVIDER_NOT_CONFIGURED, EMAIL_REDIRECT_NOT_CONFIGURED, EMAIL_DELIVERY_MODE_INVALID : configuration du serveur, rien n'est écrit. PURCHASE_ORDER_SEND_REFUSED : le service d'e-mail a refusé le message, rien n'est parti. PURCHASE_ORDER_SEND_UNCONFIRMED : le service n'a pas répondu, le message est peut-être parti. Dans tous les cas le bon reste en brouillon."),
    },
  },
  {
    tags: lifecycleTags, method: "post", path: "/api/purchase-orders/{id}/reception", summary: "Enregistrer la réception d'un bon d'affaire",
    description: "Enregistre la réception d'un bon d'affaire confirmé, en entier : sa date, entre la date de commande et aujourd'hui (heure de Paris), et une note libre pour ce qui reste à venir. Le bon devient reçu. Une fois commandé, un bon d'affaire n'est plus ni annulé ni supprimé.",
    parameters: [purchaseOrderId],
    requestBody: jsonBody({ name: "PurchaseOrderReception", description: "Révision lue, date de réception et note.", schema: receivePurchaseOrderSchema }),
    responses: {
      "200": success("ApiPurchaseOrderReceived", "Bon reçu.", orderReceived),
      "403": lifecycleRights,
      "404": lifecycleNotFound,
      "409": refusal("PURCHASE_ORDER_RECEPTION_NOT_CONFIRMED : seul un bon confirmé est reçu. PURCHASE_ORDER_REVISION_CONFLICT : le bon a changé depuis sa lecture. Rien n'est écrit."),
      "422": refusal("PURCHASE_ORDER_AFFAIRE_ONLY : bon sans affaire. PURCHASE_ORDER_RECEPTION_DATE_INVALID : réception avant la commande ou dans le futur. Rien n'est écrit."),
    },
  },
];
