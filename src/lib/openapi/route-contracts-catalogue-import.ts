import { z } from "zod";

import {
  costingWorkbookSuggestionProvidersResponseSchema,
  costingWorkbookSuggestionsRequestSchema,
  costingWorkbookSuggestionsResponseSchema,
} from "@/lib/catalogue/costing-workbook-suggestions-contract";
import {
  bulkProductsSchema,
  catalogueImportBatchCursorSchema,
  catalogueImportBatchPageSchema,
  createSupplierAliasSchema,
  latestTemplateImportSchema,
  pendingSupplierReferencePageSchema,
  PENDING_REFERENCE_PAGE_SIZES,
  reviewReferencesSchema,
} from "@/lib/catalogue/import-review-contract";
import {
  mergeOneImportPreviewSchema,
  mergeOneImportResultSchema,
  mergeOneWorkbookImportSchema,
} from "@/lib/catalogue/mergeone-workbook-contract";
import { cataloguePageQuerySchema, pricesPageQuerySchema } from "@/lib/catalogue/schemas";
import { supplierBasePreviewSchema, supplierBaseUploadSchema } from "@/lib/catalogue/supplier-base-contract";
import { supplierPdfPreviewRequestSchema } from "@/lib/catalogue/supplier-pdf-contract";
import { successResponseSchemaDefinition } from "@/lib/openapi/registry-helpers";
import type { RouteContract } from "@/lib/openapi/route-contracts";

const uuidSchema = z.string().uuid();
const supplierBasePreviewResponse = successResponseSchemaDefinition("ApiSupplierBasePreview", supplierBasePreviewSchema);

export const catalogueImportContracts: RouteContract[] = [
  {
    id: "preview-supplier-article-base",
    method: "post",
    path: "/api/catalogue/supplier-base/preview",
    summary: "Prévisualiser l’import d’une base articles fournisseurs",
    description:
      "Lit un classeur Excel de 4 Mo au plus. Regroupe les lignes par fournisseur et propose des rapprochements déterministes. La colonne Fournisseur identifie une feuille groupée. Répertorie les feuilles ignorées et les colonnes facultatives absentes. Restitue les prix HT en texte décimal exact et propose un prix pour 100 unités lorsqu’il est exact en centimes. Aperçu en lecture seule réservé aux administrateurs et aux ingénieurs de l’entreprise active.",
    tags: ["Catalogue"],
    body: { schema: supplierBaseUploadSchema, contentType: "multipart/form-data", description: "Un classeur Excel (.xlsx) dans le champ file." },
    success: [{
      status: "200",
      description: "Plan d’import avec les références connues, les propositions, les nouveaux articles potentiels et les anomalies.",
      schema: supplierBasePreviewResponse,
    }],
    extraErrors: [
      { status: "413", description: "Limite du fichier, de la lecture du classeur ou de l’aperçu dépassée. Le code SUPPLIER_BASE_PREVIEW_SIZE_LIMIT désigne un aperçu de plus de 4 Mo." },
      { status: "503", description: "La capacité de lecture des classeurs est momentanément atteinte." },
    ],
  },
  {
    id: "preview-pdf-supplier-prices",
    method: "post",
    path: "/api/catalogue/supplier-base/pdf-preview",
    summary: "Prévisualiser les tarifs d’un PDF fournisseur",
    description: "Rapproche des cellules PDF vérifiées par le membre avec les articles et ouvrages de son entreprise. Les propositions citent le document et sa page. Le catalogue est consulté en lecture seule.",
    tags: ["Catalogue"],
    body: { schema: supplierPdfPreviewRequestSchema, description: "Zones relues sur le PDF, nom du fournisseur et indications du document." },
    success: [{
      status: "200",
      description: "Tarifs candidats, correspondances et données à vérifier.",
      schema: supplierBasePreviewResponse,
    }],
    extraErrors: [{ status: "413", description: "Sélection ou aperçu trop volumineux." }],
  },
  {
    id: "list-supplier-aliases",
    method: "get",
    path: "/api/catalogue/supplier-aliases",
    summary: "Lister les noms associés aux fournisseurs",
    description:
      "Noms que le classeur de chiffrage écrit pour un fournisseur du catalogue (TI-711). Lisible par tout membre de l’entreprise active.",
    tags: ["Catalogue"],
  },
  {
    id: "create-supplier-alias",
    method: "post",
    path: "/api/catalogue/supplier-aliases",
    summary: "Associer un nom du classeur à un fournisseur",
    description:
      "Mémorise le nom que le classeur écrit pour un fournisseur actif de l’entreprise : les aperçus suivants le lisent comme ce fournisseur, y compris entre des fournisseurs homonymes. Redemander la même association répond celle qui existe ; un nom déjà associé à un autre fournisseur est refusé (409). Réservé aux administrateurs et aux ingénieurs.",
    tags: ["Catalogue"],
    body: { schema: createSupplierAliasSchema, description: "Fournisseur et nom à lui associer." },
    success: [{ status: "201", description: "Association mémorisée." }],
  },
  {
    id: "delete-supplier-alias",
    method: "delete",
    path: "/api/catalogue/supplier-aliases/{aliasId}",
    summary: "Retirer un nom associé à un fournisseur",
    description: "Un administrateur retire toute association ; un ingénieur, celles qu’il a créées.",
    tags: ["Catalogue"],
    pathParameters: [{ name: "aliasId", schema: uuidSchema, description: "Identifiant UUID de l’association." }],
  },
  {
    id: "list-pending-supplier-references",
    method: "get",
    path: "/api/catalogue/supplier-references",
    summary: "Lister les références fournisseur à vérifier",
    description:
      "Références importées et pas encore vérifiées, les plus récentes d’abord, avec leur article et leur fournisseur. can_review dit si l’appelant peut vérifier la référence (droits de modification de l’article).",
    tags: ["Catalogue"],
    queryParameters: [
      { name: "page", schema: z.number().int().min(1), description: "Page, à partir de 1." },
      { name: "size", schema: z.union(PENDING_REFERENCE_PAGE_SIZES.map((size) => z.literal(size))), description: "Références par page." },
      { name: "supplier_id", schema: uuidSchema, description: "Références de ce fournisseur." },
      { name: "import_batch_id", schema: uuidSchema, description: "Références de cet import." },
      { name: "q", schema: z.string().max(100), description: "Partie du code fournisseur." },
    ],
    success: [{
      status: "200", description: "Page et empreinte de la sélection filtrée complète.",
      schema: successResponseSchemaDefinition("ApiPendingSupplierReferencePage", pendingSupplierReferencePageSchema),
    }],
  },
  {
    id: "review-supplier-references",
    method: "post",
    path: "/api/catalogue/supplier-references",
    summary: "Vérifier des références fournisseur ensemble",
    description:
      "Valide (elles servent alors aux achats telles qu’importées) ou retire les références nommées, ou toutes celles à vérifier que le filtre désigne. Ce que l’appelant ne peut pas vérifier (article d’un autre pour un ingénieur sans la base partagée, article ou fournisseur archivé) est laissé en attente et compté dans skipped. Un refus survenu après un premier lot laisse écrit ce qui l’est : CATALOGUE_BULK_INCOMPLETE, avec details.committed (le compte écrit) et details.cause (le code du refus qui a arrêté la suite). Réservé aux administrateurs et aux ingénieurs.",
    tags: ["Catalogue"],
    body: { schema: reviewReferencesSchema, description: "Action et références nommées, ou filtre accompagné du nombre confirmé et de l’empreinte de sélection renvoyée par la liste." },
    extraErrors: [{ status: "409", description: "L’empreinte est absente ou la sélection a changé depuis sa lecture. Actualisez la liste." }],
  },
  {
    id: "bulk-update-products",
    method: "post",
    path: "/api/products/bulk",
    summary: "Valider des brouillons ou donner un type de fourniture à plusieurs articles",
    description:
      "validate : valide les brouillons complets parmi les articles nommés ou ceux d’un import (réservé aux administrateurs) ; un brouillon incomplet reste un brouillon et est compté. Les brouillons d’un import ne sont pas validés ensemble pendant son annulation (409, CATALOGUE_IMPORT_UNDO_IN_PROGRESS) ; ce qu’un import annulé a gardé reste validable. Un refus survenu après un premier lot d’articles laisse écrit ce qui l’est : CATALOGUE_BULK_INCOMPLETE, avec details.committed (le compte écrit) et details.cause (le code du refus qui a arrêté la suite, CATALOGUE_IMPORT_UNDO_IN_PROGRESS quand l’annulation de l’import a commencé entre deux lots). assign-supply-type : donne un type de fourniture de l’entreprise aux articles nommés que l’appelant peut modifier.",
    tags: ["Catalogue"],
    body: { schema: bulkProductsSchema, description: "Action sur plusieurs articles." },
    extraErrors: [{ status: "409", description: "Conflit métier ou de concurrence ; notamment, l’annulation de l’import nommé est en cours (CATALOGUE_IMPORT_UNDO_IN_PROGRESS) : terminez-la avant de valider ses brouillons." }],
  },
  {
    id: "export-mergeone-workbook",
    method: "get",
    path: "/api/catalogue/mergeone-workbook",
    summary: "Exporter un classeur MergeOne ou télécharger le modèle vide",
    description:
      "Classeur Excel MergeOne (modèle 4.0) aux feuilles fixes : Lisez-moi, Articles, Tarifs fournisseurs, Kits, Lignes de kit, Listes. scope=articles écrit les articles de la page Produits, scope=tariffs les tarifs de la page Prix fournisseurs, scope=kits les ouvrages de la bibliothèque et leurs lignes, chacun filtré avec les paramètres de liste de sa page, sans pagination ; scope=template écrit le modèle vide (en-têtes, listes, consignes). Les autres feuilles sont présentes et vides ; Listes est toujours remplie (unités, familles et fournisseurs actifs de l’entreprise active, rôles de main-d’œuvre actifs de l’appelant). Chaque ligne porte son identifiant MergeOne (colonne grisée). Un texte commençant par =, +, - ou @ est écrit derrière une apostrophe. Lecture seule, ouverte à tout membre qui peut lire la page.",
    tags: ["Catalogue"],
    queryParameters: [
      { name: "scope", schema: z.enum(["articles", "tariffs", "kits", "template"]), required: true, description: "Contenu du classeur." },
      { name: "q", schema: z.string().max(200), description: "Recherche de la page Produits ou Prix fournisseurs." },
      { name: "search", schema: z.string().max(200), description: "Recherche de la bibliothèque d’ouvrages (scope=kits)." },
      { name: "material", schema: cataloguePageQuerySchema.shape.material.removeDefault(), description: "Filtre matière de la page Produits." },
      { name: "supply_type", schema: cataloguePageQuerySchema.shape.supply_type.removeDefault(), description: "Filtre famille de la page Produits." },
      { name: "unit", schema: z.union([
        cataloguePageQuerySchema.shape.unit.removeDefault().describe("scope=articles"),
        pricesPageQuerySchema.shape.unit.removeDefault().describe("scope=tariffs"),
      ]), description: "Filtre unité de la page Produits ou Prix fournisseurs, selon le périmètre." },
      { name: "price_status", schema: cataloguePageQuerySchema.shape.price_status.removeDefault(), description: "Filtre historique de la page Produits." },
      { name: "reference_price", schema: cataloguePageQuerySchema.shape.reference_price.removeDefault(), description: "Filtre prix de référence de la page Produits." },
      { name: "status", schema: cataloguePageQuerySchema.shape.status.removeDefault(), description: "Filtre actif ou archivé de la page Produits." },
      { name: "catalogue_status", schema: cataloguePageQuerySchema.shape.catalogue_status.removeDefault(), description: "Filtre brouillon ou validé de la page Produits." },
      { name: "import_batch", schema: uuidSchema, description: "Articles d’un import de l’entreprise active (page Produits)." },
      { name: "state", schema: pricesPageQuerySchema.shape.state.removeDefault(), description: "État du tarif (page Prix fournisseurs)." },
      { name: "missing_supplier_reference", schema: z.enum(["0", "1", "true", "false"]), description: "Tarifs sans référence fournisseur (page Prix fournisseurs)." },
      { name: "supplier_id", schema: uuidSchema, description: "Fournisseur (page Prix fournisseurs)." },
      { name: "product_id", schema: uuidSchema, description: "Article (page Prix fournisseurs)." },
      { name: "freshness", schema: pricesPageQuerySchema.shape.freshness.removeDefault(), description: "Ancien filtre d’ancienneté (page Prix fournisseurs)." },
      { name: "sort", schema: z.union([
        cataloguePageQuerySchema.shape.sort.removeDefault().describe("scope=articles"),
        pricesPageQuerySchema.shape.sort.removeDefault().describe("scope=tariffs"),
      ]), description: "Tri de la page Produits ou Prix fournisseurs, selon le périmètre." },
      { name: "dir", schema: z.enum(["asc", "desc"]), description: "Sens du tri." },
    ],
    success: [{
      status: "200",
      description: "Classeur .xlsx en pièce jointe.",
      contents: [{ contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }],
    }],
    extraErrors: [{ status: "413", description: "Plus de 5 000 lignes à exporter (MERGEONE_EXPORT_TOO_LARGE) : affinez les filtres de la liste." }],
  },
  {
    id: "preview-mergeone-workbook-import",
    method: "post",
    path: "/api/catalogue/mergeone-workbook/preview",
    summary: "Comparer un classeur MergeOne au catalogue",
    description:
      "Reçoit les feuilles de données d’un classeur MergeOne version 4 lues par le navigateur (en-têtes et cellules, dates au format AAAA-MM-JJ) ; n’importe quel sous-ensemble des feuilles Articles, Tarifs fournisseurs, Kits et Lignes de kit peut être rempli. Les en-têtes doivent être exactement ceux du modèle (sinon 400). Chaque ligne avec un ID MergeOne vise cette ligne de l’entreprise active ; un ID inconnu ou d’une autre entreprise est une erreur de la ligne. Sans ID, la ligne est rapprochée par sa clé naturelle (article : référence ; tarif : fournisseur, référence article et date de début ; kit : code ; ligne de kit : code kit et numéro), sinon créée. Rend, par feuille, les lignes créées, modifiées (champ, ancienne et nouvelle valeur) et en erreur (numéro de ligne et raison), et le nombre de lignes inchangées. Le prix de référence d’un article existant n’est jamais modifié : un prix différent du fichier est une remarque de la ligne. Lecture seule, réservée aux administrateurs et aux ingénieurs.",
    tags: ["Catalogue"],
    body: { schema: mergeOneWorkbookImportSchema, description: "Version du classeur, nom du fichier et feuilles de données." },
    success: [{
      status: "200", description: "Aperçu par feuille et empreinte à renvoyer à l’import.",
      schema: successResponseSchemaDefinition("ApiMergeOneImportPreview", mergeOneImportPreviewSchema),
    }],
  },
  {
    id: "import-mergeone-workbook",
    method: "post",
    path: "/api/catalogue/mergeone-workbook/import",
    summary: "Importer un classeur MergeOne",
    description:
      "Applique le classeur comparé en une seule fois ou pas du tout, et l’enregistre dans l’historique des imports, d’où il s’annule (les valeurs écrasées sont rendues). Refusé (409) si une ligne est en erreur (MERGEONE_WORKBOOK_ROWS_IN_ERROR), si le fichier ne change rien (MERGEONE_WORKBOOK_NOTHING_TO_IMPORT), si le catalogue ou le fichier a changé depuis l’aperçu (MERGEONE_WORKBOOK_CHANGED) ou si un autre import est en cours (TEMPLATE_IMPORT_BUSY). Une ligne absente du fichier n’est jamais supprimée. Un ouvrage créé est un brouillon (review_state draft) : il entre dans un devis une fois validé. Réservé aux administrateurs et aux ingénieurs.",
    tags: ["Catalogue"],
    body: { schema: mergeOneWorkbookImportSchema, description: "Le même contenu que l’aperçu, avec preview_fingerprint." },
    success: [{
      status: "201", description: "Comptes de l’import et identifiant de son lot.",
      schema: successResponseSchemaDefinition("ApiMergeOneImportResult", mergeOneImportResultSchema),
    }],
    extraErrors: [{ status: "409", description: "Lignes en erreur, rien à importer, catalogue changé depuis l’aperçu ou import concurrent. Rien n’est écrit." }],
  },
  {
    id: "list-catalogue-import-batches",
    method: "get",
    path: "/api/catalogue/import-batches",
    summary: "Lister les imports du catalogue",
    description:
      "Jusqu’à dix imports de l’entreprise active (classeur de chiffrage, modèle produits et tarifs, classeur MergeOne), par date de création décroissante puis par identifiant décroissant. Un import d’articles vide reste visible si son annulation a commencé ou est terminée. Un import du modèle porte ses comptes dans template, un import du classeur MergeOne dans mergeone.",
    tags: ["Catalogue"],
    queryParameters: [
      { name: "cursor", schema: catalogueImportBatchCursorSchema, description: "Valeur next_cursor de la page précédente, au format date ISO 8601,UUID. Omettre pour la première page." },
    ],
    success: [{
      status: "200", description: "Imports et curseur de la page suivante (null en fin de liste).",
      schema: successResponseSchemaDefinition("ApiCatalogueImportBatchPage", catalogueImportBatchPageSchema),
    }],
  },
  {
    id: "read-latest-template-import",
    method: "get",
    path: "/api/catalogue/import-batches/latest-template",
    summary: "Lire le dernier import du modèle produits et tarifs",
    description:
      "Le dernier import du modèle produits et tarifs de l’appelant dans l’entreprise active, s’il n’a pas été annulé : ses comptes, ses articles importés (créés ou mis à jour) et, parmi eux, ceux sans prix de référence. item vaut null sinon.",
    tags: ["Catalogue"],
    success: [{
      status: "200", description: "Dernier import, ou null.",
      schema: successResponseSchemaDefinition("ApiLatestTemplateImport", latestTemplateImportSchema),
    }],
  },
  {
    id: "undo-catalogue-import-batch",
    method: "post",
    path: "/api/catalogue/import-batches/{batchId}/undo",
    summary: "Annuler un import du catalogue",
    description:
      "Classeur de chiffrage : supprime ce que l’import a créé et que personne n’a touché depuis (brouillons non validés et non utilisés, références encore à vérifier) ; le reste est conservé et compté. Modèle produits et tarifs : annule tout l’import ou rien ; supprime les articles, références fournisseur et tarifs créés et rend aux articles mis à jour leurs valeurs précédentes (restored). Si un article a été modifié ou utilisé depuis, rien n’est modifié (409, TEMPLATE_IMPORT_UNDO_BLOCKED, details.blockers nomme les articles et les raisons). Classeur MergeOne : de même tout ou rien ; supprime les articles, tarifs et ouvrages créés et rend aux articles, tarifs et ouvrages modifiés (en-tête et composition) les valeurs que l’import a écrasées ; details.blockers nomme alors les lignes (kind article, tariff ou kit) et les raisons. Réservé à un administrateur ou à l’auteur de l’import.",
    tags: ["Catalogue"],
    pathParameters: [{ name: "batchId", schema: uuidSchema, description: "Identifiant UUID de l’import." }],
  },
  {
    id: "read-workbook-suggestion-providers",
    method: "get",
    path: "/api/catalogue/workbook-import/suggestions",
    summary: "Lire les sources d’IA disponibles pour les propositions de l’import",
    description:
      "Donne la source par défaut de Mon profil et la disponibilité des sources. Si les préférences sont illisibles, aucune source n’est présélectionnée (defaultProvider vaut null). Pour le forfait ChatGPT et la clé API OpenAI personnelle, donne aussi les modèles proposés, leurs niveaux de raisonnement et les réglages utilisés par défaut dans les demandes. Le forfait utilise son catalogue de modèles. Aucune inférence n’est lancée.",
    tags: ["Catalogue"],
    success: [{
      status: "200", description: "Disponibilité des sources de propositions.",
      schema: successResponseSchemaDefinition("ApiCostingWorkbookSuggestionProviders", costingWorkbookSuggestionProvidersResponseSchema),
    }],
  },
  {
    id: "suggest-for-workbook-import",
    method: "post",
    path: "/api/catalogue/workbook-import/suggestions",
    summary: "Proposer des corrections pour l’import du classeur de chiffrage",
    description:
      "Propose des corrections pour les fournisseurs, articles, types de fourniture, colonnes ou codes fournisseur, à partir de règles et d’un arbitrage IA facultatif. La tâche row_exclusions requiert une source d’IA et un critère libre, et propose les numéros Excel à écarter parmi les lignes envoyées. La réponse indique le nombre de lignes analysées, y compris celles à conserver. Les propositions s’appliquent à l’aperçu après confirmation dans l’interface. Aucun repli d’une source vers une autre. Réservé aux administrateurs et aux ingénieurs.",
    tags: ["Catalogue"],
    body: { schema: costingWorkbookSuggestionsRequestSchema, description: "Tâche, éléments à proposer et source d’IA éventuelle. Pour le forfait ChatGPT ou la clé API OpenAI, model et reasoning_effort sont facultatifs et ponctuels. À défaut, la demande utilise les réglages initiaux de la source renvoyés par GET, ou le niveau par défaut du modèle si un autre modèle est demandé seul." },
    extraErrors: [
      { status: "409", description: "La session active ou la clé API personnelle a changé depuis la sélection. Actualisez les réglages." },
      { status: "422", description: "Modèle ou niveau de raisonnement non proposé, ou réglage envoyé sans source compatible." },
    ],
    success: [{
      status: "200", description: "Propositions pour la tâche demandée.",
      schema: successResponseSchemaDefinition("ApiCostingWorkbookSuggestions", costingWorkbookSuggestionsResponseSchema),
    }],
  },
];
