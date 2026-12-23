"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { PurchaseOrderDraftLinesTable } from "@/components/affaires/PurchaseOrderDraftLinesTable";
import { Badge } from "@/components/ui/badge";
import { NativeSelect } from "@/components/ui/native-select";
import { useToast } from "@/components/feedback/toast-provider";
import {
  createEstimatePurchaseOrderDrafts,
  fetchEstimatePurchaseOrderDraftPreparation,
  fetchEstimatePurchaseOrderDraftReceipt,
} from "@/lib/estimates/purchase-order-drafts-client";
import { isEstimateApiError } from "@/lib/estimates/client-errors";
import type {
  CreateEstimatePurchaseOrderDraftsInput,
  EstimatePurchaseOrderDraftCreationResult,
  EstimatePurchaseOrderDraftPreparation,
} from "@/lib/estimates/purchase-order-draft-contracts";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { formatEUR } from "@/lib/money";
import { useUserContext } from "@/lib/auth/user-context";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { plural } from "@/lib/text/plural";
import {
  buildPurchaseOrderReadiness,
  formatPurchaseOrderReadinessSummary,
  type PurchaseOrderReadiness,
} from "@/lib/estimates/purchase-order-readiness";

import { renderCreatedOrders } from "./AffaireOrderDraftsPanel.created-orders";
import { MAX_BLOCKED_LINES, renderBlockedLines, renderTransferredLines } from "./AffaireOrderDraftsPanel.excluded-lines";
import { clearStoredIntent, readStoredIntent, storeIntent } from "./AffaireOrderDraftsPanel.intent";
import { buildBlockedReasonCounts, getReadyBadgeLabel, getReadyBadgeVariant } from "./AffaireOrderDraftsPanel.labels";
import { fetchDeliverySites, formatSiteLabel, type DeliverySiteOption } from "./AffaireOrderDraftsPanel.sites";

type AffaireOrderDraftsPanelProps = {
  projectId: string;
  allowCreate?: boolean;
  currentVersion: {
    id: string;
    status: string;
    versionNumber: number;
  } | null;
  refreshSignal?: PurchaseOrderReadiness | null;
  /**
   * The page has not read its address yet: its hash may still move the purchases to another section, whose own panel
   * reads then. Holds this panel's first read, which would otherwise show its result and give way to a new check.
   */
  addressPending?: boolean;
};

const CHECKING_READINESS = {
  status: "checking",
  counts: null,
  errorMessage: "Vérification des lignes…",
} satisfies PurchaseOrderReadiness;
const UNAVAILABLE_READINESS = {
  status: "unavailable",
  counts: null,
  errorMessage: "Préparation indisponible. Rechargez pour vérifier les lignes.",
} satisfies PurchaseOrderReadiness;

function buildEstimateVersionHref(
  currentVersion: AffaireOrderDraftsPanelProps["currentVersion"],
) {
  if (!currentVersion) {
    return null;
  }

  return currentVersion.status === "draft"
    ? `/dashboard/estimates/${currentVersion.id}/edit`
    : `/dashboard/estimates/${currentVersion.id}`;
}

function normalizeNullableText(value: string) {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function AffaireOrderDraftsPanel({
  projectId,
  allowCreate = true,
  currentVersion,
  refreshSignal,
  addressPending = false,
}: Readonly<AffaireOrderDraftsPanelProps>) {
  const router = useRouter();
  const { tenantId } = useUserContext();
  const toast = useToast();
  const versionId = currentVersion?.id ?? null;
  const activeVersionRef = useRef(versionId);
  const viewEpochRef = useRef(0);
  const preparationRequestRef = useRef(0);
  const mutationBusyRef = useRef(false);
  const [preparation, setPreparation] =
    useState<EstimatePurchaseOrderDraftPreparation | null>(null);
  const [sites, setSites] = useState<DeliverySiteOption[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedGroupKeys, setSelectedGroupKeys] = useState<string[]>([]);
  const [deliverySiteId, setDeliverySiteId] = useState("");
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState("");
  const [notes, setNotes] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [creationResult, setCreationResult] =
    useState<EstimatePurchaseOrderDraftCreationResult | null>(null);
  const [reviewConfirmed, setReviewConfirmed] = useState(false);
  const [requiresRefresh, setRequiresRefresh] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [isCheckingReceipt, setIsCheckingReceipt] = useState(false);
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(null);
  const [pendingRequest, setPendingRequest] =
    useState<CreateEstimatePurchaseOrderDraftsInput | null>(null);
  const readiness = isLoading
    ? CHECKING_READINESS
    : loadError || requiresRefresh
      ? UNAVAILABLE_READINESS
      : preparation?.versionId === versionId
        ? buildPurchaseOrderReadiness({
            totalSupplierLines: preparation.summary.totalSupplierLines,
            draftableLines: preparation.summary.draftableLines,
            transferredLines: preparation.summary.transferredLines,
            blockedLines: preparation.summary.blockedLines,
          })
        : CHECKING_READINESS;

  const refreshPreparation = useCallback(async () => {
    if (!versionId) {
      setPreparation(null);
      setSites([]);
      setSelectedGroupKeys([]);
      setLoadError(null);
      return;
    }

    setIsLoading(true);
    setLoadError(null);
    setReviewConfirmed(false);
    const requestNumber = ++preparationRequestRef.current;
    const viewEpoch = viewEpochRef.current;

    try {
      const [preparationResult, siteOptions] = await Promise.all([
        fetchEstimatePurchaseOrderDraftPreparation(versionId),
        tenantId ? fetchDeliverySites(tenantId) : Promise.resolve([]),
      ]);

      if (
        activeVersionRef.current !== versionId ||
        viewEpochRef.current !== viewEpoch ||
        requestNumber !== preparationRequestRef.current
      )
        return;
      const nextReadiness = buildPurchaseOrderReadiness({
        totalSupplierLines: preparationResult.summary.totalSupplierLines,
        draftableLines: preparationResult.summary.draftableLines,
        transferredLines: preparationResult.summary.transferredLines,
        blockedLines: preparationResult.summary.blockedLines,
      });
      if (
        nextReadiness.counts === null ||
        preparationResult.versionId !== versionId ||
        preparationResult.summary.draftableLines !==
          preparationResult.groups.reduce((count, group) => count + group.lines.length, 0) ||
        preparationResult.summary.blockedLines !== preparationResult.blockedLines.length ||
        preparationResult.summary.transferredLines !== preparationResult.transferredLines.length ||
        preparationResult.groups.some((group) => group.lineCount !== group.lines.length)
      ) {
        throw new Error(UNAVAILABLE_READINESS.errorMessage);
      }
      setPreparation(preparationResult);
      setSites(siteOptions);
      setSelectedGroupKeys(
        preparationResult.groups.map((group) => group.groupKey),
      );
      setCreateError(null);
      setRequiresRefresh(false);
    } catch (error) {
      if (
        activeVersionRef.current !== versionId ||
        viewEpochRef.current !== viewEpoch ||
        requestNumber !== preparationRequestRef.current
      )
        return;
      setPreparation(null);
      setSelectedGroupKeys([]);
      setLoadError(
        userErrorMessage(
          error,
          "Impossible de préparer les brouillons de commandes.",
        ),
      );
    } finally {
      if (
        activeVersionRef.current === versionId &&
        viewEpochRef.current === viewEpoch &&
        requestNumber === preparationRequestRef.current
      ) {
        setIsLoading(false);
      }
    }
  }, [tenantId, versionId]);

  useEffect(() => {
    viewEpochRef.current += 1;
    activeVersionRef.current = versionId;
    mutationBusyRef.current = false;
    let canceled = false;
    setPreparation(null);
    setSites([]);
    setCreationResult(null);
    setCreateError(null);
    setDeliverySiteId("");
    setExpectedDeliveryDate("");
    setNotes("");
    setReviewConfirmed(false);
    setRequiresRefresh(false);
    setPendingRequest(null);
    setRecoveryKey(null);
    setRecoveryNotice(null);
    setIsCreating(false);
    setIsCheckingReceipt(Boolean(versionId));

    if (versionId) {
      void (async () => {
        try {
          const key = readStoredIntent(versionId);
          if (!key) return;
          setRecoveryKey(key);
          const receipt = await fetchEstimatePurchaseOrderDraftReceipt(
            versionId,
            key,
          );
          if (canceled) return;
          if (receipt) {
            setCreationResult({ ...receipt, replayed: true });
            await refreshPreparation();
          } else {
            clearStoredIntent(versionId);
            setRecoveryNotice(
              "Aucune préparation enregistrée pour cette tentative. Relisez les lignes avant de confirmer une nouvelle préparation.",
            );
          }
          if (canceled) return;
          setRecoveryKey(null);
        } catch (error) {
          if (!canceled)
            setRecoveryNotice(
              userErrorMessage(
                error,
                "Impossible de vérifier la préparation précédente.",
              ),
            );
        } finally {
          if (!canceled) setIsCheckingReceipt(false);
        }
      })();
    }
    return () => {
      canceled = true;
      viewEpochRef.current += 1;
    };
  }, [versionId, refreshPreparation]);

  useEffect(() => {
    if (addressPending) return;
    void refreshPreparation();
    // The original server object triggers a re-read; its counts never override this GET.
  }, [addressPending, refreshPreparation, refreshSignal]);

  useEffect(() => {
    if (!deliverySiteId) {
      return;
    }

    const siteStillAvailable = sites.some((site) => site.id === deliverySiteId);
    if (!siteStillAvailable) {
      setDeliverySiteId("");
    }
  }, [deliverySiteId, sites]);

  const selectedGroups = useMemo(() => {
    if (!preparation || preparation.versionId !== versionId) {
      return [];
    }

    const selectedKeys = new Set(selectedGroupKeys);
    return preparation.groups.filter((group) =>
      selectedKeys.has(group.groupKey),
    );
  }, [preparation, selectedGroupKeys, versionId]);

  const selectedSite = useMemo(
    () => sites.find((site) => site.id === deliverySiteId) ?? null,
    [deliverySiteId, sites],
  );

  const blockedReasonCounts = useMemo(
    () => buildBlockedReasonCounts(preparation?.blockedLines ?? []),
    [preparation],
  );

  const blockedLinesPreview = (preparation?.blockedLines ?? []).slice(
    0,
    MAX_BLOCKED_LINES,
  );

  const versionHref = buildEstimateVersionHref(currentVersion);
  const formLocked = isCreating || isCheckingReceipt || recoveryKey !== null;
  const canCreateDrafts =
    allowCreate &&
    selectedGroups.length > 0 &&
    selectedSite !== null &&
    reviewConfirmed &&
    !formLocked &&
    !isLoading &&
    !loadError &&
    readiness.counts !== null &&
    !requiresRefresh;
  const selectedTotals = selectedGroups.reduce(
    (totals, group) => ({
      ht: totals.ht + group.totalHtCents,
      tax: totals.tax + group.totalTaxCents,
      ttc: totals.ttc + group.totalTtcCents,
    }),
    { ht: 0, tax: 0, ttc: 0 },
  );

  const handleToggleGroup = useCallback((groupKey: string) => {
    setReviewConfirmed(false);
    setSelectedGroupKeys((current) =>
      current.includes(groupKey)
        ? current.filter((key) => key !== groupKey)
        : [...current, groupKey],
    );
  }, []);

  const submitRequest = useCallback(
    async (input: CreateEstimatePurchaseOrderDraftsInput) => {
      if (!versionId) return;
      const viewEpoch = viewEpochRef.current;
      setIsCreating(true);
      setCreateError(null);
      try {
        const result = await createEstimatePurchaseOrderDrafts(
          versionId,
          input,
        );
        if (
          activeVersionRef.current !== versionId ||
          viewEpochRef.current !== viewEpoch
        )
          return;
        setCreationResult(result);
        setPendingRequest(null);
        setRecoveryKey(null);
        setRecoveryNotice(null);
        setReviewConfirmed(false);
        toast.success({
          title: result.replayed
            ? "Préparation déjà enregistrée"
            : "Brouillons créés",
          description:
            result.summary.draftOrdersCreated > 1
              ? `${result.summary.draftOrdersCreated} brouillons commandes sont prêts.`
              : "Le brouillon commande est prêt.",
        });
        router.refresh();
        await refreshPreparation();
      } catch (error) {
        if (
          activeVersionRef.current !== versionId ||
          viewEpochRef.current !== viewEpoch
        )
          return;
        preparationRequestRef.current += 1;
        setIsLoading(false);
        if (
          isEstimateApiError(error) &&
          error.status >= 400 &&
          error.status < 500 &&
          error.status !== 408 &&
          error.status !== 429
        ) {
          clearStoredIntent(versionId);
          setPendingRequest(null);
          setRecoveryKey(null);
          setRequiresRefresh(true);
          setReviewConfirmed(false);
          setCreateError(
            error.code === "ORDER_DRAFT_PREPARATION_STALE"
              ? "Les regroupements ont changé. Rechargez la préparation avant de créer les brouillons."
              : `${userErrorMessage(error, "La préparation a été refusée.")} Rechargez puis relisez la préparation.`,
          );
        } else {
          setRequiresRefresh(true);
          setRecoveryKey(input.idempotencyKey);
          setRecoveryNotice(
            "Le résultat de la préparation reste à vérifier. Reprenez cette même demande avant d’en préparer une autre.",
          );
        }
      } finally {
        if (
          activeVersionRef.current === versionId &&
          viewEpochRef.current === viewEpoch
        )
          setIsCreating(false);
      }
    },
    [versionId, refreshPreparation, router, toast],
  );

  const handleCreateDrafts = async () => {
    if (
      !versionId ||
      !canCreateDrafts ||
      !selectedSite ||
      mutationBusyRef.current
    )
      return;
    mutationBusyRef.current = true;
    const viewEpoch = viewEpochRef.current;
    try {
      const idempotencyKey = crypto.randomUUID();
      try {
        storeIntent(versionId, idempotencyKey);
      } catch {
        setCreateError(
          "La reprise ne peut pas être conservée dans ce navigateur. Autorisez le stockage local, puis réessayez. Aucun brouillon n’a été demandé.",
        );
        return;
      }
      const input: CreateEstimatePurchaseOrderDraftsInput = {
        idempotencyKey,
        reviewedLines: selectedGroups.flatMap((group) =>
          group.lines.map((line) => ({
            itemId: line.itemId,
            reviewFingerprint: line.reviewFingerprint,
          })),
        ),
        groups: selectedGroups.map((group) => ({
          supplierId: group.supplierId,
          deliverySiteId,
          deliverySiteUpdatedAt: selectedSite.updatedAt,
          itemIds: group.lines.map((line) => line.itemId),
          expectedDeliveryDate: normalizeNullableText(expectedDeliveryDate),
          notes: normalizeNullableText(notes),
        })),
      };
      setPendingRequest(input);
      await submitRequest(input);
    } finally {
      if (
        activeVersionRef.current === versionId &&
        viewEpochRef.current === viewEpoch
      )
        mutationBusyRef.current = false;
    }
  };

  const handleRecover = async () => {
    if (!versionId || !recoveryKey || mutationBusyRef.current) return;
    mutationBusyRef.current = true;
    const viewEpoch = viewEpochRef.current;
    setIsCheckingReceipt(true);
    try {
      const receipt = await fetchEstimatePurchaseOrderDraftReceipt(
        versionId,
        recoveryKey,
      );
      if (
        activeVersionRef.current !== versionId ||
        viewEpochRef.current !== viewEpoch
      )
        return;
      if (receipt) {
        setCreationResult({ ...receipt, replayed: true });
        setRecoveryKey(null);
        setPendingRequest(null);
        setRecoveryNotice(null);
        setReviewConfirmed(false);
        router.refresh();
        await refreshPreparation();
      } else if (pendingRequest) {
        await submitRequest(pendingRequest);
      } else {
        clearStoredIntent(versionId);
        setRecoveryKey(null);
        setReviewConfirmed(false);
        setRecoveryNotice(
          "Aucune préparation enregistrée pour cette tentative. Relisez les lignes avant de confirmer une nouvelle préparation.",
        );
        await refreshPreparation();
      }
    } catch (error) {
      if (
        activeVersionRef.current === versionId &&
        viewEpochRef.current === viewEpoch
      ) {
        setRecoveryNotice(
          userErrorMessage(
            error,
            "Impossible de vérifier le résultat de la préparation.",
          ),
        );
      }
    } finally {
      if (
        activeVersionRef.current === versionId &&
        viewEpochRef.current === viewEpoch
      ) {
        mutationBusyRef.current = false;
        setIsCheckingReceipt(false);
      }
    }
  };

  if (!currentVersion) {
    return null;
  }

  // One message at a time: a request still to verify first, then a refusal, then what was done.
  const creation = creationResult && creationResult.sourceVersionId === versionId && creationResult.orders.length > 0
    ? creationResult : null;
  const recovering = isCheckingReceipt || recoveryKey !== null;
  const message = recovering || (recoveryNotice && !createError) ? (
    <Alert variant="warning" action={recoveryKey ? (
      <Button variant="outline" onClick={() => void handleRecover()} disabled={isCreating || isCheckingReceipt}>
        Vérifier et reprendre la préparation
      </Button>
    ) : undefined}>
      {isCheckingReceipt ? "Vérification de la préparation précédente…" : recoveryNotice}
    </Alert>
  ) : createError ? (
    <Alert variant="danger">{createError}</Alert>
  ) : creation ? (
    <Alert variant="success">
      <AlertTitle>{creation.replayed ? "Préparation déjà enregistrée" : "Brouillons créés"}</AlertTitle>
      <AlertDescription>
        {plural(creation.summary.draftOrdersCreated, "brouillon créé", "brouillons créés")} pour {plural(creation.summary.draftLinesCreated, "ligne")}.
      </AlertDescription>
    </Alert>
  ) : null;

  return (
    <section id="finish-line-orders" aria-labelledby="finish-line-orders-title"
      className="mt-6 scroll-mt-24 border-t border-border-subtle pt-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 id="finish-line-orders-title" className="text-lg font-semibold">Préparation des achats</h3>
        <Badge variant={getReadyBadgeVariant(readiness.status)}>{getReadyBadgeLabel(readiness.status)}</Badge>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">{formatPurchaseOrderReadinessSummary(readiness)}</p>
      {readiness.status === "prepared" ? (
        <p className="mt-2 text-sm">Toutes les lignes sont déjà transférées.</p>
      ) : null}

      {message ? <div className="mt-4">{message}</div> : null}

      {creation ? (
        <article className="mt-6">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <h4 className="text-sm font-semibold">Commandes créées</h4>
            <Button variant="outline" onClick={() => void refreshPreparation()} disabled={isLoading || formLocked}>
              Relire la préparation
            </Button>
          </div>
          {renderCreatedOrders(creation)}
        </article>
      ) : null}

      {readiness.status === "unavailable" ? (
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          {loadError && loadError !== readiness.errorMessage ? (
            <p className="text-sm font-medium text-danger">{loadError}</p>
          ) : null}
          <Button variant="outline" onClick={() => void refreshPreparation()} disabled={isLoading || formLocked}>
            Recharger la préparation
          </Button>
        </div>
      ) : readiness.status === "checking" ? (
        <p role="status" className="mt-4 text-sm text-muted-foreground">Préparation des brouillons fournisseurs…</p>
      ) : preparation && preparation.versionId === versionId ? (
        <>
          {preparation.blockedLines.length > 0 ? (
            renderBlockedLines({
              preparation,
              blockedReasonCounts,
              blockedLinesPreview,
              projectId,
              versionHref,
            })
          ) : (
            <p className="mt-4 text-sm font-medium">Aucune ligne bloquante</p>
          )}

          {preparation.transferredLines.length > 0 ? (
            renderTransferredLines(preparation)
          ) : null}

          {allowCreate && preparation.groups.length > 0 ? (
            <article className="mt-6 border-t border-border-subtle pt-6">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h4 className="text-md font-semibold">Brouillons proposés · {plural(preparation.summary.supplierGroups, "fournisseur")}</h4>
                <span className="typo-meta">{plural(selectedGroups.length, "sélectionné")}</span>
              </div>

              <fieldset disabled={formLocked}>
                <div className="mt-4 grid gap-4 lg:grid-cols-2">
                  <label className="flex flex-col gap-2 text-sm">
                    <span className="font-medium">Chantier de livraison</span>
                    <NativeSelect
                      value={deliverySiteId}
                      onChange={(event) => {
                        setDeliverySiteId(event.target.value);
                        setReviewConfirmed(false);
                      }}
                    >
                      <option value="">
                        Choisir le chantier repris sur les brouillons
                      </option>
                      {sites.map((site) => (
                        <option key={site.id} value={site.id}>
                          {formatSiteLabel(site)}
                        </option>
                      ))}
                    </NativeSelect>
                  </label>

                  <div className="flex flex-col gap-2 text-sm">
                    <span className="font-medium">Livraison cible</span>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      {expectedDeliveryDate !== "TBD" ? (
                        <Input
                          type="date"
                          aria-label="Livraison cible"
                          className="w-48"
                          value={expectedDeliveryDate}
                          onChange={(event) => {
                            setExpectedDeliveryDate(event.target.value);
                            setReviewConfirmed(false);
                          }}
                        />
                      ) : null}
                      <label className="flex min-h-11 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={expectedDeliveryDate === "TBD"}
                          onChange={(event) => {
                            setExpectedDeliveryDate(
                              event.target.checked ? "TBD" : "",
                            );
                            setReviewConfirmed(false);
                          }}
                        />
                        <span>À déterminer</span>
                      </label>
                    </div>
                  </div>
                </div>

                {selectedSite ? (
                  <div className="mt-2 text-sm text-muted-foreground">
                    {[selectedSite.address, [selectedSite.postalCode, selectedSite.city].filter(Boolean).join(" ")].some(Boolean) ? (
                      <p>
                        {[selectedSite.address, [selectedSite.postalCode, selectedSite.city].filter(Boolean).join(" ")].filter(Boolean).join(", ")}
                      </p>
                    ) : null}
                    {selectedSite.contactName ? (
                      <p>
                        Contact : {selectedSite.contactName}
                        {selectedSite.contactPhone
                          ? ` · ${selectedSite.contactPhone}`
                          : ""}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                <label className="mt-4 flex flex-col gap-2 text-sm">
                  <span className="font-medium">
                    Note reprise sur chaque brouillon (optionnel)
                  </span>
                  <Textarea
                    value={notes}
                    onChange={(event) => {
                      setNotes(event.target.value);
                      setReviewConfirmed(false);
                    }}
                    placeholder="Exemple : livraison à planifier avec le chef de chantier."
                  />
                </label>

                <div className="mt-6 divide-y divide-border-subtle border-y border-border-subtle">
                  {preparation.groups.map((group) => {
                    const isSelected = selectedGroupKeys.includes(
                      group.groupKey,
                    );
                    return (
                      <article key={group.groupKey} className="py-4">
                        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                          <label className="flex min-w-0 items-start gap-2 pointer-coarse:min-h-11">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              aria-label={`Inclure ${group.supplierName}`}
                              onChange={() => handleToggleGroup(group.groupKey)}
                            />
                            <span className="min-w-0">
                              <span className="block text-sm font-semibold">{group.supplierName}</span>
                              <span className="block text-sm text-muted-foreground">
                                {plural(group.lineCount, "ligne")} · HT{" "}
                                {formatEUR(group.totalHtCents)} · TVA{" "}
                                {formatEUR(group.totalTaxCents)} · TTC{" "}
                                {formatEUR(group.totalTtcCents)}
                              </span>
                            </span>
                          </label>
                          <Badge variant={isSelected ? "info" : "neutral"}>
                            {isSelected ? "Inclus" : "Hors création"}
                          </Badge>
                        </div>

                        <PurchaseOrderDraftLinesTable supplierName={group.supplierName} lines={group.lines} />
                      </article>
                    );
                  })}
                </div>

                <div className="mt-4 text-sm" aria-label="Montants de la sélection">
                  <p className="font-semibold">Total de la sélection</p>
                  <p className="mt-1">
                    HT {formatEUR(selectedTotals.ht)} · TVA{" "}
                    {formatEUR(selectedTotals.tax)} · TTC{" "}
                    {formatEUR(selectedTotals.ttc)}
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    Seuls des brouillons sont créés. Les coûts du devis restent inchangés.
                  </p>
                </div>

                <label className="mt-4 flex items-start gap-2 text-sm pointer-coarse:min-h-11">
                  <input
                    type="checkbox"
                    checked={reviewConfirmed}
                    disabled={
                      requiresRefresh || isLoading || Boolean(loadError)
                    }
                    onChange={(event) =>
                      setReviewConfirmed(event.target.checked)
                    }
                  />
                  <span>
                    J’ai vérifié les lignes, les montants et la livraison.
                  </span>
                </label>

                <div className="mt-4 flex flex-wrap gap-2">
                  <Button onClick={() => void handleCreateDrafts()} disabled={!canCreateDrafts}>
                    {isCreating
                      ? "Création des brouillons…"
                      : selectedGroups.length > 1
                        ? `Créer ${selectedGroups.length} brouillons`
                        : "Créer le brouillon"}
                  </Button>
                  <Button variant="ghost" onClick={() => void refreshPreparation()} disabled={isLoading || isCreating}>
                    Relire les regroupements
                  </Button>
                </div>
              </fieldset>
            </article>
          ) : (
            <p className="mt-6 border-t border-border-subtle pt-6 text-sm">Aucun brouillon à créer pour l’instant</p>
          )}
        </>
      ) : null}
    </section>
  );
}
