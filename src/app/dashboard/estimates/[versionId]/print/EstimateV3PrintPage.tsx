import { preliminaryOffer } from "@/lib/estimates/preliminary";
import { loadOfferCompany } from "@/lib/estimates/offer-company-server";
import type { SupabaseClient } from "@supabase/supabase-js";

import { EstimateDocument, type EstimateDocumentProps } from "@/components/EstimateDocument";
import { PageHeader } from "@/components/layout/page-header";
import { PrintTitle } from "@/components/PrintTitle";
import { SealIntegrityBadge, type SealIntegrityState } from "@/components/estimates/SealIntegrityBadge";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { ApiError } from "@/lib/http/api-response";
import { toSafeEstimateErrorLogDetails } from "@/lib/estimates/logging";
import { OfferContractError } from "@/lib/estimates/offer-contract-core";
import type { ClientContract2 } from "@/lib/estimates/offer-contract-v2";
import { embeddedOfferClientContact, offerClientContactOf, type OfferClientContactRow } from "@/lib/estimates/offer-client-contact";
import { loadVerifiedOfferDocument } from "@/lib/estimates/offer-document";
import { describeEstimatePdfLayout, type EstimatePdfLayoutOptions } from "@/lib/estimates/pdf-layout";
import type { EstimateTermsSnapshot } from "@/lib/estimates/pdf-terms";
import { formatEstimateReference } from "@/lib/estimates/reference";
import { verifyEstimateSeal } from "@/lib/estimates/version-seal-server";
import { loadEstimateV3DocumentSource, type EstimateV3DocumentSource } from "@/lib/estimates/v3-document-server";
import { normalizeEstimateCurrency } from "@/lib/money";
import type { Database } from "@/types/database";

import { NativePdfPreview, OfferReferencesLink } from "./NativePdfActions";
import { EstimatePrintLayoutButton } from "./EstimatePrintLayoutButton";

/**
 * Lot 2, sous-lot 2.7 - aperçu d'impression du document client d'une v3 (conception D7, D8, D14 ;
 * §14 « 2.7 ») : lignes brutes, unité du référentiel, statut, pied v3 et TVA par taux, lus comme
 * le PDF et le portail (`loadEstimateV3DocumentSource` : gel stocké, ou aperçu du moteur pur pour
 * un brouillon modifié depuis son gel). Un aperçu impossible (rôle de MO manquant…) est dit, pas
 * imprimé avec des montants faux.
 *
 * Revue Codex de 3d78d662 : hors brouillon, l'identité imprimée (émetteur, entreprise, client,
 * affaire, référence, date, validité, limites de prestation) est celle de la copie émise au contrat
 * client 2, relue et vérifiée comme au portail (`loadVerifiedOfferDocument`), jamais le profil du
 * lecteur ni l'affaire vivante. Une copie qui ne se vérifie pas n'est pas imprimée. Le brouillon
 * garde l'aperçu vivant.
 *
 * Revue de 8dd28c91 : ses CGV sont aussi celles de la copie scellée (mise en page et instantané que
 * couvre le sceau, comme au portail). Ni le modèle vivant, ni la politique courante du tenant, ni la
 * case « Joindre les CGV » ne les ajoutent ou ne les retirent.
 *
 * Revue Codex de 5b740b2e et 37440c82 (V3M-18) : sa mise en page aussi est celle de la copie scellée, entière,
 * comme au portail. Les paramètres de l'adresse ne la changent pas, et la fenêtre de mise en page laisse place à
 * un simple bouton « Imprimer ».
 */

type PrintProject = {
  name: string;
  reference: string | null;
  estimate_reference: string | null;
  site_address: string | null;
  client_name: string | null;
  /** TI-768 : l'interlocuteur de l'affaire (null sans interlocuteur). */
  customer_contact?: OfferClientContactRow | OfferClientContactRow[] | null;
};

type EstimateV3PrintPageProps = {
  supabase: SupabaseClient<Database>;
  tenantId: string;
  versionId: string;
  project: PrintProject | null;
  issuer: { name?: string | null; role?: string | null; phone?: string | null; email?: string | null };
  previewLayout: { templateA?: boolean; layout: EstimatePdfLayoutOptions; terms: EstimateTermsSnapshot | null };
  portalUrl: string | null;
};

/** Copie émise au contrat 2, mise en page et CGV de son document scellé (nulles s'il n'en joint pas). */
type IssuedCopy = { contract: ClientContract2; layout: EstimatePdfLayoutOptions; terms: EstimateTermsSnapshot | null };

type PrintIdentity = Pick<EstimateDocumentProps, "projectName" | "projectSiteAddress" | "projectClient" | "projectClientContact" | "projectReference"
  | "estimateReference" | "issuedEstimateReference" | "versionNumber" | "dateDevis" | "validiteJours" | "exclusions"
  | "issuerName" | "issuerRole" | "issuerPhone" | "issuerEmail" | "company">;

/** Aperçu d'un brouillon : l'affaire et le profil courants, comme avant l'émission. */
function liveIdentityOf(
  version: EstimateV3DocumentSource["version"],
  project: PrintProject | null,
  issuer: EstimateV3PrintPageProps["issuer"],
): PrintIdentity {
  return {
    projectName: project?.name ?? "Projet", projectSiteAddress: project?.site_address, projectClient: project?.client_name,
    // TI-768 : construit comme la capture de l'émission (offer-client-contact.ts).
    projectClientContact: offerClientContactOf(embeddedOfferClientContact(project?.customer_contact)),
    projectReference: project?.reference, estimateReference: project?.estimate_reference,
    versionNumber: version.version_number, dateDevis: version.date_devis, validiteJours: version.validite_jours,
    exclusions: version.exclusions,
    issuerName: issuer.name, issuerRole: issuer.role, issuerPhone: issuer.phone, issuerEmail: issuer.email,
  };
}

/** Version émise : l'identité de sa copie au contrat 2 (la référence y est déjà suffixée de la version). */
function capturedIdentityOf(contract: ClientContract2): PrintIdentity {
  return {
    projectName: contract.project.name, projectSiteAddress: contract.project.siteAddress,
    projectClient: contract.project.clientName, projectClientContact: contract.project.clientContact ?? null,
    projectReference: contract.project.reference,
    issuedEstimateReference: contract.project.estimateReference,
    versionNumber: contract.version.number, dateDevis: contract.version.dateDevis, validiteJours: contract.version.validiteJours,
    exclusions: contract.exclusions,
    issuerName: contract.issuer.displayName, issuerRole: contract.issuer.displayRole, issuerPhone: contract.issuer.phone,
    issuerEmail: contract.issuer.email, company: contract.company,
  };
}

function printTitleOf(reference: string | null, name: string | null | undefined, versionNumber: number, date: string): string {
  const raw = reference ?? [name ?? "devis", `V${versionNumber}`, date].filter(Boolean).join("_");
  return raw.trim().replace(/\s+/g, "_").replace(/[\\/:*?"<>|]+/g, "-").replace(/_{2,}/g, "_")
    .replace(/-+/g, "-").replace(/^[_-]+|[_-]+$/g, "");
}

async function sealStateOf(version: EstimateV3DocumentSource["version"]): Promise<{ state: SealIntegrityState; prefix: string | null }> {
  if (version.status === "draft" || !version.seal_hash) return { state: "unsealed", prefix: version.seal_hash?.slice(0, 8) ?? null };
  try {
    const verification = await verifyEstimateSeal(version.id);
    return { state: verification.valid ? "valid" : "invalid", prefix: verification.stored_hash?.slice(0, 8) ?? version.seal_hash.slice(0, 8) };
  } catch (error) {
    console.error("Failed to verify estimate seal for print", { versionId: version.id, ...toSafeEstimateErrorLogDetails(error) });
    return { state: "error", prefix: version.seal_hash.slice(0, 8) };
  }
}

/** Copie émise au contrat 2, relue et vérifiée comme au portail ; nulle si elle ne se vérifie pas. */
async function issuedCopyOf(input: { supabase: SupabaseClient<Database>; tenantId: string; versionId: string }): Promise<IssuedCopy | null> {
  try {
    const { proof } = await loadVerifiedOfferDocument(input);
    const contract = proof.clientContractSnapshot;
    return contract?.schemaVersion === 2
      ? { contract, layout: proof.layoutOptions, terms: proof.layoutOptions.includeTerms ? proof.termsSnapshot : null }
      : null;
  } catch (error) {
    // Refus de la relecture (ApiError) ou copie stockée que l'analyseur strict rejette (OfferContractError).
    if (!(error instanceof ApiError) && !(error instanceof OfferContractError)) throw error;
    console.error("Failed to read the issued estimate copy for print", { versionId: input.versionId, ...toSafeEstimateErrorLogDetails(error) });
    return null;
  }
}

export async function EstimateV3PrintPage({
  supabase,
  tenantId,
  versionId,
  project,
  issuer,
  previewLayout,
  portalUrl,
}: Readonly<EstimateV3PrintPageProps>) {
  let source: EstimateV3DocumentSource | null = null;
  let unavailable: string | null = null;
  try {
    source = await loadEstimateV3DocumentSource({ supabase, tenantId, versionId });
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 400) throw error;
    unavailable = error.message;
  }
  if (!source) {
    return (
      <Alert variant="warning" className="mx-auto my-8 max-w-5xl">
        <AlertTitle>Le document client de ce devis ne peut pas être préparé : {unavailable}</AlertTitle>
      </Alert>
    );
  }
  const { version, items } = source;
  const draft = version.status === "draft";
  const [seal, issuedCopy, company] = await Promise.all([
    sealStateOf(version),
    draft ? Promise.resolve(null) : issuedCopyOf({ supabase, tenantId, versionId }),
    draft ? loadOfferCompany({ supabase, tenantId }) : null,
  ]);
  if (!draft && !issuedCopy) {
    return (
      <Alert variant="warning" className="mx-auto my-8 max-w-5xl">
        <AlertTitle>La copie émise de ce devis ne peut pas être vérifiée : son document client n’est pas imprimé.</AlertTitle>
      </Alert>
    );
  }
  const identity = issuedCopy ? capturedIdentityOf(issuedCopy.contract) : { ...liveIdentityOf(version, project, issuer), company: company ?? undefined };
  const captured = issuedCopy?.contract;
  const title = captured
    ? printTitleOf(captured.project.estimateReference, captured.project.name, captured.version.number, captured.version.dateDevis)
    : printTitleOf(formatEstimateReference(project?.estimate_reference, version.version_number), project?.name,
      version.version_number, version.date_devis);
  // Copie émise : sa mise en page et ses CGV scellées (jointes si et seulement si son document les joint) ;
  // brouillon : l'aperçu demandé.
  const terms = issuedCopy ? issuedCopy.terms : previewLayout.terms;
  const layout = issuedCopy ? issuedCopy.layout : previewLayout.layout;
  const currency = normalizeEstimateCurrency(version.currency) ?? "EUR";
  return (
    <div className="min-h-screen print:bg-surface">
      <PrintTitle title={title} />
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
              <span className="font-medium text-foreground-secondary">{previewLayout.templateA && preliminaryOffer(identity.exclusions).preliminary ? "Préchiffrage" : "Devis"} V{version.version_number}</span>
              {version.status === "draft" && version.project_id && <OfferReferencesLink projectId={version.project_id}
                versionId={versionId} number={version.version_number} />}
              <SealIntegrityBadge state={seal.state} hashPrefix={seal.prefix} />
              <span className="text-muted-foreground">Configuration : {describeEstimatePdfLayout(layout)}</span>
            </>
          }
          actions={<EstimatePrintLayoutButton versionId={versionId} initialLayout={layout} revision={version.content_revision}
            locked={issuedCopy !== null} />}
        />
      </div>

      {previewLayout.templateA ? (
        <NativePdfPreview versionId={versionId} revision={version.content_revision} layout={layout} />
      ) : <div className="py-8 print:py-0">
        <EstimateDocument
          {...identity}
          v3Version={version}
          portalUrl={portalUrl}
          marginMultiplier={1}
          discountCents={version.discount_applied_cents ?? 0}
          taxRateBp={version.tax_rate_bp}
          currency={currency}
          isLaborSplitEnabled={false}
          laborRateById={{}}
          totalHtCents={version.total_ht_cents}
          totalTaxCents={version.total_tax_cents}
          totalTtcCents={version.total_ttc_cents}
          vatReverseCharge={version.contractor_role === "subcontractor"}
          items={items}
          templateA={previewLayout.templateA}
          layout={layout}
          terms={terms}
        />
      </div>}
      <div className="print-page-footer" aria-hidden>
        <span className="print-page-counter" />
      </div>
    </div>
  );
}
