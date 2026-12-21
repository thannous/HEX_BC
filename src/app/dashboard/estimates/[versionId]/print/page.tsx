import { preliminaryOffer } from "@/lib/estimates/preliminary";
import { estimatePreviewCompany } from "@/lib/estimates/offer-company-server";
import { notFound } from "next/navigation";

import { EstimateDocument } from "@/components/EstimateDocument";
import { PageHeader } from "@/components/layout/page-header";
import { PrintTitle } from "@/components/PrintTitle";
import {
  SealIntegrityBadge,
  type SealIntegrityState,
} from "@/components/estimates/SealIntegrityBadge";
import { LABOR_SPLIT_FEATURE_FLAG_KEY } from "@/lib/feature-flag-keys";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { getUserContext } from "@/lib/auth/server";
import {
  computeEstimateTotals,
  computeReadOnlyTotals,
  computeStoredDiscountCents,
} from "@/lib/estimate-calculations";
import { EstimateEngineUnavailableNotice } from "@/components/estimates/EstimateEngineUnavailableNotice";
import { resolveEstimateEngineVersionForDisplay } from "@/lib/estimates/calc-engine-version";
import { resolveEstimateAmountsSource } from "@/lib/estimates/engine/amounts-source";
import { requireHistoricalEngine, usesSaleCoefficients } from "@/lib/estimates/engine/capabilities";
import {
  loadMarginTiersForTotals,
  resolveRenderMarginMode,
} from "@/lib/estimates/margin-tiers-loader";
import { toSafeEstimateErrorLogDetails } from "@/lib/estimates/logging";
import { assertEstimateVersionUnchanged, readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { OFFER_CLIENT_CONTACT_EMBED, type OfferClientContactRow } from "@/lib/estimates/offer-client-contact";
import { resolveEstimatePdfPreviewLayout } from "@/lib/estimates/pdf-generator";
import { formatEstimateReference } from "@/lib/estimates/reference";
import {
  describeEstimatePdfLayout,
  requestedEstimatePdfLayout,
} from "@/lib/estimates/pdf-layout";
import { verifyEstimateSeal } from "@/lib/estimates/version-seal-server";
import { normalizeEstimateCurrency } from "@/lib/money";
import { resolveEmbeddedOne } from "@/lib/supabase/embedded";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Database } from "@/types/database";
import { NativePdfPreview, OfferReferencesLink } from "./NativePdfActions";
import { EstimatePrintLayoutButton } from "./EstimatePrintLayoutButton";
import { EstimateV3PrintPage } from "./EstimateV3PrintPage";
import { formatFilenameDate, sanitizeDownloadFilename } from "@/lib/download-filename";

type EstimateProject =
  Database["public"]["Tables"]["estimate_projects"]["Row"];
type PrintProject = Pick<EstimateProject, "name" | "reference" | "estimate_reference" | "site_address" | "client_name"> & {
  customer_contact?: OfferClientContactRow | OfferClientContactRow[] | null;
};
type EstimateVersion =
  Database["public"]["Tables"]["estimate_versions"]["Row"] & {
    estimate_projects: PrintProject | PrintProject[] | null;
  };
type LaborRoleRate = Pick<
  Database["public"]["Tables"]["labor_roles"]["Row"],
  "id" | "hourly_rate_cents"
>;
type PrintPageProps = {
  params?: Promise<{ versionId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

// TI-768 : l'aperçu d'un brouillon v3 imprime l'interlocuteur de l'affaire, lu avec elle ; les moteurs historiques l'ignorent.
const PRINT_VERSION_SELECT =
  `id, updated_at, project_id, tenant_id, version_number, status, seal_hash, date_devis, validite_jours, exclusions, margin_multiplier, margin_mode, discount_bp, discount_amount_cents, discount_mode, discount_steps, global_coefficient, tax_rate_bp, rounding_mode, rounding_step_cents, calc_engine_version, content_revision, calc_snapshot_content_revision, calc_snapshot_context, contractor_role, total_ht_cents, total_tax_cents, total_ttc_cents, rounding_adjustment_cents, currency, estimate_projects ( name, reference, estimate_reference, site_address, client_name, ${OFFER_CLIENT_CONTACT_EMBED} )`;

function resolveEstimatePortalUrl(versionId: string) {
  const portalBaseUrl = process.env.NEXT_PUBLIC_ESTIMATE_PORTAL_BASE_URL?.trim();
  if (!portalBaseUrl) return null;

  try {
    const normalized = portalBaseUrl.endsWith("/")
      ? portalBaseUrl
      : `${portalBaseUrl}/`;
    return new URL(`estimates/${versionId}`, normalized).toString();
  } catch {
    return null;
  }
}

export default async function PrintEstimatePage({
  params,
  searchParams,
}: PrintPageProps) {
  if (!params) {
    notFound();
  }
  const { versionId } = await params;
  const resolvedSearchParams = (await searchParams) ?? {};
  const requestedLayout = requestedEstimatePdfLayout(
    resolvedSearchParams
  );
  const supabase = await createSupabaseServerClient();
  const userContextPromise = getUserContext();
  const previewLayoutPromise = resolveEstimatePdfPreviewLayout(
    versionId,
    requestedLayout
  );

  const versionPromise = supabase
    .from("estimate_versions")
    .select(PRINT_VERSION_SELECT)
    .eq("id", versionId)
    .single();

  const [versionResult, userContext, previewLayout] = await Promise.all([
    versionPromise,
    userContextPromise,
    previewLayoutPromise,
  ]);

  if (
    versionResult.error ||
    !versionResult.data
  ) {
    notFound();
  }

  const version = versionResult.data as unknown as EstimateVersion;
  if (!userContext.tenantId || userContext.tenantId !== version.tenant_id) {
    notFound();
  }
  // Lot 2 : un moteur inconnu garde le bandeau (2.1). Une v3, brouillon (2.6) ou émise, s'imprime
  // depuis 2.7 en document client : gel stocké (contrat client 2) ou aperçu du moteur pur, sans le
  // moteur historique, dans une vue séparée (EstimateV3PrintPage) qui dit par son nom un aperçu
  // impossible. Le résumé de lecture du brouillon (EstimateV3DraftSummary) reste celui de la fiche.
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
  if (previewLayout.originalOnly) {
    const preliminary = preliminaryOffer(version.exclusions).preliminary;
    const verified = await verifyEstimateSeal(versionId).catch(() => null);
    return <section className="mx-auto my-8 max-w-3xl space-y-4">
      <h1 className="text-xl font-bold">{preliminary ? "Préchiffrage" : "Devis"} V{version.version_number}</h1>
      {verified?.valid ? <>
        <p>Ce document a été émis avec une annexe. Pour retrouver toutes les pages, imprimez le PDF original.</p>
        <EstimatePrintLayoutButton versionId={versionId} revision={version.content_revision} initialLayout={previewLayout.layout} locked />
      </> : <p>La copie émise ne peut pas être vérifiée. L’impression est indisponible.</p>}
    </section>;
  }
  if (usesSaleCoefficients(estimateEngine)) {
    return (
      <EstimateV3PrintPage
        supabase={supabase}
        tenantId={version.tenant_id}
        versionId={version.id}
        project={resolveEmbeddedOne(version.estimate_projects)}
        issuer={{ name: userContext.profile?.full_name, role: userContext.profile?.job_title,
          phone: userContext.profile?.phone, email: userContext.profile?.work_email ?? userContext.userEmail }}
        previewLayout={previewLayout}
        portalUrl={resolveEstimatePortalUrl(versionId)}
      />
    );
  }
  const calcEngineVersion = requireHistoricalEngine(estimateEngine);
  const items = await readAllEstimateItems({
    supabase,
    tenantId: version.tenant_id,
    versionId: version.id,
    sizeHint: version,
  });
  const preserveStoredSnapshot = resolveEstimateAmountsSource(calcEngineVersion, version) === "frozen";
  const selectedCurrency = normalizeEstimateCurrency(version.currency) ?? "EUR";
  const layoutDescription = describeEstimatePdfLayout(previewLayout.layout);
  const project = resolveEmbeddedOne(version.estimate_projects);
  const isLaborSplitEnabled = preserveStoredSnapshot
    ? true
    : await isFeatureEnabled(version.tenant_id, LABOR_SPLIT_FEATURE_FLAG_KEY, {
        supabase,
      });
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

  const lineItemsForTotals = items
    .filter((item) => item.item_type === "line")
    .map((item) => ({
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

  let sealState: SealIntegrityState = "unsealed";
  let sealHashPrefix = version.seal_hash?.slice(0, 8) ?? null;

  if (version.status !== "draft" && version.seal_hash) {
    try {
      const verification = await verifyEstimateSeal(versionId);
      sealState = verification.valid ? "valid" : "invalid";
      if (verification.stored_hash) {
        sealHashPrefix = verification.stored_hash.slice(0, 8);
      }
    } catch (error) {
      console.error("Failed to verify estimate seal for print", {
        versionId,
        ...toSafeEstimateErrorLogDetails(error),
      });
      sealState = "error";
    }
  }

  await assertEstimateVersionUnchanged({ supabase, version });

  const officialReference = formatEstimateReference(
    project?.estimate_reference,
    version.version_number
  );
  const rawTitle =
    officialReference ??
    [
      project?.name ?? "devis",
      `V${version.version_number}`,
      formatFilenameDate(version.date_devis),
    ]
      .filter(Boolean)
      .join("_");
  const printTitle = sanitizeDownloadFilename(rawTitle);
  const estimatePortalUrl = resolveEstimatePortalUrl(versionId);

  return (
    <div className="min-h-screen print:bg-surface">
      <PrintTitle title={printTitle} />
      <div className="no-print z-10 -mx-4 md:sticky md:top-(--shell-top-offset) border-b border-border bg-surface/90 px-4 py-4 backdrop-blur-md sm:-mx-6 sm:px-6">
        <PageHeader
          className="mx-auto mb-0 max-w-5xl sm:mb-0"
          breadcrumbs={[
            { label: "Affaires", href: "/dashboard/affaires" },
            ...(version.project_id && project?.name
              ? [{ label: project.name, href: `/dashboard/affaires/${version.project_id}` }]
              : []),
            { label: `V${version.version_number}`, href: `/dashboard/estimates/${versionId}` },
            { label: "Impression" },
          ]}
          title="Aperçu du document"
          meta={
            <>
              <span className="font-medium text-foreground-secondary">
                {previewLayout.templateA && preliminaryOffer(version.exclusions).preliminary ? "Préchiffrage" : "Devis"} V{version.version_number}
              </span>
              {version.status === "draft" && version.project_id && <OfferReferencesLink projectId={version.project_id}
                versionId={versionId} number={version.version_number} />}
              <SealIntegrityBadge state={sealState} hashPrefix={sealHashPrefix} />
              <span className="text-muted-foreground">
                Configuration : {layoutDescription}
              </span>
            </>
          }
          actions={
            <EstimatePrintLayoutButton
              versionId={versionId}
              locked={version.status !== "draft"}
              initialLayout={previewLayout.layout}
              revision={version.content_revision}
            />
          }
        />
      </div>

      {previewLayout.templateA ? (
        <NativePdfPreview versionId={versionId} revision={version.content_revision} layout={previewLayout.layout} />
      ) : <div className="py-8 print:py-0">
        <EstimateDocument
            company={await estimatePreviewCompany({ supabase, tenantId: version.tenant_id, versionId, status: version.status, seal_hash: version.seal_hash })}
          calculationVersion={version}
          calcEngineVersion={calcEngineVersion}
          preserveStoredSnapshot={preserveStoredSnapshot}
          vatReverseCharge={version.contractor_role === "subcontractor"}
          projectName={project?.name ?? "Projet"}
          projectSiteAddress={project?.site_address}
          projectClient={project?.client_name}
          projectReference={project?.reference}
          estimateReference={project?.estimate_reference}
          portalUrl={estimatePortalUrl}
          versionNumber={version.version_number}
          dateDevis={version.date_devis}
          validiteJours={version.validite_jours}
          marginMultiplier={appliedMarginMultiplier}
          globalCoefficient={version.global_coefficient}
          discountCents={discountCents}
          taxRateBp={version.tax_rate_bp}
          currency={selectedCurrency}
          isLaborSplitEnabled={isLaborSplitEnabled}
          laborRateById={laborRateById}
          totalHtCents={totalHtCents}
          totalTaxCents={totalTaxCents}
          totalTtcCents={totalTtcCents}
          roundingAdjustmentCents={roundingAdjustmentCents}
          items={items}
          exclusions={version.exclusions}
          issuerName={userContext.profile?.full_name}
          issuerRole={userContext.profile?.job_title}
          issuerPhone={userContext.profile?.phone}
          issuerEmail={userContext.profile?.work_email ?? userContext.userEmail}
          templateA={previewLayout.templateA}
          layout={previewLayout.layout}
          terms={previewLayout.terms}
        />
      </div>}
      <div className="print-page-footer" aria-hidden>
        <span className="print-page-counter" />
      </div>
    </div>
  );
}
