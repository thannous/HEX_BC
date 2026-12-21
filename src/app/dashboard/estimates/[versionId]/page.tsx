import { estimatePreviewCompany } from "@/lib/estimates/offer-company-server";
import { PreliminaryNotice } from "@/components/estimate-document/PreliminaryNotice";
import { preliminaryOffer } from "@/lib/estimates/preliminary";
import { headers } from "next/headers";
import { getEstimateSendBlockers } from "@/lib/estimates/version-lifecycle-server";
import Link from "next/link";
import { NavigationLink } from "@/components/navigation/NavigationFeedback";
import { notFound } from "next/navigation";
import { GitCompareArrowsIcon, PencilIcon } from "lucide-react";

import { renderInitialEstimate } from "./initial-estimate";
import { readApprovalVersionAccess } from "@/lib/estimates/request-version-access";
import { EstimateDocument } from "@/components/EstimateDocument";
import { PageHeader } from "@/components/layout/page-header";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { NativePdfActions } from "./print/NativePdfActions";
import { PrepareClientMailButton } from "@/components/estimates/client-mail/PrepareClientMailButton";
import { EstimateDetailActionsMenu } from "@/components/estimates/EstimateDetailActionsMenu";
import { EstimateApprovalActions } from "@/components/estimates/EstimateApprovalActions";
import { EstimateApprovalDecisionJournalCard } from "@/components/estimates/EstimateApprovalDecisionJournalCard";
import { EstimateApprovalSection } from "@/components/estimates/EstimateApprovalSection";
import { EstimateApprovalSummaryCard } from "@/components/estimates/EstimateApprovalSummaryCard";
import { EstimateTimeline } from "@/components/estimates/EstimateTimeline";
import { EstimateStatusActions } from "@/components/estimates/EstimateStatusActions";
import { VariantComparisonTable } from "@/components/estimates/VariantComparisonTable";
import { fetchAffaireHubPlansSummary } from "@/lib/affaires/server";
import { fetchAffaireRegisterSummary } from "@/lib/affaires/register-read-server";
import {
  SealIntegrityBadge,
  type SealIntegrityState,
} from "@/components/estimates/SealIntegrityBadge";
import { getUserContext } from "@/lib/auth/server";
import { LABOR_SPLIT_FEATURE_FLAG_KEY } from "@/lib/feature-flag-keys";
import { isFeatureEnabled } from "@/lib/feature-flags";
import {
  computeEstimateTotals,
  computeReadOnlyTotals,
  computeStoredDiscountCents,
} from "@/lib/estimate-calculations";
import { EstimateEngineUnavailableNotice } from "@/components/estimates/EstimateEngineUnavailableNotice";
import { EstimateV3DraftSummary } from "@/components/estimates/v3/EstimateV3DraftSummary";
import { resolveEstimateEngineVersionForDisplay } from "@/lib/estimates/calc-engine-version";
import { resolveEstimateAmountsSource } from "@/lib/estimates/engine/amounts-source";
import { requireHistoricalEngine, usesSaleCoefficients } from "@/lib/estimates/engine/capabilities";
import { readTenantCalcPolicy } from "@/lib/estimates/calc-policy-server";
import { findV3TaxRateIssues } from "@/lib/estimates/v3-tax-policy";
import { readStoredEstimateV3DraftSummary } from "@/lib/estimates/v3-editor";
import {
  loadMarginTiersForTotals,
  resolveRenderMarginMode,
} from "@/lib/estimates/margin-tiers-loader";
import {
  APPROVAL_DECISION_JOURNAL_AUTHOR_QUERY_PARAM,
  APPROVAL_DECISION_JOURNAL_STATUS_QUERY_PARAM,
  parseApprovalDecisionJournalAuthorSearchParam,
  parseApprovalDecisionJournalStatusSearchParam,
} from "@/lib/estimates/approval-decision-journal";
import { listEstimateApprovalDecisionJournal } from "@/lib/estimates/approval-decision-journal-server";
import { readApprovalSummaryForPage } from "@/lib/estimates/approval-summary-page";
import type { getEstimateApprovalSummary } from "@/lib/estimates/approval-summary-server";
import { toSafeEstimateErrorLogDetails } from "@/lib/estimates/logging";
import { isLikelyLargeEstimate } from "@/lib/estimates/large-estimate-hint";
import { assertEstimateVersionUnchanged, readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { listEstimateProjectVersions, listEstimateVersionVariants } from "@/lib/estimates/version-list-server";
import { canAccessApprovalResource, canAccessOwnerResource } from "@/lib/estimates/server-context";
import { verifyEstimateSeal } from "@/lib/estimates/version-seal-server";
import { formatCurrency, normalizeEstimateCurrency } from "@/lib/money";
import { resolveEmbeddedOne } from "@/lib/supabase/embedded";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { readProposedRecipientEmail } from "@/lib/customers/repository";
import { describeEstimateSend, type EstimateLastSend } from "@/lib/email/describe-estimate-send";
import type { Database } from "@/types/database";
import reading from "@/components/estimates/estimate-reading.module.css";

type EstimateProject =
  Database["public"]["Tables"]["estimate_projects"]["Row"];
type EstimateVersion =
  Database["public"]["Tables"]["estimate_versions"]["Row"] & {
    estimate_projects:
      | Pick<EstimateProject, "name" | "reference" | "estimate_reference" | "site_address" | "client_name" | "user_id">
      | Pick<EstimateProject, "name" | "reference" | "estimate_reference" | "site_address" | "client_name" | "user_id">[]
      | null;
  };
type LaborRoleRate = Pick<
  Database["public"]["Tables"]["labor_roles"]["Row"],
  "id" | "hourly_rate_cents"
>;
type EstimateDetailPageSearchParams = Record<
  string,
  string | string[] | undefined
>;

const VERSION_TIMELINE_PAGE_SIZE = 20;

const STATUS_BADGES: Record<string, { variant: BadgeProps["variant"]; label: string }> = {
  draft: { variant: "neutral", label: "Brouillon" },
  sending: { variant: "warning", label: "Envoi en cours" },
  sent: { variant: "info", label: "Envoyé" },
  accepted: { variant: "success", label: "Accepté" },
  archived: { variant: "outline", label: "Archivé" },
};

function computeExpiryInfo(dateDevis: string | null, validiteJours: number | null) {
  if (!dateDevis || !validiteJours || validiteJours <= 0) return null;
  const start = new Date(`${dateDevis}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime())) return null;
  const expiryDate = new Date(start.getTime() + validiteJours * 86400000);
  const now = new Date();
  const expired = now > expiryDate;
  return {
    expiryDate: expiryDate.toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" }),
    expired,
  };
}

function parseHistoryPage(
  value: string | string[] | undefined
): number | undefined {
  if (value === undefined) return undefined;
  const candidate = Array.isArray(value) ? value[0] : value;
  if (!candidate) return undefined;
  const parsed = Number.parseInt(candidate, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return parsed;
}

type EstimateEmailDispatchProblem = { id: string; status: "unknown" | "failed"; lastErrorMessage: string | null };
type EstimateEmailDispatchState = { problem: EstimateEmailDispatchProblem | null; lastSend: EstimateLastSend | null };

/**
 * Dernier envoi initial : resté « unknown » ou « failed », l'action d'envoi le signale (toutes versions) ; accepté par le
 * fournisseur, la page dit à qui et quand, ou qu'il est parti vers la boîte de test (TI-691).
 */
async function loadEmailDispatchState(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  versionId: string,
  tenantId: string
): Promise<EstimateEmailDispatchState> {
  return Promise.resolve(
    supabase
      .from("estimate_emails")
      .select("id, status, last_error_message, recipient, sent_at, redirected")
      .eq("version_id", versionId)
      .eq("tenant_id", tenantId)
      .eq("type", "initial")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()
  )
    .then((result): EstimateEmailDispatchState => {
      const row = result.data as
        | { id: string; status: string; last_error_message: string | null; recipient: string; sent_at: string | null;
            redirected: boolean | null }
        | null;
      if (row?.status === "unknown" || row?.status === "failed") {
        return {
          problem: { id: row.id, status: row.status, lastErrorMessage: row.last_error_message },
          lastSend: null,
        };
      }
      if (row && ["sent", "delivered", "bounced"].includes(row.status)) {
        return { problem: null, lastSend: { recipient: row.recipient, sentAt: row.sent_at, redirected: row.redirected,
          bounced: row.status === "bounced" } };
      }
      return { problem: null, lastSend: null };
    })
    .catch(() => ({ problem: null, lastSend: null }));
}

/** The last send, for every reader of the page. */
function EstimateLastSendLine({ send }: { send: EstimateLastSend | null }) {
  if (!send) return null;
  return (
    <p className="mt-2 text-xs text-muted-foreground" data-testid="estimate-last-send">
      {describeEstimateSend(send)}
    </p>
  );
}

/** Resolve only the concise result for this authorized draft. A speculative page must not start this work. */
async function readInitialBlockers(versionId: string, updatedAt: string) {
  try {
    const input = await headers();
    if (input.has("next-router-prefetch") || input.get("purpose") === "prefetch" ||
      input.get("sec-purpose")?.includes("prefetch")) return null;
    const result = await getEstimateSendBlockers(versionId, { page: true });
    return result.versionId === versionId && result.versionUpdatedAt === updatedAt && result.draft
      ? { versionId, updatedAt, blockers: result.blockers } : null;
  } catch {
    // Preserve the fresh client-side check when the draft changed or the read failed.
    return null;
  }
}

function EstimateDeliveryPanel({
  approvalSummary,
  initialBlockers,
  version,
  projectName,
  canEditVersion,
  emailDispatch,
  clientEmail,
}: Readonly<{
  version: EstimateVersion;
  approvalSummary: Awaited<ReturnType<typeof getEstimateApprovalSummary>> | null;
  projectName: string | null | undefined;
  canEditVersion: boolean;
  emailDispatch: EstimateEmailDispatchState;
  initialBlockers?: ReturnType<typeof readInitialBlockers>;
  /** TI-768: the recipient the send proposes: the affaire's interlocutor for a draft, the one its issued copy froze otherwise. */
  clientEmail: string | null;
}>) {
  // A rule violation alone can also be a margin or discount block. Only use confirmed workflow reasons.
  const approvalReason = approvalSummary?.reasons.find((reason) =>
    reason.approvalStatus === "missing" || reason.approvalStatus === "rejected" || reason.approvalStatus === "pending"
  );
  const hasActions = canEditVersion && (version.status !== "archived" || Boolean(emailDispatch.problem));
  if (!hasActions && !emailDispatch.lastSend) return null;

  return (
    <Card className={reading.panelHeading}>
      <h2 className={reading.panelTitle}>Envoi du devis</h2>
      {hasActions ? (
        <EstimateStatusActions
          approvalReason={approvalReason?.message}
          preliminary={preliminaryOffer(version.exclusions).preliminary}
          initialBlockers={initialBlockers}
          versionId={version.id}
          currentStatus={version.status}
          updatedAt={version.updated_at}
          projectName={projectName ?? undefined}
          projectId={version.project_id}
          emailDispatchProblem={emailDispatch.problem}
          clientEmail={clientEmail ?? undefined}
        />
      ) : null}
      <EstimateLastSendLine send={emailDispatch.lastSend} />
    </Card>
  );
}

/** Sceau d'une version émise, vérifié (toutes versions) ; un brouillon n'est pas scellé. */
async function resolveSealIntegrity(
  version: Pick<EstimateVersion, "status" | "seal_hash">,
  versionId: string
): Promise<{ state: SealIntegrityState; hashPrefix: string | null }> {
  let state: SealIntegrityState = "unsealed";
  let hashPrefix = version.seal_hash?.slice(0, 8) ?? null;

  if (version.status !== "draft" && version.seal_hash) {
    try {
      const verification = await verifyEstimateSeal(versionId);
      state = verification.valid ? "valid" : "invalid";
      if (verification.stored_hash) {
        hashPrefix = verification.stored_hash.slice(0, 8);
      }
    } catch (error) {
      console.error("Failed to verify estimate seal", {
        versionId,
        ...toSafeEstimateErrorLogDetails(error),
      });
      state = "error";
    }
  }
  return { state, hashPrefix };
}

/**
 * Lot 2 : fiche d'une v3 en lecture (2.6), brouillon ou émise depuis 2.7. Totaux stockés (vérifiés à
 * chaque sauvegarde, D12, figés à l'émission), TVA par taux, lignes. Comme une v1 : sceau vérifié,
 * actions de statut et d'envoi, PDF et impression du document client (contrat client 2), et depuis le
 * lot 3.2 l'enregistrement comme modèle (copie v3 de M6).
 */
async function renderEstimateV3Detail(input: {
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  version: EstimateVersion;
  versionId: string;
  items: Awaited<ReturnType<typeof readAllEstimateItems>>;
  timelinePage: number | undefined;
  approvalSummary: Awaited<ReturnType<typeof getEstimateApprovalSummary>> | null;
  approvalJournal: Awaited<ReturnType<typeof listEstimateApprovalDecisionJournal>> | null;
  canEditVersion: boolean;
  canCompareVersions: boolean;
  canPrepareClientMail: boolean;
  initialBlockers?: ReturnType<typeof readInitialBlockers>;
}) {
  const { version, versionId, items } = input;
  const project = resolveEmbeddedOne(version.estimate_projects);
  const [versionTimeline, plansSummary, registerSummary, emailDispatch, clientEmail, policy] = await Promise.all([
    listEstimateProjectVersions({
      projectId: version.project_id,
      page: input.timelinePage,
      pageSize: VERSION_TIMELINE_PAGE_SIZE,
      anchorVersionId: versionId,
    }),
    fetchAffaireHubPlansSummary(version.project_id).catch(() => null),
    fetchAffaireRegisterSummary({ projectId: version.project_id, versionId }).catch(() => null),
    loadEmailDispatchState(input.supabase, versionId, version.tenant_id),
    readProposedRecipientEmail({ supabase: input.supabase, tenantId: version.tenant_id },
      { projectId: version.project_id, version: { id: versionId, status: version.status } }),
    version.status === "draft" && input.canEditVersion && input.approvalSummary?.permissions.canPrepareRequest
      ? readTenantCalcPolicy(input.supabase, version.tenant_id).catch(() => null) : null,
  ]);
  const seal = await resolveSealIntegrity(version, versionId);
  await assertEstimateVersionUnchanged({ supabase: input.supabase, version });
  const summary = readStoredEstimateV3DraftSummary(version, items);
  const currency = normalizeEstimateCurrency(version.currency) ?? "EUR";
  const expiry = preliminaryOffer(version.exclusions).preliminary ? null : computeExpiryInfo(version.date_devis, version.validite_jours);
  const statusBadge = STATUS_BADGES[version.status] ?? STATUS_BADGES.draft;
  return (
    <div className={reading.page}>
      <PageHeader
        className={reading.header}
        breadcrumbs={[
          { label: "Affaires", href: "/dashboard/affaires" },
          ...(version.project_id && project?.name
            ? [{ label: project.name, href: `/dashboard/affaires/${version.project_id}` }]
            : []),
          { label: `Chiffrage V${version.version_number}` },
        ]}
        title={`Chiffrage V${version.version_number}`}
        description={version.title?.trim() !== project?.name?.trim() ? version.title?.trim() : undefined}
        meta={<SealIntegrityBadge state={seal.state} hashPrefix={seal.hashPrefix} />}
        actions={
          <>
            {input.canCompareVersions && versionTimeline.pagination.total_count > 1 ? (
              <Link
                className={buttonVariants({ variant: "outline", size: "md" })}
                href={`/dashboard/estimates/${versionId}/diff`}
              >
                <GitCompareArrowsIcon aria-hidden="true" />
                Comparer
              </Link>
            ) : null}
            <NativePdfActions versionId={versionId} revision={version.content_revision} />
            {input.canPrepareClientMail ? <PrepareClientMailButton versionId={versionId} /> : null}
            <EstimateDetailActionsMenu versionId={versionId} versionStatus={version.status} canEditVersion={input.canEditVersion} />
            {input.canEditVersion ? (
              <NavigationLink className={buttonVariants({ variant: "primary", size: "md" })} href={`/dashboard/estimates/${versionId}/edit`}>
                <PencilIcon aria-hidden="true" />
                Éditer
              </NavigationLink>
            ) : null}
          </>
        }
      />
      <Card>
        <dl className={reading.metrics}>
          <div className="min-w-0">
            <dt className={reading.caption}>Projet</dt>
            <dd className="mt-1 break-words text-sm font-semibold text-foreground">{project?.name ?? "—"}</dd>
            {project?.client_name ? (
              <dd className={reading.caption}>{project.client_name}</dd>
            ) : null}
          </div>
          <div className="min-w-0">
            <dt className={reading.caption}>Statut</dt>
            <dd className="mt-1">
              <Badge variant={statusBadge.variant} dot>{statusBadge.label}</Badge>
            </dd>
          </div>
          <div className="min-w-0">
            <dt className={reading.caption}>Total HT</dt>
            <dd className={reading.amount}>{formatCurrency(summary.totalHtCents, currency)}</dd>
          </div>
          <div className="min-w-0">
            <dt className={reading.caption}>Total TTC</dt>
            <dd className={reading.amount}>{formatCurrency(summary.payableTtcCents, currency)}</dd>
            {expiry ? (
              <dd className={`mt-1 text-xs ${expiry.expired ? "text-danger" : "text-muted-foreground"}`}>
                {expiry.expired ? "Expiré le" : "Valide jusqu’au"} {expiry.expiryDate}
              </dd>
            ) : null}
          </div>
        </dl>
      </Card>
      {preliminaryOffer(version.exclusions).preliminary && <PreliminaryNotice />}
      <div className={reading.detailColumns}>
        <EstimateV3DraftSummary summary={summary} items={items} currency={currency} issued={version.status !== "draft"} />
        <div className={reading.sidebar}>
          <EstimateDeliveryPanel version={version} approvalSummary={input.approvalSummary} initialBlockers={input.initialBlockers} projectName={project?.name} canEditVersion={input.canEditVersion} emailDispatch={emailDispatch} clientEmail={clientEmail} />
          {/* Chaque version dans sa devise, comme l'en-tête et le résumé (revue Codex de la PR #44, F2). */}
          <EstimateTimeline currentVersionId={versionId} versions={versionTimeline.items} pagination={versionTimeline.pagination} inVersionCurrency />
          <EstimateApprovalSection>
            {input.approvalSummary ? (
              <EstimateApprovalSummaryCard summary={input.approvalSummary}>
                <EstimateApprovalActions
                  versionId={versionId}
                  projectId={version.project_id}
                  summary={input.approvalSummary}
                  taxIssues={policy ? findV3TaxRateIssues(version, items, policy.allowedTaxRatesBp) : []}
                  isEmpty={!items.some((item) => item.item_type === "line")}
                  submissionOverview={{
                    coveragePercent: plansSummary?.coveragePercent ?? null,
                    exceptionCount: plansSummary?.exceptionCount ?? null,
                    openQuestionsCount: plansSummary?.openQuestionsCount ?? null,
                    openAssumptionCount: registerSummary?.openAssumptionCount ?? null,
                    openMissingPieceCount: registerSummary?.openMissingPieceCount ?? null,
                    clarifyWithClientCount: registerSummary?.clarifyWithClientCount ?? null,
                    // Marque v3 : calculée et figée côté serveur (D5), jamais un multiplicateur de marge historique.
                    marginPercent: null,
                  }}
                />
              </EstimateApprovalSummaryCard>
            ) : null}
          </EstimateApprovalSection>
          {input.approvalJournal ? (
            <EstimateApprovalDecisionJournalCard versionId={versionId} initialJournal={input.approvalJournal} />
          ) : null}
        </div>
      </div>
    </div>
  );
}

type DetailParams = Readonly<{
  params: Promise<{ versionId: string }>;
  searchParams?: Promise<EstimateDetailPageSearchParams>;
}>;

export default async function EstimateDetailPage({ params, searchParams }: DetailParams) {
  const { versionId } = await params;
  // Both readers below share this request-scoped access check. The revision
  // is a hint for choosing the placeholder, never a source of displayed data.
  const access = readApprovalVersionAccess(versionId);
  const detail = renderDetail(versionId, searchParams);
  return renderInitialEstimate(detail, access.then(({ version }) => isLikelyLargeEstimate(version)));
}

async function renderDetail(versionId: string, searchParams: DetailParams["searchParams"]) {
  const resolvedSearchParams = searchParams
    ? await searchParams
    : ({} as EstimateDetailPageSearchParams);
  const timelinePage = parseHistoryPage(resolvedSearchParams.historyPage);
  const approvalJournalAuthor = parseApprovalDecisionJournalAuthorSearchParam(
    resolvedSearchParams[APPROVAL_DECISION_JOURNAL_AUTHOR_QUERY_PARAM]
  );
  const approvalJournalDecision = parseApprovalDecisionJournalStatusSearchParam(
    resolvedSearchParams[APPROVAL_DECISION_JOURNAL_STATUS_QUERY_PARAM]
  );
  const supabase = await createSupabaseServerClient();
  const userContextPromise = getUserContext();
  const approvalSummaryPromise = readApprovalSummaryForPage(versionId);
  const approvalJournalPromise = listEstimateApprovalDecisionJournal({
    versionId,
    actorUserId: approvalJournalAuthor,
    decision: approvalJournalDecision,
  }).catch(() => null);

  // The approval projection may persist metadata and advance updated_at.
  // Read the displayed version afterwards so its actions share that exact token.
  const versionPromise = approvalSummaryPromise.then(() => supabase
    .from("estimate_versions")
    .select(
      "id, project_id, tenant_id, version_number, status, updated_at, seal_hash, seal_payload_version, title, exclusions, date_devis, validite_jours, margin_multiplier, margin_mode, discount_bp, discount_amount_cents, discount_mode, discount_steps, global_coefficient, tax_rate_bp, rounding_mode, rounding_step_cents, calc_engine_version, sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents, commercial_rounding_cents, content_revision, calc_snapshot_content_revision, calc_snapshot_context, contractor_role, currency, total_ht_cents, total_tax_cents, total_ttc_cents, rounding_adjustment_cents, estimate_projects ( name, reference, estimate_reference, site_address, client_name, user_id )"
    )
    .eq("id", versionId)
    .single());

  const [versionResult, userContext, approvalSummary, approvalJournal] = await Promise.all([
    versionPromise,
    userContextPromise,
    approvalSummaryPromise,
    approvalJournalPromise,
  ]);

  if (versionResult.error || !versionResult.data) {
    notFound();
  }

  const version = versionResult.data as EstimateVersion;
  if (!userContext.tenantId || userContext.tenantId !== version.tenant_id) {
    notFound();
  }
  // Lot 2, sous-lots 2.1, 2.6 puis 2.7 : une v3 n'est jamais relue en moteur 1. Une v3 se lit sur ses
  // montants stockés (TVA par taux), sans calcul, et s'émet comme une v1 (renderEstimateV3Detail) ;
  // seul un moteur inconnu garde le bandeau du moteur.
  const estimateEngine = resolveEstimateEngineVersionForDisplay(version);
  if (estimateEngine === null) {
    return (
      <EstimateEngineUnavailableNotice
        versionNumber={version.version_number}
        projectId={version.project_id}
        projectName={resolveEmbeddedOne(version.estimate_projects)?.name}
      />
    );
  }
  const project = resolveEmbeddedOne(version.estimate_projects);
  const profile = userContext.profile;
  const tenantRole = profile?.tenant_role ?? null;
  const canEditVersion = tenantRole === "admin" || tenantRole === "engineer";
  const canCompareVersions = Boolean(profile && tenantRole && project && canAccessOwnerResource({
    context: { userId: profile.id, tenantRole },
    resourceUserId: project.user_id,
  }));
  // TI-859: whoever reaches the PDF of this version may prepare the mail that goes with it.
  const canPrepareClientMail = Boolean(profile && tenantRole && project && canAccessApprovalResource({
    context: { userId: profile.id, tenantRole },
    resourceUserId: project.user_id,
  }));
  const items = await readAllEstimateItems({
    supabase,
    tenantId: version.tenant_id,
    versionId,
    revision: version,
  });
  // Start the non-blocking send check once this draft and its lines have
  // been authorized. It shares the completed read and checks its own revision.
  const initialBlockers = canEditVersion && version.status === "draft"
    ? readInitialBlockers(version.id, version.updated_at) : undefined;
  if (usesSaleCoefficients(estimateEngine)) {
    return renderEstimateV3Detail({
      supabase, version, versionId, items, timelinePage, approvalSummary, approvalJournal,
      canEditVersion, canCompareVersions, canPrepareClientMail, initialBlockers,
    });
  }
  const calcEngineVersion = requireHistoricalEngine(estimateEngine);
  const preserveStoredSnapshot = resolveEstimateAmountsSource(calcEngineVersion, version) === "frozen";
  const currency = normalizeEstimateCurrency(version.currency) ?? "EUR";
  const lines = items.filter((item) => item.item_type === "line");
  const [versionTimeline, variantComparison, isLaborSplitEnabled, plansSummary, registerSummary, emailDispatch, clientEmail] = await Promise.all([
    listEstimateProjectVersions({
      projectId: version.project_id,
      page: timelinePage,
      pageSize: VERSION_TIMELINE_PAGE_SIZE,
      anchorVersionId: versionId,
    }),
    listEstimateVersionVariants(versionId, { version, lineCount: lines.length }),
    preserveStoredSnapshot
      ? Promise.resolve(true)
      : isFeatureEnabled(version.tenant_id, LABOR_SPLIT_FEATURE_FLAG_KEY, {
          supabase,
        }),
    fetchAffaireHubPlansSummary(version.project_id).catch(() => null),
    fetchAffaireRegisterSummary({
      projectId: version.project_id,
      versionId,
    }).catch(() => null),
    loadEmailDispatchState(supabase, versionId, version.tenant_id),
    readProposedRecipientEmail({ supabase, tenantId: version.tenant_id },
      { projectId: version.project_id, version: { id: versionId, status: version.status } }),
  ]);
  const laborRoleIds = preserveStoredSnapshot ? [] : Array.from(
    new Set(
      items
        .flatMap((item) => [
          item.labor_role_id,
          item.labor_role_atelier_id,
          item.labor_role_chantier_id,
        ])
        .filter((value): value is string => Boolean(value))
    )
  );
  const laborRateById: Record<string, number> = {};

  if (laborRoleIds.length > 0) {
    const laborRolesResult = await supabase
      .from("labor_roles")
      .select("id, hourly_rate_cents")
      .in("id", laborRoleIds);

    if (laborRolesResult.error) {
      notFound();
    }

    ((laborRolesResult.data ?? []) as LaborRoleRate[]).forEach((role) => {
      laborRateById[role.id] = role.hourly_rate_cents ?? 0;
    });
  }

  const lineItemsForTotals = lines.map((item) => ({
    ...item,
    labor_role_hourly_rate_cents: item.labor_role_id
      ? (laborRateById[item.labor_role_id] ?? 0)
      : 0,
    labor_role_atelier_hourly_rate_cents: item.labor_role_atelier_id
      ? (laborRateById[item.labor_role_atelier_id] ?? 0)
      : 0,
    labor_role_chantier_hourly_rate_cents: item.labor_role_chantier_id
      ? (laborRateById[item.labor_role_chantier_id] ?? 0)
      : 0,
  }));
  // EST-E26 (T6, étape 6) : injecter le barème du tenant (marginTiers requis).
  // Hors brouillon, le mode est figé sur "fixed" : un devis transmis affiche
  // la marge qu'il a persistée, pas le barème du jour (cf. resolveRenderMarginMode).
  const renderMarginMode = resolveRenderMarginMode(
    version.status,
    version.margin_mode
  );
  const marginTiers =
    !preserveStoredSnapshot && renderMarginMode === "tiered"
      ? await loadMarginTiersForTotals({ supabase, tenantId: version.tenant_id })
      : [];
  const computedTotals = preserveStoredSnapshot
    ? computeReadOnlyTotals({
          items,
          version,
          discountCents: computeStoredDiscountCents(version, items),
          laborRateById: new Map(),
          isLaborSplitEnabled: false,
          marginTiers: [],
          roundingMode: version.rounding_mode,
          roundingStepCents: version.rounding_step_cents,
          calcEngineVersion,
        })
    : (() => {
        const baseTotals = computeEstimateTotals({
          lineItems: lineItemsForTotals,
          marginMultiplier: version.margin_multiplier,
          marginMode: renderMarginMode,
          marginTiers,
          isLaborSplitEnabled,
          discountCents: 0,
          discountMode: version.discount_mode,
          discountStepsBp: version.discount_steps,
          globalCoefficient: version.global_coefficient,
          taxRateBp: version.tax_rate_bp,
          roundingMode: version.rounding_mode,
          roundingStepCents: version.rounding_step_cents,
        });
        const fallbackDiscountCents =
          version.discount_amount_cents ??
          (baseTotals.saleSubtotalCents > 0
            ? Math.round(
                (baseTotals.saleSubtotalCents * version.discount_bp) / 10000
              )
            : 0);
        return computeEstimateTotals({
          lineItems: lineItemsForTotals,
          marginMultiplier: version.margin_multiplier,
          marginMode: renderMarginMode,
          marginTiers,
          isLaborSplitEnabled,
          discountCents: fallbackDiscountCents,
          discountMode: version.discount_mode,
          discountStepsBp: version.discount_steps,
          globalCoefficient: version.global_coefficient,
          taxRateBp: version.tax_rate_bp,
          roundingMode: version.rounding_mode,
          roundingStepCents: version.rounding_step_cents,
        });
      })();
  const discountCents = computedTotals.discountCents;
  const appliedMarginMultiplier = computedTotals.appliedMarginMultiplier;
  const totalHtCents = computedTotals.saleTotalCents;
  const totalTaxCents = computedTotals.taxCents;
  const totalTtcCents = computedTotals.roundedTtcCents;
  const roundingAdjustmentCents = computedTotals.roundingAdjustmentCents;

  const seal = await resolveSealIntegrity(version, versionId);

  await assertEstimateVersionUnchanged({ supabase, version });

  const expiry = preliminaryOffer(version.exclusions).preliminary ? null : computeExpiryInfo(version.date_devis, version.validite_jours);
  const statusBadge = STATUS_BADGES[version.status] ?? STATUS_BADGES.draft;
  const breadcrumbs = [
    { label: "Affaires", href: "/dashboard/affaires" },
    ...(version.project_id && project?.name
      ? [{ label: project.name, href: `/dashboard/affaires/${version.project_id}` }]
      : []),
    { label: `Chiffrage V${version.version_number}` },
  ];

  return (
    <div className={reading.page}>
      <PageHeader
        className={reading.header}
        breadcrumbs={breadcrumbs}
        title={`Chiffrage V${version.version_number}`}
        meta={<SealIntegrityBadge state={seal.state} hashPrefix={seal.hashPrefix} />}
        actions={
          <>
            <Link
              className={buttonVariants({ variant: "outline", size: "md" })}
              href={`/dashboard/estimates/${versionId}/source-review`}
              prefetch={false}
            >
              Référence CCTP
            </Link>
            {canCompareVersions && versionTimeline.pagination.total_count > 1 ? (
              <Link
                className={buttonVariants({ variant: "outline", size: "md" })}
                href={`/dashboard/estimates/${versionId}/diff`}
              >
                <GitCompareArrowsIcon aria-hidden="true" />
                Comparer
              </Link>
            ) : null}
            <NativePdfActions versionId={versionId} revision={version.content_revision} />
            {canPrepareClientMail ? <PrepareClientMailButton versionId={versionId} /> : null}
            <EstimateDetailActionsMenu versionId={versionId} versionStatus={version.status} canEditVersion={canEditVersion} />
            {canEditVersion ? (
              <NavigationLink
                className={buttonVariants({ variant: "primary", size: "md" })}
                href={`/dashboard/estimates/${versionId}/edit`}
              >
                <PencilIcon aria-hidden="true" />
                Éditer
              </NavigationLink>
            ) : null}
          </>
        }
      />

      <Card>
        <dl className={reading.metrics}>
          <div className="min-w-0">
            <dt className={reading.caption}>Projet</dt>
            <dd className="mt-1 break-words text-sm font-semibold text-foreground">{project?.name ?? "—"}</dd>
            {project?.client_name ? (
              <dd className="text-xs text-muted-foreground">{project.client_name}</dd>
            ) : null}
          </div>
          <div className="min-w-0">
            <dt className={reading.caption}>Statut</dt>
            <dd className="mt-1">
              <Badge variant={statusBadge.variant} dot>
                {statusBadge.label}
              </Badge>
            </dd>
          </div>
          <div className="min-w-0">
            <dt className={reading.caption}>Total HT</dt>
            <dd className={reading.amount}>{formatCurrency(totalHtCents ?? 0, currency)}</dd>
          </div>
          <div className="min-w-0">
            <dt className={reading.caption}>Total TTC</dt>
            <dd className={reading.amount}>{formatCurrency(totalTtcCents ?? 0, currency)}</dd>
            {expiry ? (
              <dd className={`mt-1 text-xs ${expiry.expired ? "text-danger" : "text-muted-foreground"}`}>
                {expiry.expired ? "Expiré le" : "Valide jusqu’au"} {expiry.expiryDate}
              </dd>
            ) : null}
          </div>
        </dl>
      </Card>

      <div className={reading.detailColumns}>
        <div className="min-w-0">
          <EstimateDocument
            company={await estimatePreviewCompany({ supabase, tenantId: version.tenant_id, versionId, status: version.status, seal_hash: version.seal_hash })}
            deferOffscreenRows
            calculationVersion={version}
            calcEngineVersion={calcEngineVersion}
            preserveStoredSnapshot={preserveStoredSnapshot}
            vatReverseCharge={version.contractor_role === "subcontractor"}
            projectName={project?.name ?? "Projet"}
            projectSiteAddress={project?.site_address}
            currency={currency}
            projectClient={project?.client_name}
            exclusions={version.exclusions}
            projectReference={project?.reference}
            estimateReference={project?.estimate_reference}
            versionNumber={version.version_number}
            dateDevis={version.date_devis}
            validiteJours={version.validite_jours}
            marginMultiplier={appliedMarginMultiplier}
            globalCoefficient={version.global_coefficient}
            discountCents={discountCents}
            taxRateBp={version.tax_rate_bp}
            isLaborSplitEnabled={isLaborSplitEnabled}
            laborRateById={laborRateById}
            totalHtCents={totalHtCents}
            totalTaxCents={totalTaxCents}
            totalTtcCents={totalTtcCents}
            roundingAdjustmentCents={roundingAdjustmentCents}
            items={items}
          />
        </div>
        <div className={reading.sidebar}>
          <EstimateDeliveryPanel version={version} approvalSummary={approvalSummary} initialBlockers={initialBlockers} projectName={project?.name} canEditVersion={canEditVersion} emailDispatch={emailDispatch} clientEmail={clientEmail} />
          <EstimateApprovalSection>
            {approvalSummary ? (
              <EstimateApprovalSummaryCard summary={approvalSummary}>
                <EstimateApprovalActions
                  versionId={versionId}
                  projectId={version.project_id}
                  summary={approvalSummary}
                  isEmpty={lines.length === 0}
                  submissionOverview={{
                    coveragePercent: plansSummary?.coveragePercent ?? null,
                    exceptionCount: plansSummary?.exceptionCount ?? null,
                    openQuestionsCount: plansSummary?.openQuestionsCount ?? null,
                    openAssumptionCount: registerSummary?.openAssumptionCount ?? null,
                    openMissingPieceCount: registerSummary?.openMissingPieceCount ?? null,
                    clarifyWithClientCount: registerSummary?.clarifyWithClientCount ?? null,
                    marginPercent:
                      Number.isFinite(appliedMarginMultiplier) && appliedMarginMultiplier > 0
                        ? (appliedMarginMultiplier - 1) * 100
                        : 0,
                  }}
                />
              </EstimateApprovalSummaryCard>
            ) : null}
          </EstimateApprovalSection>
          {approvalJournal ? (
            <EstimateApprovalDecisionJournalCard
              versionId={versionId}
              initialJournal={approvalJournal}
            />
          ) : null}
          <EstimateTimeline
            currentVersionId={versionId}
            versions={versionTimeline.items}
            pagination={versionTimeline.pagination}
            inVersionCurrency
          />
        </div>
      </div>
      <div>
        <VariantComparisonTable
          currentVersionId={versionId}
          baseVersionId={variantComparison.base_version_id}
          items={variantComparison.items}
        />
      </div>
    </div>
  );
}
