import { browserStorageUrl } from "@/lib/supabase/browser-storage-url";
import { createHash } from "node:crypto";
import { preliminaryOffer } from "./preliminary";
import { loadVerifiedOfferDocument } from "./offer-document";
import { loadEstimateV3DocumentSource } from "./v3-document-server";
import { usesEstimateTemplateA } from "./estimate-template";
import { loadOfferCompany } from "./offer-company-server";
import { setImmediate } from "node:timers/promises";

import {
  Document,
  Page,
  StyleSheet,
  Text,
  View,
  renderToBuffer,
} from "@react-pdf/renderer";

import { hasFreshCalcSnapshot, resolveEstimateAmountsSource } from "@/lib/estimates/engine/amounts-source";
import {
  isLegacyEngine,
  requireEstimateEngineVersion,
  requireHistoricalEngine,
  usesSaleCoefficients,
} from "@/lib/estimates/engine/capabilities";
import { BUSINESS_DOCUMENT_THEME } from "@/lib/documents/document-theme";
import { resolveRenderMarginMode } from "@/lib/estimates/margin-tiers-loader";
import {
  buildLegacyDocumentBreakdown,
  prepareEstimateDocumentData,
  prepareEstimateV3DocumentData,
  summarizeEstimateDocumentStructure,
} from "@/lib/estimates/prepare-estimate-document-data";
import { computeEstimateTotals, computeStoredDiscountCents } from "@/lib/estimate-calculations";
import { loadMarginTiersForTotals } from "@/lib/estimates/margin-tiers-loader";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { offerPdfFilename, offerPdfFilenameFromSnapshot, withDownloadFilename } from "@/lib/estimates/offer-pdf-filename";
import { normalizeDocumentIssuerDisplay } from "@/lib/documents/issuer-display";
import {
  applyEstimateTermsPolicy,
  DEFAULT_ESTIMATE_PDF_LAYOUT,
  normalizeEstimatePdfLayoutOptions,
  type EstimatePdfLayoutConfiguration,
} from "@/lib/estimates/pdf-layout";
import { assertEstimatePdfMutationAllowed, type EstimatePdfLayoutOptions, type PdfGenerateOptions } from "@/lib/estimates/pdf-mutation-policy";
import {
  beginEstimatePdfGeneration,
  buildContentAddressedEstimatePdfPath,
  failEstimatePdfGeneration,
  isCanonicalEstimatePdfPath,
  isImmutableStorageObjectAlreadyPresent,
  publishEstimatePdfGeneration,
  type EstimatePdfGenerationClaim,
  type EstimatePdfGenerationPurpose,
} from "@/lib/estimates/pdf-publication";
import {
  canUseEstimateTermsSnapshot,
  createDevelopmentEstimateTermsTemplate,
  createEstimateTermsSnapshot,
  parseEstimateTermsSnapshot,
  toEstimatePdfTermsConfiguration,
  type EstimateTermsSnapshot,
  type EstimateTermsTemplate,
} from "@/lib/estimates/pdf-terms";
import { formatEstimateReference } from "@/lib/estimates/reference";
import { assertEstimateVersionUnchanged, readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { canUseDevelopmentEstimateTerms } from "@/lib/estimates/pdf-terms-server";
import {
  formatCurrency,
  normalizeEstimateCurrency,
  type SupportedEstimateCurrency,
} from "@/lib/money";
import { ESTIMATE_DOCUMENTS_BUCKET } from "@/lib/storage/buckets";
import { classifyEstimatePdfStorageFailure, logEstimatePdfStorageFailure } from "@/lib/estimates/pdf-storage-error";
import {
  getAuthenticatedTenantContext as getAuthenticatedContext,
  type ServerSupabaseClient,
} from "@/lib/auth/tenant-context";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import {
  OFFER_CLIENT_CONTACT_EMBED,
  embeddedOfferClientContact,
  withOfferClientContact,
  type OfferClientContactRow,
} from "@/lib/estimates/offer-client-contact";
import { captureOfferClientContract } from "@/lib/estimates/offer-contract-capture";
import { parseOfferPresentation, type ClientContract1 } from "@/lib/estimates/offer-contract";
import { buildClientContract2, type ClientContract2 } from "@/lib/estimates/offer-contract-v2";
import { EstimatePdfRefusal } from "@/lib/estimates/commercial-pdf-refusal";
import { prepareCommercialPdfThread, renderCommercialPdf } from "@/lib/estimates/commercial-pdf-thread-server";
import {
  assertDraftLockOwnedByCurrentUser,
  getVersionAccessOrThrow,
  type VersionAccessQuery,
} from "@/lib/estimates/server-context";
import { freezeEstimateV3DocumentSnapshot } from "@/lib/estimates/v3-document-snapshot-server";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";
import type { Database, Json } from "@/types/database";

import { conflict, internalError, mapSupabaseError, unprocessableEntity } from "@/lib/http/api-response";
import type {
  EstimateVersionChangelog,
  EstimateVersionChangelogChange,
  EstimateVersionChangelogField,
} from "./changelog";

type Supabase = ServerSupabaseClient;

type EstimateProjectRow =
  Database["public"]["Tables"]["estimate_projects"]["Row"];
type EstimateVersionRow =
  Database["public"]["Tables"]["estimate_versions"]["Row"];
type EstimateDocumentRow =
  Database["public"]["Tables"]["estimate_documents"]["Row"];
type EstimateTermsTemplateRow =
  Database["public"]["Tables"]["estimate_terms_templates"]["Row"];
type SupabaseErrorLike = {
  code?: string | null;
  message?: string | null;
  details?: string | null;
  hint?: string | null;
};

/** Une personne atteint le PDF d'une version quand l'éditeur la lui ouvre, et un rôle lecteur de l'approbation aussi. */
const PDF_VERSION_ACCESS: VersionAccessQuery = {
  mode: "owner_or_approval_reader",
  versionColumns:
    "id, tenant_id, project_id, version_number, status, updated_at, date_devis, validite_jours, exclusions, margin_multiplier, margin_mode, discount_bp, discount_amount_cents, discount_mode, discount_steps, global_coefficient, tax_rate_bp, rounding_mode, rounding_step_cents, calc_engine_version, calc_snapshot_content_revision, calc_snapshot_context, contractor_role, total_ht_cents, total_tax_cents, total_ttc_cents, rounding_adjustment_cents, gross_ht_cents, discount_applied_cents, commercial_rounding_cents, currency, content_revision, quote_tenant:tenants!estimate_versions_tenant_id_fkey(slug)",
  projectColumns: "name, reference, estimate_reference, site_address, client_name",
  // TI-768 : l'interlocuteur choisi, lu avec l'affaire, comme la capture SQL le lit avec elle.
  projectEmbeds: OFFER_CLIENT_CONTACT_EMBED,
};
type LaborRoleRate = Pick<
  Database["public"]["Tables"]["labor_roles"]["Row"],
  "id" | "hourly_rate_cents"
>;

type EmbeddedProject = Pick<
  EstimateProjectRow,
  | "id"
  | "tenant_id"
  | "user_id"
  | "name"
  | "reference"
  | "estimate_reference"
  | "site_address"
  | "client_name"
>;

/** TI-768 : l'interlocuteur de l'affaire, embarqué par sa clé composite (null sans interlocuteur). */
type EmbeddedProjectWithContact = EmbeddedProject & {
  customer_contact?: OfferClientContactRow | OfferClientContactRow[] | null;
};

type VersionWithProject = Pick<
  EstimateVersionRow,
  | "id"
  | "tenant_id"
  | "project_id"
  | "version_number"
  | "date_devis"
  | "validite_jours"
  | "exclusions"
  | "margin_multiplier"
  | "margin_mode"
  | "discount_bp"
  | "discount_amount_cents"
  | "discount_mode"
  | "discount_steps"
  | "global_coefficient"
  | "tax_rate_bp"
  | "rounding_mode"
  | "rounding_step_cents"
  | "calc_engine_version"
  | "contractor_role"
  | "total_ht_cents"
  | "total_tax_cents"
  | "total_ttc_cents"
  | "rounding_adjustment_cents"
  | "currency"
  | "content_revision"
  | "calc_snapshot_content_revision"
  | "calc_snapshot_context"
  | "status"
  | "updated_at"
  | "gross_ht_cents"
  | "discount_applied_cents"
  | "commercial_rounding_cents"
> & {
  quote_tenant?: { slug: string } | null;
  estimate_projects: EmbeddedProjectWithContact | EmbeddedProjectWithContact[] | null;
};

type AuthenticatedContext = {
  supabase: Supabase;
  userId: string;
  tenantId: string;
};

type VersionAccess = {
  version: VersionWithProject;
  project: EmbeddedProjectWithContact;
};

type PdfReadyPayload = {
  status: "ready";
  download_url: string;
  /** Name of the saved file, the same as the e-mail attachment (offerPdfFilename). */
  download_filename: string;
  file_path: string;
  sha256_hash: string;
  file_size_bytes: number;
  generated_at: string;
};

type PdfStatusPayload =
  | {
      status: "missing";
    }
  | {
      status: "processing";
      last_error?: string;
    }
  | {
      status: "failed";
      last_error?: string;
    }
  | {
      status: "ready";
      download_url: string;
      download_filename: string;
      file_path: string;
      sha256_hash?: string;
      generated_at?: string;
      file_size_bytes?: number;
    };

type PdfIssuer = {
  name: string;
  role: string | null;
  phone: string | null;
  email: string | null;
};

const SIGNED_URL_TTL_SECONDS = 60 * 60;

const documentColors = BUSINESS_DOCUMENT_THEME.colors;

const changelogStyles = StyleSheet.create({
  page: {
    paddingTop: 24,
    paddingBottom: 24,
    paddingHorizontal: 24,
    fontSize: 9,
    color: "#0f172a",
    fontFamily: "Helvetica",
  },
  title: {
    fontSize: 18,
    fontWeight: 700,
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 10,
    color: "#475569",
    marginBottom: 12,
  },
  summaryGrid: {
    display: "flex",
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 8,
    rowGap: 8,
    marginBottom: 12,
  },
  summaryCard: {
    width: "31%",
    minHeight: 44,
    border: `1px solid ${documentColors.border}`,
    borderRadius: 6,
    paddingVertical: 6,
    paddingHorizontal: 8,
    backgroundColor: documentColors.surface,
  },
  summaryLabel: {
    fontSize: 8,
    color: documentColors.muted,
    marginBottom: 2,
  },
  summaryValue: {
    fontSize: 11,
    fontWeight: 700,
    color: "#0f172a",
  },
  sectionCard: {
    border: `1px solid ${documentColors.border}`,
    borderRadius: 6,
    marginBottom: 10,
    overflow: "hidden",
  },
  sectionHeader: {
    backgroundColor: "#eef2ff",
    paddingVertical: 6,
    paddingHorizontal: 8,
    display: "flex",
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    borderBottom: `1px solid ${documentColors.border}`,
  },
  sectionTitle: {
    fontSize: 10,
    fontWeight: 700,
    color: "#1e3a8a",
  },
  sectionDelta: {
    fontSize: 9,
    fontWeight: 700,
    color: "#334155",
  },
  sectionBody: {
    padding: 8,
    display: "flex",
    flexDirection: "column",
    rowGap: 8,
  },
  changeCard: {
    border: `1px solid ${documentColors.surfaceStrong}`,
    borderRadius: 6,
    padding: 6,
    backgroundColor: documentColors.white,
  },
  changeHeader: {
    display: "flex",
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 4,
    columnGap: 8,
  },
  changeType: {
    fontSize: 8,
    color: "#475569",
    marginBottom: 2,
  },
  changeDesignation: {
    fontSize: 10,
    fontWeight: 700,
    color: "#0f172a",
  },
  changeDelta: {
    fontSize: 9,
    fontWeight: 700,
    color: "#0f172a",
    textAlign: "right",
  },
  fieldTable: {
    border: `1px solid ${documentColors.surfaceStrong}`,
    borderRadius: 4,
    overflow: "hidden",
  },
  fieldRow: {
    display: "flex",
    flexDirection: "row",
    borderTop: `1px solid ${documentColors.surfaceStrong}`,
  },
  fieldHeadRow: {
    borderTop: "none",
    backgroundColor: documentColors.surface,
    fontWeight: 700,
  },
  fieldColLabel: {
    width: "32%",
    paddingVertical: 4,
    paddingHorizontal: 6,
    borderRight: `1px solid ${documentColors.surfaceStrong}`,
  },
  fieldColBefore: {
    width: "34%",
    paddingVertical: 4,
    paddingHorizontal: 6,
    borderRight: `1px solid ${documentColors.surfaceStrong}`,
  },
  fieldColAfter: {
    width: "34%",
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  fieldHeadText: {
    fontSize: 8,
    color: "#475569",
    fontWeight: 700,
  },
  fieldBodyText: {
    fontSize: 8.5,
    color: "#0f172a",
  },
  emptyState: {
    fontSize: 8.5,
    color: documentColors.muted,
  },
});

const CHANGELOG_NUMBER_FORMATTER = new Intl.NumberFormat("fr-FR", {
  maximumFractionDigits: 3,
});

const CHANGELOG_PERCENT_FORMATTER = new Intl.NumberFormat("fr-FR", {
  maximumFractionDigits: 2,
});

async function loadItems(input: {
  supabase: Supabase;
  tenantId: string;
  versionId: string;
  sizeHint: Pick<VersionWithProject, "content_revision">;
}) {
  return readAllEstimateItems(input);
}

async function loadLaborRatesByRoleId(input: {
  supabase: Supabase;
  tenantId: string;
  roleIds: string[];
}) {
  if (input.roleIds.length === 0) {
    return new Map<string, number>();
  }

  const { data, error } = await input.supabase
    .from("labor_roles")
    .select("id, hourly_rate_cents")
    .eq("tenant_id", input.tenantId)
    .in("id", input.roleIds);

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger les rôles MO.");
  }

  const rates = new Map<string, number>();
  ((data ?? []) as LaborRoleRate[]).forEach((role) => {
    rates.set(role.id, role.hourly_rate_cents ?? 0);
  });
  return rates;
}

// Template A excludes the annex on preliminary estimates even if a default requires it.
function omitsTermsAnnex(version: Pick<VersionWithProject, "quote_tenant" | "exclusions">) {
  return usesEstimateTemplateA(version.quote_tenant) && preliminaryOffer(version.exclusions).preliminary;
}

async function loadEstimateTermsTemplate(input: {
  version: Pick<VersionWithProject, "quote_tenant" | "exclusions">;
  supabase: Supabase;
  tenantId: string;
}): Promise<EstimateTermsTemplate | null> {
  if (omitsTermsAnnex(input.version)) return null;
  const { data, error } = await input.supabase
    .from("estimate_terms_templates")
    .select(
      "id, tenant_id, title, body, version, policy, is_active, legal_reviewed_at",
    )
    .eq("tenant_id", input.tenantId)
    .eq("is_active", true)
    .maybeSingle();

  if (error) {
    if (isEstimateTermsSchemaUnavailable(error)) {
      return canUseDevelopmentEstimateTerms()
        ? createDevelopmentEstimateTermsTemplate(input.tenantId, "development")
        : null;
    }

    throw mapSupabaseError(
      error,
      "Impossible de charger les conditions générales du devis.",
    );
  }
  if (!data) {
    return canUseDevelopmentEstimateTerms()
      ? createDevelopmentEstimateTermsTemplate(input.tenantId, "development")
      : null;
  }

  const row = data as EstimateTermsTemplateRow;
  return {
    id: row.id,
    tenantId: row.tenant_id,
    title: row.title.trim(),
    body: row.body.trim(),
    version: row.version,
    policy: row.policy,
    legalReviewedAt: row.legal_reviewed_at,
  };
}

function normalizedSupabaseError(error: SupabaseErrorLike) {
  return [error.message, error.details, error.hint]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase();
}

// PostgREST answers PGRST205 / « schema cache » for a table it has not reloaded yet,
// which happens for a moment after a deployment that touches the schema.
function isEstimateTermsSchemaUnavailable(error: SupabaseErrorLike) {
  const code = error.code?.toUpperCase() ?? "";
  const message = normalizedSupabaseError(error);

  return (
    message.includes("estimate_terms_templates") &&
    (code === "42P01" ||
      code === "PGRST205" ||
      message.includes("schema cache"))
  );
}

/** The company is read alongside the profile: its name is only the fallback of the issuer's. */
async function loadPdfIssuer(input: {
  company: Promise<{ name: string }>;
  supabase: Supabase;
  userId: string;
}): Promise<PdfIssuer> {
  const [{ data }, company] = await Promise.all([
    input.supabase
      .from("profiles")
      .select("full_name, job_title, phone, work_email")
      .eq("id", input.userId)
      .maybeSingle(),
    input.company,
  ]);
  const issuerDisplay = normalizeDocumentIssuerDisplay({
    issuerName: data?.full_name,
    issuerRole: data?.job_title,
    issuerEmail: data?.work_email,
    fallbackName: company.name,
  });

  return {
    name: issuerDisplay.displayName,
    role: issuerDisplay.displayRole || null,
    phone: data?.phone?.trim() || null,
    email: issuerDisplay.displayEmail || null,
  };
}

async function createSignedUrlOrThrow(input: {
  supabase: Supabase;
  filePath: string;
  /** Saved file name: the storage object is named by its hash, the attachment by the frozen reference. */
  downloadFilename: string;
}) {
  const { data, error } = await input.supabase.storage
    .from(ESTIMATE_DOCUMENTS_BUCKET)
    .createSignedUrl(input.filePath, SIGNED_URL_TTL_SECONDS);

  if (error || !data?.signedUrl) {
    const failure = classifyEstimatePdfStorageFailure(
      error ?? new Error("Missing signed PDF URL."),
      "sign",
    );
    throw internalError(
      failure.message,
      { reason: failure.reason },
      "PDF_GENERATION_FAILED",
    );
  }

  return withDownloadFilename(await browserStorageUrl(data.signedUrl), input.downloadFilename);
}

async function getDocumentRow(input: {
  supabase: Supabase;
  tenantId: string;
  versionId: string;
}) {
  const { data, error } = await input.supabase
    .from("estimate_documents")
    .select("*")
    .eq("tenant_id", input.tenantId)
    .eq("version_id", input.versionId)
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger le document PDF.");
  }

  return (data ?? null) as EstimateDocumentRow | null;
}

function capturedTerms(existing: EstimateDocumentRow | null, allowDevelopment: boolean) {
  const stored = parseEstimateTermsSnapshot(existing?.terms_snapshot);
  return stored && canUseEstimateTermsSnapshot(stored, allowDevelopment ? "development" : "production")
    ? stored : null;
}

// Keep a captured company version. An older development example can never
// take precedence over a newly activated company template on a new PDF.
function termsForNewPdf(stored: EstimateTermsSnapshot | null, template: EstimateTermsTemplate | null) {
  if (stored && (!stored.isDraft || template?.isDraft)) return stored;
  return template ? createEstimateTermsSnapshot(template) : null;
}

function resolveGenerationPurpose(
  options: PdfGenerateOptions,
): EstimatePdfGenerationPurpose {
  if (options.triggeredBy !== "send") return "manual";
  return options.dispatchId ? "email" : "workflow";
}

export async function markEstimatePdfProcessing(
  versionId: string,
  draftLockSessionId: string | null = null,
): Promise<EstimatePdfGenerationClaim> {
  const context = await getAuthenticatedContext();
  let access = await getVersionAccessOrThrow<VersionWithProject, EmbeddedProject>(
    context.supabase, versionId, context, PDF_VERSION_ACCESS
  );
  // Lot 2, sous-lots 2.1 puis 2.7 : le moteur est lu strictement ; une v3 fige son document (M5).
  const engine = requireEstimateEngineVersion(access.version);
  assertEstimatePdfMutationAllowed(access.version.status, "manual");
  assertCanWriteEstimateWorkflows(context.tenantRole);
  await assertDraftLockOwnedByCurrentUser({
    supabase: context.supabase,
    tenantId: context.tenantId,
    versionId,
    userId: context.userId,
    draftLockSessionId,
  });
  if (!draftLockSessionId) {
    throw conflict("Le verrou de cette page est requis pour préparer le PDF.", undefined, "LOCK_REQUIRED");
  }
  const publicationClient = createServiceRoleClient();
  // The page asks for the PDF as soon as this freeze ends: its thread starts meanwhile.
  prepareCommercialPdfThread();

  if (usesSaleCoefficients(engine)) {
    const frozen = await freezeEstimateV3DocumentSnapshot({
      supabase: context.supabase,
      rpcClient: publicationClient,
      tenantId: context.tenantId,
      versionId,
      expectedUpdatedAt: access.version.updated_at,
      expectedContentRevision: access.version.content_revision,
      actorUserId: context.userId,
      draftLockSessionId,
    });
    access = await getVersionAccessOrThrow<VersionWithProject, EmbeddedProject>(
      context.supabase, versionId, context, PDF_VERSION_ACCESS
    );
    if (access.version.updated_at !== frozen.updated_at || !hasFreshCalcSnapshot(access.version)) {
      throw conflict("Le devis a changé pendant la préparation du PDF.", undefined, "VERSION_CONFLICT");
    }
  }

  return beginEstimatePdfGeneration({
    client: publicationClient,
    versionId,
    tenantId: context.tenantId,
    actorUserId: context.userId,
    purpose: "manual",
  });
}

export async function markEstimatePdfFailed(
  versionId: string,
  message: string,
  claim: EstimatePdfGenerationClaim,
): Promise<void> {
  const context = await getAuthenticatedContext();
  await getVersionAccessOrThrow<VersionWithProject, EmbeddedProject>(
    context.supabase, versionId, context, PDF_VERSION_ACCESS
  );
  const publicationClient = createServiceRoleClient();

  await failEstimatePdfGeneration({
    client: publicationClient,
    versionId,
    tenantId: context.tenantId,
    actorUserId: context.userId,
    claim,
    message,
  });
}

export async function generateEstimatePdfNow(
  versionId: string,
  options: PdfGenerateOptions = {},
): Promise<PdfReadyPayload> {
  const context = await getAuthenticatedContext();
  const access = await getVersionAccessOrThrow<VersionWithProject, EmbeddedProject>(
    context.supabase, versionId, context, PDF_VERSION_ACCESS
  );
  requireEstimateEngineVersion(access.version);

  const existing = await getDocumentRow({
    supabase: context.supabase,
    tenantId: context.tenantId,
    versionId,
  });
  if (
    !options.force &&
    existing?.status === "ready" &&
    existing.last_error === null &&
    existing.published_content_revision === access.version.content_revision &&
    existing.file_path &&
    isCanonicalEstimatePdfPath({
      filePath: existing.file_path,
      tenantId: context.tenantId,
      projectId: access.project.id,
      versionId,
      sha256Hash: existing.sha256_hash,
    }) &&
    existing.generated_at
  ) {
    const downloadFilename = existing.document_filename ?? offerPdfFilenameFromSnapshot(existing.client_contract_snapshot);
    const downloadUrl = await createSignedUrlOrThrow({
      supabase: context.supabase,
      filePath: existing.file_path,
      downloadFilename,
    });

    return {
      status: "ready",
      download_url: downloadUrl,
      download_filename: downloadFilename,
      file_path: existing.file_path,
      sha256_hash: existing.sha256_hash ?? "",
      file_size_bytes: Number(existing.file_size_bytes ?? 0),
      generated_at: existing.generated_at,
    };
  }

  if (!options.publicationClaim) {
    assertEstimatePdfMutationAllowed(access.version.status, options.triggeredBy);
  }

  // Mutations are deliberately service-role-only in SQL and Storage. Failing
  // here when server configuration is absent prevents an impossible fallback
  // to the authenticated client from being mistaken for a supported path.
  const publicationClient = createServiceRoleClient();

  const claim =
    options.publicationClaim ??
    (await beginEstimatePdfGeneration({
      client: publicationClient,
      versionId,
      tenantId: context.tenantId,
      actorUserId: context.userId,
      purpose: resolveGenerationPurpose(options),
      dispatchId: options.dispatchId,
    }));

  try {
    const offer = await prepareOfferPdf({
      context, access, versionId, existing, layout: options.layout, publication: { claim, publicationClient },
    });
    return await renderAndPublishOfferPdf({ context, access, versionId, claim, publicationClient, ...offer });
  } catch (error) {
    try {
      const message =
        error instanceof Error && error.message.trim().length > 0
          ? error.message.trim()
          : "Échec generation PDF";

      await failEstimatePdfGeneration({
        client: publicationClient,
        versionId,
        tenantId: context.tenantId,
        actorUserId: context.userId,
        claim,
        message,
      });
    } catch {
      // Best effort status update when generation fails.
    }

    throw error;
  }
}

type Publication = { claim: EstimatePdfGenerationClaim; publicationClient: Supabase };

/** A preview uses the same calculation, issuer, layout and terms as publication.
 * Only a draft preview may project V3 amounts in memory without a stored freeze. */
async function prepareOfferPdf(input: {
  context: AuthenticatedContext;
  access: VersionAccess;
  versionId: string;
  existing: EstimateDocumentRow | null;
  layout?: EstimatePdfLayoutOptions;
  publication?: Publication;
}) {
  const { context, access, versionId, existing, layout, publication } = input;
  prepareCommercialPdfThread();
  const engine = requireEstimateEngineVersion(access.version);
  // The terms depend on the version alone: they are read alongside the lines, whichever reader these use.
  const pendingPreview = !publication && usesSaleCoefficients(engine)
    ? loadEstimateV3DocumentSource({ supabase: context.supabase, tenantId: context.tenantId, versionId })
    : null;
  const [preview, items, termsTemplate] = await Promise.all([
    pendingPreview,
    pendingPreview ? pendingPreview.then(source => source.items) : loadItems({
      supabase: context.supabase,
      tenantId: context.tenantId,
      versionId,
      sizeHint: access.version,
    }),
    loadEstimateTermsTemplate({
      version: access.version,
      supabase: context.supabase,
      tenantId: context.tenantId,
    }),
  ]);
  const allowDevelopmentTerms = canUseDevelopmentEstimateTerms();
  const termsConfiguration = toEstimatePdfTermsConfiguration(termsTemplate);
  const requestedLayout = layout ?? (publication
    ? normalizeEstimatePdfLayoutOptions(existing?.layout_options ?? DEFAULT_ESTIMATE_PDF_LAYOUT)
    : defaultPreviewLayout(existing, termsConfiguration));
  let effectiveLayout = applyEstimateTermsPolicy(normalizeEstimatePdfLayoutOptions(requestedLayout), termsConfiguration);
  const stored = capturedTerms(existing, allowDevelopmentTerms);
  const termsSnapshot = effectiveLayout.includeTerms
    ? termsForNewPdf(stored, termsTemplate)
    : omitsTermsAnnex(access.version) ? null : stored;
  // Only the renderer of a draft can distinguish blanks from actual zeros.
  // Adapt a disposable copy after calculation. Publication always receives
  // the original quantities and the strict contract checks them unchanged.
  const draftMissingQuantities = publication ? undefined : new Set<string>();
  const rowsForContract = (mayBeBlank: (id: string) => boolean) => !draftMissingQuantities ? items : items.map(item => {
    if (item.item_type !== "line" || item.quantity !== null || !mayBeBlank(item.id)) return item;
    draftMissingQuantities.add(item.id);
    return { ...item, quantity: 0 };
  });
  const offer = (clientContract: ClientContract1 | ClientContract2) =>
    ({ clientContract, layout: effectiveLayout, termsSnapshot, allowDevelopmentTerms,
      ...(draftMissingQuantities ? { draftMissingQuantities } : {}) });
  const identity = () => resolveOfferIdentity({ context, access, versionId, publication });
  const contentRevision = publication?.claim.contentRevision ?? access.version.content_revision;
  const amountsSource = resolveEstimateAmountsSource(engine, access.version);
  if (usesSaleCoefficients(engine)) {
    // Publication still requires the frozen V3 amounts of this exact revision.
    // A read-only draft uses the same in-memory projection as its preview.
    if (!preview && amountsSource !== "frozen") {
      throw conflict("Le devis a changé pendant la préparation du PDF.", undefined, "VERSION_CONFLICT");
    }
    const version = preview?.version ?? access.version;
    const prepared = prepareEstimateV3DocumentData({ calcEngineVersion: 3, items, currency: version.currency,
      version: { ...version, gross_ht_cents: version.gross_ht_cents ?? null, discount_applied_cents: version.discount_applied_cents ?? null,
        commercial_rounding_cents: version.commercial_rounding_cents ?? null },
      validiteJours: version.validite_jours, layout: effectiveLayout });
    effectiveLayout = prepared.layout;
    const captured = await identity();
    await assertEstimateVersionUnchanged({ supabase: context.supabase, version: access.version });
    return offer(buildClientContract2({
      version: { ...offerContractVersion({ access, versionId, contentRevision, tenantId: context.tenantId }), calcEngineVersion: 3 },
      ...captured, sourceRows: rowsForContract(id => prepared.v3.linesById[id].pricingStatus !== "priced"),
      prepared, exclusions: access.version.exclusions,
    }));
  } else {
    const calcEngineVersion = requireHistoricalEngine(engine);
    const lineItems = items.filter((item) => item.item_type === "line");
    const preserveStoredSnapshot = amountsSource === "frozen";

    const laborRoleIds = preserveStoredSnapshot ? [] : Array.from(
      new Set(
        lineItems
          .flatMap((item) => [
            item.labor_role_id,
            item.labor_role_atelier_id,
            item.labor_role_chantier_id,
          ])
          .filter((value): value is string => Boolean(value)),
      ),
    );
    const laborRatesByRoleId = await loadLaborRatesByRoleId({
      supabase: context.supabase,
      tenantId: context.tenantId,
      roleIds: laborRoleIds,
    });

    const lineItemsForTotals = lineItems.map((item) => ({
      ...item,
      labor_role_hourly_rate_cents: item.labor_role_id
        ? (laborRatesByRoleId.get(item.labor_role_id) ?? 0)
        : 0,
      labor_role_atelier_hourly_rate_cents: item.labor_role_atelier_id
        ? (laborRatesByRoleId.get(item.labor_role_atelier_id) ?? 0)
        : 0,
      labor_role_chantier_hourly_rate_cents: item.labor_role_chantier_id
        ? (laborRatesByRoleId.get(item.labor_role_chantier_id) ?? 0)
        : 0,
    }));

    // EST-E26 (T6, étape 5) : le PDF respecte le flag tenant réel au lieu du
    // `isLaborSplitEnabled: false` codé en dur, pour être cohérent avec l'écran.
    const isLaborSplitEnabled = preserveStoredSnapshot
      ? true
      : await isFeatureEnabled(context.tenantId, "EST_031_LABOR_SPLIT", {
          supabase: context.supabase,
        });

    // EST-E26 (T6, étape 6) : barème du tenant injecté (marginTiers requis).
    // Hors brouillon, le mode est figé : le PDF d’un devis transmis reproduit la
    // marge persistée, pas le barème du jour (cf. resolveRenderMarginMode).
    const renderMarginMode = resolveRenderMarginMode(
      access.version.status,
      access.version.margin_mode
    );
    const marginTiers =
      !preserveStoredSnapshot && renderMarginMode === "tiered"
        ? await loadMarginTiersForTotals({
            supabase: context.supabase,
            tenantId: access.version.tenant_id,
          })
        : [];

    const vatReverseCharge =
      access.version.contractor_role === "subcontractor";
    const storedBreakdown = preserveStoredSnapshot
      ? buildLegacyDocumentBreakdown({
          items,
          marginMultiplier: access.version.margin_multiplier,
          discountCents: isLegacyEngine(calcEngineVersion)
            ? computeStoredDiscountCents(access.version, items) : 0,
          taxRateBp: access.version.tax_rate_bp,
          isLaborSplitEnabled: true,
          laborRateById: {},
          calcEngineVersion,
          globalCoefficient: access.version.global_coefficient,
          preserveStoredSnapshot: true,
          versionTotals: {
            status: access.version.status,
            discount_bp: access.version.discount_bp,
            discount_mode: access.version.discount_mode,
            discount_steps: access.version.discount_steps,
            discount_amount_cents: access.version.discount_amount_cents,
            calc_engine_version: access.version.calc_engine_version,
            content_revision: access.version.content_revision,
            calc_snapshot_content_revision: access.version.calc_snapshot_content_revision,
            calc_snapshot_context: access.version.calc_snapshot_context,
            total_ht_cents: access.version.total_ht_cents,
            total_tax_cents:
              isLegacyEngine(calcEngineVersion) ? access.version.total_tax_cents
                : access.version.total_tax_cents - access.version.rounding_adjustment_cents,
            total_ttc_cents: access.version.total_ttc_cents,
            rounding_adjustment_cents:
              access.version.rounding_adjustment_cents,
          },
        })
      : null;
    const computedTotals =
      storedBreakdown?.totals ??
      (() => {
        const baseTotals = computeEstimateTotals({
          lineItems: lineItemsForTotals,
          marginMultiplier: access.version.margin_multiplier,
          marginMode: renderMarginMode,
          marginTiers,
          isLaborSplitEnabled,
          discountCents: 0,
          discountMode: access.version.discount_mode,
          discountStepsBp: access.version.discount_steps,
          globalCoefficient: access.version.global_coefficient,
          taxRateBp: access.version.tax_rate_bp,
          roundingMode: access.version.rounding_mode,
          roundingStepCents: access.version.rounding_step_cents,
          vatReverseCharge,
        });
        const fallbackDiscountCents =
          access.version.discount_amount_cents ??
          (baseTotals.saleSubtotalCents > 0
            ? Math.round(
                (baseTotals.saleSubtotalCents * access.version.discount_bp) /
                  10000,
              )
            : 0);
        return computeEstimateTotals({
          lineItems: lineItemsForTotals,
          marginMultiplier: access.version.margin_multiplier,
          marginMode: renderMarginMode,
          marginTiers,
          isLaborSplitEnabled,
          discountCents: fallbackDiscountCents,
          discountMode: access.version.discount_mode,
          discountStepsBp: access.version.discount_steps,
          globalCoefficient: access.version.global_coefficient,
          taxRateBp: access.version.tax_rate_bp,
          roundingMode: access.version.rounding_mode,
          roundingStepCents: access.version.rounding_step_cents,
          vatReverseCharge,
        });
      })();

    const totalHtCents = computedTotals.saleTotalCents;
    const totalTaxCents = computedTotals.taxCents;
    const totalTtcCents = computedTotals.roundedTtcCents;
    const roundingAdjustmentCents = computedTotals.roundingAdjustmentCents;

    const documentBreakdown = storedBreakdown ?? buildLegacyDocumentBreakdown({
      items,
      marginMultiplier: computedTotals.appliedMarginMultiplier,
      discountCents: computedTotals.discountCents,
      taxRateBp: access.version.tax_rate_bp,
      isLaborSplitEnabled,
      laborRateById: Object.fromEntries(laborRatesByRoleId.entries()),
      calcEngineVersion,
      globalCoefficient: access.version.global_coefficient,
    });
    const prepared = prepareEstimateDocumentData({
      items,
      // EST-E26 (T6, étape 12) : le PDF dérive du même breakdown que le document
      // écran — plus de recalcul parallèle des sections et des lignes.
      breakdown: documentBreakdown,
      calcEngineVersion,
      preserveStoredSnapshot,
      vatReverseCharge,
      taxRateBp: access.version.tax_rate_bp,
      currency: access.version.currency,
      validiteJours: access.version.validite_jours,
      layout: effectiveLayout,
    });
    effectiveLayout = prepared.layout;
    const { project: capturedProject, issuer: capturedIssuer, company: capturedCompany } = await identity();
    await assertEstimateVersionUnchanged({ supabase: context.supabase, version: access.version });
    const clientContract = captureOfferClientContract({
      version: { ...offerContractVersion({ access, versionId, contentRevision, tenantId: context.tenantId }), calcEngineVersion },
      project: capturedProject, issuer: capturedIssuer, company: capturedCompany,
      sourceRows: rowsForContract(() => true), prepared, sourceLineIds: new Set(documentBreakdown.lineById.keys()),
      footer: { totalHtCents, actualVatCents: totalTaxCents, amountDueCents: totalTtcCents, roundingAdjustmentCents },
      exclusions: access.version.exclusions,
    });
    return offer(clientContract);
  }
}

/** A direct download and a preview without options retain the prepared layout.
 * Only a first preview uses the company's default for optional terms. */
function defaultPreviewLayout(existing: EstimateDocumentRow | null, terms: ReturnType<typeof toEstimatePdfTermsConfiguration>) {
  return normalizeEstimatePdfLayoutOptions(existing?.layout_options, {
    ...DEFAULT_ESTIMATE_PDF_LAYOUT, includeTerms: terms.policy === "default",
  });
}

/** Read-only output. Never reserve, freeze, publish, issue or replace a document here. */
export async function readNativeEstimatePdf(versionId: string, revision: number, layout?: EstimatePdfLayoutOptions) {
  const context = await getAuthenticatedContext();
  const access = await getVersionAccessOrThrow<VersionWithProject, EmbeddedProject>(
    context.supabase, versionId, context, PDF_VERSION_ACCESS,
  );
  const query = { supabase: context.supabase, tenantId: context.tenantId, versionId };
  if (revision !== access.version.content_revision) {
    throw conflict("La version a changé. Rechargez l'aperçu.", undefined, "VERSION_CONFLICT");
  }
  if (access.version.status !== "draft") {
    const { buffer, proof, documentFilename } = await loadVerifiedOfferDocument(query);
    if (proof.publishedContentRevision !== revision) {
      throw conflict("La copie a changé. Rechargez l'aperçu.", undefined, "VERSION_CONFLICT");
    }
    return { buffer, filename: documentFilename ?? offerPdfFilenameFromSnapshot(proof.clientContractSnapshot) };
  }

  const existing = await getDocumentRow(query);
  const offer = await prepareOfferPdf({ context, access, versionId, existing, layout });
  const buffer = await renderOfferPdf({ access, ...offer });
  await assertEstimateVersionUnchanged({ supabase: context.supabase, version: access.version });
  const storedName = existing?.status === "ready" && !existing.last_error &&
    existing.published_content_revision === revision ? existing.document_filename : null;
  return { buffer, filename: storedName ?? offerPdfFilename(offer.clientContract.project) };
}

/** Bloc `version` commun aux contrats client 1 et 2, sans le moteur (posé par l'appelant). */
function offerContractVersion(input: {
  access: VersionAccess;
  versionId: string;
  contentRevision: number;
  tenantId: string;
}): Omit<ClientContract1["version"], "calcEngineVersion"> {
  const { version, project } = input.access;
  return {
    id: input.versionId, tenantId: input.tenantId, projectId: project.id,
    number: version.version_number, contentRevision: input.contentRevision,
    dateDevis: version.date_devis, validiteJours: version.validite_jours,
    currency: normalizeEstimateCurrency(version.currency) ?? "EUR",
    contractorRole: version.contractor_role === "subcontractor" ? "subcontractor" : "principal", taxRateBp: version.tax_rate_bp,
  };
}

/** Identité affichée : celle de la version, ou celle figée par la réservation d'un envoi. */
async function resolveOfferIdentity(input: {
  context: AuthenticatedContext;
  access: VersionAccess;
  versionId: string;
  publication?: Publication;
}): Promise<Pick<ClientContract1, "project" | "issuer" | "company">> {
  const { context, access, versionId, publication } = input;
  // TI-768 : l'interlocuteur de l'affaire, absent sans interlocuteur, comme public.capture_estimate_offer_identity.
  const capturedProject: ClientContract1["project"] = withOfferClientContact({
    name: access.project.name,
    reference: access.project.reference ?? null,
    estimateReference: formatEstimateReference(access.project.estimate_reference, access.version.version_number),
    clientName: access.project.client_name?.trim() || null,
    siteAddress: access.project.site_address?.trim() || null,
  }, embeddedOfferClientContact(access.project.customer_contact));
  if (publication?.claim.purpose === "email") {
    const { claim, publicationClient } = publication;
    const { data: dispatch, error } = await publicationClient.from("estimate_emails")
      .select("request_contract_version, offer_identity_snapshot, status")
      .eq("tenant_id", context.tenantId).eq("version_id", versionId)
      .eq("id", claim.dispatchId!).single();
    const identity = dispatch?.offer_identity_snapshot as unknown as {
      schemaVersion: number;
      version: { id: string; tenantId: string; projectId: string; contentRevision: number };
      project: ClientContract1["project"]; issuer: ClientContract1["issuer"]; company: ClientContract1["company"];
    } | null;
    if (error || dispatch?.request_contract_version !== 2 || dispatch.status !== "preparing" || !identity
      || identity.schemaVersion !== 1 || Object.keys(identity).length !== 5 || !identity.version
      || Object.keys(identity.version).length !== 4 || identity.version.id !== versionId
      || identity.version.tenantId !== context.tenantId || identity.version.projectId !== access.project.id
      || identity.version.contentRevision !== claim.contentRevision || identity.issuer?.userId !== context.userId) {
      throw conflict("La préparation de cette offre a changé.", undefined, "ESTIMATE_EMAIL_DISPATCH_CONFLICT");
    }
    return { project: identity.project, issuer: identity.issuer, company: identity.company };
  }
  const pendingCompany = loadOfferCompany(context);
  const [company, issuer] = await Promise.all([pendingCompany, loadPdfIssuer({ ...context, company: pendingCompany })]);
  return { project: capturedProject, company, issuer: {
    userId: context.userId, displayName: issuer.name, displayRole: issuer.role,
    phone: issuer.phone, email: issuer.email,
  } };
}

async function renderOfferPdf(input: Awaited<ReturnType<typeof prepareOfferPdf>> & { access: VersionAccess }) {
  const { access, clientContract, layout: effectiveLayout, termsSnapshot, allowDevelopmentTerms } = input;
  const presentation = parseOfferPresentation({ contract: clientContract, layout: effectiveLayout, terms: termsSnapshot },
    { allowDevelopmentTerms });
  const pdfInput = {
    templateA: usesEstimateTemplateA(access.version.quote_tenant),
    ...presentation,
    draftMissingQuantities: input.draftMissingQuantities,
    allowDevelopmentTerms,
  };

  try {
    return await renderCommercialPdf(pdfInput);
  } catch (error) {
    if (error instanceof EstimatePdfRefusal) {
      throw unprocessableEntity(error.message, undefined, "ESTIMATE_PDF_PAGE_OVERFLOW");
    }
    throw internalError("Impossible de générer le binaire PDF.", error);
  }
}

/** Rendu, dépôt immuable et publication d'une copie commerciale (contrat 1 ou 2). */
async function renderAndPublishOfferPdf(input: {
  context: AuthenticatedContext;
  access: VersionAccess;
  versionId: string;
  claim: EstimatePdfGenerationClaim;
  publicationClient: Supabase;
  allowDevelopmentTerms: boolean;
  clientContract: ClientContract1 | ClientContract2;
  layout: EstimatePdfLayoutOptions;
  termsSnapshot: EstimateTermsSnapshot | null;
}): Promise<PdfReadyPayload> {
  const { context, access, versionId, claim, publicationClient, clientContract } = input;
  const effectiveLayout = input.layout;
  const termsSnapshot = input.termsSnapshot;
  const storageClient = publicationClient;
  const pdfBuffer = await renderOfferPdf(input);
  const sha256Hash = createHash("sha256")
    .update(pdfBuffer)
    .digest("hex")
    .toLowerCase();
  const filePath = buildContentAddressedEstimatePdfPath({
    tenantId: context.tenantId,
    projectId: access.project.id,
    versionId,
    sha256Hash,
  });

  // A long CPU render can outlive pooled sockets while their close events
  // remain unprocessed. Let poll and close callbacks run before the one upload.
  await setImmediate();
  await setImmediate();

  const { error: uploadError } = await storageClient.storage
    .from(ESTIMATE_DOCUMENTS_BUCKET)
    .upload(filePath, pdfBuffer, {
      contentType: "application/pdf",
      upsert: false,
    });

  if (
    uploadError &&
    !isImmutableStorageObjectAlreadyPresent(uploadError)
  ) {
    logEstimatePdfStorageFailure(uploadError, "upload", pdfBuffer.byteLength);
    const failure = classifyEstimatePdfStorageFailure(uploadError, "upload");
    throw internalError(
      failure.message,
      { reason: failure.reason },
      "PDF_GENERATION_FAILED",
    );
  }

  const generatedAt = new Date().toISOString();

  const published = await publishEstimatePdfGeneration({
    client: publicationClient,
    versionId,
    tenantId: context.tenantId,
    actorUserId: context.userId,
    claim,
    filePath,
    sha256Hash,
    fileSizeBytes: pdfBuffer.byteLength,
    generatedAt,
    layoutOptions: effectiveLayout as unknown as Json,
    termsSnapshot: termsSnapshot as unknown as Json | null,
    clientContractSnapshot: clientContract,
  });

  const downloadFilename = published?.document_filename ?? offerPdfFilename(clientContract.project);
  const downloadUrl = await createSignedUrlOrThrow({
    supabase: context.supabase,
    filePath,
    downloadFilename,
  });

  return {
    status: "ready",
    download_url: downloadUrl,
    download_filename: downloadFilename,
    file_path: filePath,
    sha256_hash: sha256Hash,
    file_size_bytes: pdfBuffer.byteLength,
    generated_at: generatedAt,
  };
}

export async function getEstimatePdfLayoutConfiguration(
  versionId: string,
): Promise<EstimatePdfLayoutConfiguration> {
  const context = await getAuthenticatedContext();
  const access = await getVersionAccessOrThrow<VersionWithProject, EmbeddedProject>(
    context.supabase, versionId, context, PDF_VERSION_ACCESS
  );
  const [items, termsTemplate, existing] = await Promise.all([
    loadItems({
      supabase: context.supabase,
      tenantId: context.tenantId,
      versionId,
      sizeHint: access.version,
    }),
    loadEstimateTermsTemplate({
      version: access.version,
      supabase: context.supabase,
      tenantId: context.tenantId,
    }),
    getDocumentRow({ supabase: context.supabase, tenantId: context.tenantId, versionId }),
  ]);
  const terms = toEstimatePdfTermsConfiguration(termsTemplate);
  const stored = capturedTerms(existing, canUseDevelopmentEstimateTerms());
  if (termsTemplate && stored && (!stored.isDraft || termsTemplate.isDraft)) {
    terms.title = stored.title;
    terms.version = stored.version;
  }
  const structure = summarizeEstimateDocumentStructure(items);
  const templateA = usesEstimateTemplateA(access.version.quote_tenant);
  const { preliminary, limits } = preliminaryOffer(access.version.exclusions);
  await assertEstimateVersionUnchanged({ supabase: context.supabase, version: access.version });

  return {
    ...structure,
    ...(templateA && preliminary && { preliminary }),
    hasConditions: Boolean(templateA ? limits.trim() : access.version.exclusions?.trim()),
    terms,
  };
}

export async function resolveEstimatePdfPreviewLayout(
  versionId: string,
  requestedLayout?: EstimatePdfLayoutOptions,
) {
  const context = await getAuthenticatedContext();
  const access = await getVersionAccessOrThrow<VersionWithProject, EmbeddedProject>(
    context.supabase, versionId, context, PDF_VERSION_ACCESS
  );
  const issued = access.version.status !== "draft";
  const templateA = usesEstimateTemplateA(access.version.quote_tenant);
  const [termsTemplate, existing] = await Promise.all([
    issued ? null : loadEstimateTermsTemplate({
      version: access.version, supabase: context.supabase, tenantId: context.tenantId,
    }),
    getDocumentRow({ supabase: context.supabase, tenantId: context.tenantId, versionId }),
  ]);
  const stored = capturedTerms(existing, canUseDevelopmentEstimateTerms());
  // Never add today's terms to an issued copy, even when a newer policy requires them.
  if (issued) {
    const layout = normalizeEstimatePdfLayoutOptions(existing?.layout_options);
    if (layout.includeTerms && (omitsTermsAnnex(access.version) || !stored)) {
      return { layout, terms: null, originalOnly: true, templateA };
    }
    return { layout, terms: layout.includeTerms ? stored : null, templateA };
  }
  const configuration = toEstimatePdfTermsConfiguration(termsTemplate);
  const layout = applyEstimateTermsPolicy(requestedLayout ?? defaultPreviewLayout(existing, configuration), configuration);
  const terms = layout.includeTerms ? termsForNewPdf(stored, termsTemplate) : null;
  return { layout, terms, templateA };
}

export async function getEstimatePdfStatus(
  versionId: string,
): Promise<PdfStatusPayload> {
  const context = await getAuthenticatedContext();
  const access = await getVersionAccessOrThrow<VersionWithProject, EmbeddedProject>(
    context.supabase, versionId, context, PDF_VERSION_ACCESS
  );

  const row = await getDocumentRow({
    supabase: context.supabase,
    tenantId: context.tenantId,
    versionId,
  });

  if (!row) {
    return {
      status: "missing",
    };
  }

  if (row.status === "processing") {
    return {
      status: "processing",
      last_error: row.last_error ?? undefined,
    };
  }

  if (row.status === "failed") {
    return {
      status: "failed",
      last_error: row.last_error ?? undefined,
    };
  }

  if (
    row.last_error !== null ||
    row.published_content_revision !== access.version.content_revision
  ) {
    return {
      status: "failed",
      last_error:
        row.last_error ??
        "Le document PDF ne correspond plus à la révision courante du devis.",
    };
  }

  if (!row.file_path) {
    return {
      status: "failed",
      last_error: "Chemin du document PDF manquant.",
    };
  }

  if (
    !isCanonicalEstimatePdfPath({
      filePath: row.file_path,
      tenantId: context.tenantId,
      projectId: access.project.id,
      versionId,
      sha256Hash: row.sha256_hash,
    })
  ) {
    return {
      status: "failed",
      last_error: "Chemin du document PDF non conforme.",
    };
  }

  const downloadFilename = row.document_filename ?? offerPdfFilenameFromSnapshot(row.client_contract_snapshot);
  const downloadUrl = await createSignedUrlOrThrow({
    supabase: context.supabase,
    filePath: row.file_path,
    downloadFilename,
  });

  return {
    status: "ready",
    download_url: downloadUrl,
    download_filename: downloadFilename,
    file_path: row.file_path,
    sha256_hash: row.sha256_hash ?? undefined,
    generated_at: row.generated_at ?? undefined,
    file_size_bytes:
      row.file_size_bytes === null ? undefined : Number(row.file_size_bytes),
  };
}

function formatChangelogDelta(cents: number, currency: SupportedEstimateCurrency) {
  const prefix = cents > 0 ? "+" : "";
  return `${prefix}${formatCurrency(cents, currency)}`;
}

function formatChangelogFieldValue(
  field: EstimateVersionChangelogField,
  value: string | number | null,
  currency: SupportedEstimateCurrency,
) {
  if (value === null) return "-";

  if (field.kind === "money") {
    if (typeof value !== "number") return value;
    return formatCurrency(value, currency);
  }

  if (field.kind === "percent") {
    if (typeof value !== "number") return value;
    return `${CHANGELOG_PERCENT_FORMATTER.format(value / 100)}%`;
  }

  if (field.kind === "number") {
    if (typeof value !== "number") return value;
    return CHANGELOG_NUMBER_FORMATTER.format(value);
  }

  return String(value);
}

function changelogChangeLabel(
  changeType: EstimateVersionChangelogChange["changeType"],
) {
  if (changeType === "added") return "Ajout";
  if (changeType === "removed") return "Suppression";
  return "Modification";
}

function changelogEntityLabel(
  entityType: EstimateVersionChangelogChange["entityType"],
) {
  if (entityType === "section") return "Section";
  return "Ligne";
}

function buildEstimateChangelogPdfDocument(input: {
  changelog: EstimateVersionChangelog;
  currency: SupportedEstimateCurrency;
  previousVersionLabel: string;
  currentVersionLabel: string;
}) {
  return (
    <Document>
      <Page size="A4" style={changelogStyles.page}>
        <Text style={changelogStyles.title}>Annexe - Changelog</Text>
        <Text style={changelogStyles.subtitle}>
          {input.previousVersionLabel} -&gt; {input.currentVersionLabel}
        </Text>

        <View style={changelogStyles.summaryGrid}>
          <View style={changelogStyles.summaryCard}>
            <Text style={changelogStyles.summaryLabel}>Ajouts</Text>
            <Text style={changelogStyles.summaryValue}>
              {input.changelog.summary.addedCount}
            </Text>
          </View>
          <View style={changelogStyles.summaryCard}>
            <Text style={changelogStyles.summaryLabel}>Suppressions</Text>
            <Text style={changelogStyles.summaryValue}>
              {input.changelog.summary.removedCount}
            </Text>
          </View>
          <View style={changelogStyles.summaryCard}>
            <Text style={changelogStyles.summaryLabel}>Modifications</Text>
            <Text style={changelogStyles.summaryValue}>
              {input.changelog.summary.modifiedCount}
            </Text>
          </View>
          <View style={changelogStyles.summaryCard}>
            <Text style={changelogStyles.summaryLabel}>Delta HT total</Text>
            <Text style={changelogStyles.summaryValue}>
              {formatChangelogDelta(input.changelog.summary.deltaHtCents, input.currency)}
            </Text>
          </View>
          <View style={changelogStyles.summaryCard}>
            <Text style={changelogStyles.summaryLabel}>Delta TTC total</Text>
            <Text style={changelogStyles.summaryValue}>
              {formatChangelogDelta(input.changelog.summary.deltaTtcCents, input.currency)}
            </Text>
          </View>
          <View style={changelogStyles.summaryCard}>
            <Text style={changelogStyles.summaryLabel}>Lignes changelog</Text>
            <Text style={changelogStyles.summaryValue}>
              {input.changelog.summary.totalChangeCount}
            </Text>
          </View>
        </View>

        {input.changelog.sections.map((section) => (
          <View key={section.key} style={changelogStyles.sectionCard}>
            <View style={changelogStyles.sectionHeader}>
              <Text style={changelogStyles.sectionTitle}>{section.label}</Text>
              <Text style={changelogStyles.sectionDelta}>
                HT {formatChangelogDelta(section.deltaHtCents, input.currency)} | TTC{" "}
                {formatChangelogDelta(section.deltaTtcCents, input.currency)}
              </Text>
            </View>

            <View style={changelogStyles.sectionBody}>
              {section.changes.map((change) => (
                <View key={change.key} style={changelogStyles.changeCard}>
                  <View style={changelogStyles.changeHeader}>
                    <View>
                      <Text style={changelogStyles.changeType}>
                        {changelogChangeLabel(change.changeType)} -{" "}
                        {changelogEntityLabel(change.entityType)}
                      </Text>
                      <Text style={changelogStyles.changeDesignation}>
                        {change.designation}
                      </Text>
                    </View>
                    <Text style={changelogStyles.changeDelta}>
                      HT {formatChangelogDelta(change.deltaHtCents, input.currency)}
                      {"\n"}
                      TTC {formatChangelogDelta(change.deltaTtcCents, input.currency)}
                    </Text>
                  </View>

                  {change.fields.length > 0 ? (
                    <View style={changelogStyles.fieldTable}>
                      <View
                        style={[
                          changelogStyles.fieldRow,
                          changelogStyles.fieldHeadRow,
                        ]}
                      >
                        <View style={changelogStyles.fieldColLabel}>
                          <Text style={changelogStyles.fieldHeadText}>
                            Champ
                          </Text>
                        </View>
                        <View style={changelogStyles.fieldColBefore}>
                          <Text style={changelogStyles.fieldHeadText}>
                            {input.previousVersionLabel}
                          </Text>
                        </View>
                        <View style={changelogStyles.fieldColAfter}>
                          <Text style={changelogStyles.fieldHeadText}>
                            {input.currentVersionLabel}
                          </Text>
                        </View>
                      </View>

                      {change.fields.map((field) => (
                        <View
                          key={`${change.key}:${field.field}:${String(field.beforeValue)}:${String(field.afterValue)}`}
                          style={changelogStyles.fieldRow}
                        >
                          <View style={changelogStyles.fieldColLabel}>
                            <Text style={changelogStyles.fieldBodyText}>
                              {field.label}
                            </Text>
                          </View>
                          <View style={changelogStyles.fieldColBefore}>
                            <Text style={changelogStyles.fieldBodyText}>
                              {formatChangelogFieldValue(
                                field,
                                field.beforeValue,
                                input.currency,
                              )}
                            </Text>
                          </View>
                          <View style={changelogStyles.fieldColAfter}>
                            <Text style={changelogStyles.fieldBodyText}>
                              {formatChangelogFieldValue(
                                field,
                                field.afterValue,
                                input.currency,
                              )}
                            </Text>
                          </View>
                        </View>
                      ))}
                    </View>
                  ) : (
                    <Text style={changelogStyles.emptyState}>
                      Aucun détail champ disponible.
                    </Text>
                  )}
                </View>
              ))}
            </View>
          </View>
        ))}
      </Page>
    </Document>
  );
}

export async function renderEstimateChangelogPdfBuffer(input: {
  changelog: EstimateVersionChangelog;
  currency: SupportedEstimateCurrency;
  previousVersionLabel: string;
  currentVersionLabel: string;
}): Promise<Buffer> {
  const document = buildEstimateChangelogPdfDocument(input);

  try {
    return await renderToBuffer(document);
  } catch (error) {
    throw internalError("Impossible de générer le PDF du changelog.", error);
  }
}
