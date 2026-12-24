"use client";

import { useEffect, useMemo, useState } from "react";

import Link from "next/link";
import useSWR from "swr";
import { ExternalLinkIcon } from "lucide-react";

import { ListPagination } from "@/components/catalogue/ListPagination";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { EmptyState } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import { PageHeader } from "@/components/layout/page-header";
import { PageLayout } from "@/components/layout/page-layout";
import { FilterRow } from "@/components/TableFilterBar";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { NotFilled } from "@/components/ui/not-filled";
import { OneLine } from "@/components/ui/one-line";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { fetchPendingSupplierReferences, reviewSupplierReferences } from "@/lib/catalogue/import-review-client";
import { PENDING_REFERENCE_PAGE_SIZES, REFERENCE_QUEUE_CHANGED } from "@/lib/catalogue/import-review-constants";
import type {
  PendingSupplierReferencePage,
  PendingReferencesQuery,
  ReviewReferencesInput,
} from "@/lib/catalogue/import-review-contract";
import { CATALOGUE_BULK_INCOMPLETE } from "@/lib/catalogue/import-review-feedback";
import { isEstimateApiError } from "@/lib/estimates/client-errors";
import {
  catalogueErrorMessage,
  fetchSupplierDirectory,
  safeProductUrl,
  type SupplierDirectoryEntry,
} from "@/lib/catalogue/supplier-items-client";
import { PARIS_DAY_FORMAT as DAY } from "@/lib/format/fr";

/**
 * The supplier references an import left « à vérifier » (TI-711), in one list. Until it is checked, a reference
 * is not used for purchasing; the article's form checks them one by one, this page checks a selection, a
 * supplier's references or the whole list at once. Nothing is checked without the office asking for it.
 */

type PageSize = (typeof PENDING_REFERENCE_PAGE_SIZES)[number];
type Filter = Pick<PendingReferencesQuery, "supplier_id" | "import_batch_id" | "q">;

const count = (value: number) => value.toLocaleString("fr-FR");
const plural = (value: number, one: string, many: string) => (value === 1 ? one : many);

export function SupplierReferenceQueue({ initialImportBatchId }: Readonly<{ initialImportBatchId: string | null }>) {
  const confirm = useConfirm();
  const [page, setPage] = useState(1);
  const [size, setSize] = useState<PageSize>(50);
  const [supplierId, setSupplierId] = useState("");
  const [importBatchId, setImportBatchId] = useState(initialImportBatchId ?? "");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [directory, setDirectory] = useState<SupplierDirectoryEntry[]>([]);

  useEffect(() => {
    const next = searchInput.trim();
    // Nothing typed since the last search: the page the office is on stays.
    if (next === search) return;
    const timeout = window.setTimeout(() => {
      setSearch(next);
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [search, searchInput]);

  useEffect(() => {
    const abort = new AbortController();
    fetchSupplierDirectory(abort.signal).then((entries) => setDirectory(entries), () => undefined);
    return () => abort.abort();
  }, []);

  const filter = useMemo<Filter>(() => ({
    ...(supplierId ? { supplier_id: supplierId } : {}),
    ...(importBatchId ? { import_batch_id: importBatchId } : {}),
    ...(search ? { q: search } : {}),
  }), [importBatchId, search, supplierId]);
  const { data, error, isLoading, mutate } = useSWR<PendingSupplierReferencePage>(
    ["pending-supplier-references", page, size, filter],
    () => fetchPendingSupplierReferences({ page, size, ...filter }),
    { revalidateOnFocus: true },
  );
  // A review can empty the last page: the list goes back to the last page that still holds references.
  const lastPage = Math.max(data?.pagination.totalPages ?? page, 1);
  if (data && !isLoading && page > lastPage) setPage(lastPage);
  const ready = Boolean(data) && !isLoading && !error && searchInput.trim() === search;
  const items = data?.items ?? [];
  const total = data?.pagination.totalItems ?? 0;
  const reviewable = items.filter((item) => item.can_review);
  const selectedOnPage = reviewable.filter((item) => selected.has(item.id));
  const allSelected = reviewable.length > 0 && selectedOnPage.length === reviewable.length;

  function changeFilter(change: () => void) {
    change();
    setPage(1);
    setSelected(new Set());
    setMessage(null);
  }

  async function review(input: ReviewReferencesInput, asked: number) {
    setBusy(true);
    setMessage(null);
    try {
      const { reviewed, skipped } = await reviewSupplierReferences(input);
      const done = input.action === "validate"
        ? `${count(reviewed)} ${plural(reviewed, "référence validée", "références validées")}`
        : `${count(reviewed)} ${plural(reviewed, "référence retirée", "références retirées")}`;
      const left = skipped > 0
        ? ` ${count(skipped)} sur ${count(asked)} ${plural(skipped, "laissée", "laissées")} en attente : article ou fournisseur archivé, ou droits de modification requis.`
        : "";
      setMessage({ tone: "success", text: `${done}.${left}` });
      setSelected(new Set());
      await mutate();
    } catch (failure) {
      setMessage({ tone: "danger", text: catalogueErrorMessage(failure, "Ces références n’ont pas pu être vérifiées.") });
      if (isEstimateApiError(failure) && (failure.status === 409 || failure.code === CATALOGUE_BULK_INCOMPLETE)) {
        setSelected(new Set());
        await mutate().catch(() => undefined);
      }
    } finally {
      setBusy(false);
    }
  }

  async function validateAll() {
    if (!ready || busy || total === 0) return;
    const expectedSelection = data?.selection_signature;
    if (!expectedSelection) {
      setMessage({ tone: "danger", text: REFERENCE_QUEUE_CHANGED });
      await mutate().catch(() => undefined);
      return;
    }
    const confirmed = await confirm({
      title: `Valider ${count(total)} ${plural(total, "référence", "références")} ?`,
      description: "Elles serviront aux achats telles quelles. Correction possible ensuite sur la fiche de l’article.",
      confirmLabel: "Valider",
    });
    if (confirmed) await review({ action: "validate", filter, expected_count: total, expected_selection: expectedSelection }, total);
  }

  async function withdrawSelection() {
    const ids = selectedOnPage.map((item) => item.id);
    const confirmed = await confirm({
      title: `Retirer ${count(ids.length)} ${plural(ids.length, "référence", "références")} ?`,
      description: "Le code importé est abandonné : le fournisseur n’est pas rattaché à l’article.",
      confirmLabel: "Retirer",
      tone: "danger",
    });
    if (confirmed) await review({ action: "withdraw", ids }, ids.length);
  }

  return (
    <PageLayout
      className="animate-fade-in"
      header={(
        <PageHeader
          breadcrumbs={[
            { label: "Produits", href: "/dashboard/products" },
            { label: "Références à vérifier" },
          ]}
          title="Références fournisseur à vérifier"
          context={data ? `${count(total)} ${plural(total, "référence à vérifier", "références à vérifier")}` : undefined}
          description="Une référence importée ne sert aux achats qu’une fois vérifiée."
        />
      )}
    >
      <div aria-live="polite" className="mb-4 space-y-4 empty:hidden">
        {message ? <Alert variant={message.tone}>{message.text}</Alert> : null}
        {error ? <Alert variant="danger">{catalogueErrorMessage(error, "Les références à vérifier n’ont pas pu être chargées.")}</Alert> : null}
      </div>

      <RegisterCard flush aria-label="Références à vérifier" aria-busy={busy}>
        <FilterRow>
          <NativeSelect
            aria-label="Fournisseur"
            size="sm"
            value={supplierId}
            onChange={(event) => changeFilter(() => setSupplierId(event.currentTarget.value))}
          >
            <option value="">Tous les fournisseurs</option>
            {directory.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </NativeSelect>
          <Input
            aria-label="Référence fournisseur"
            type="search"
            size="sm"
            placeholder="Partie du code"
            value={searchInput}
            onChange={(event) => {
              setSearchInput(event.currentTarget.value);
              setSelected(new Set());
            }}
          />
          {importBatchId ? (
            <Button variant="outline" size="sm" onClick={() => changeFilter(() => setImportBatchId(""))}>
              Voir tous les imports
            </Button>
          ) : null}
          <div className="ms-auto flex flex-wrap items-center gap-2">
            <p role="status" className="text-xs text-muted-foreground empty:hidden">
              {[
                importBatchId ? "Import sélectionné" : null,
                selectedOnPage.length > 0 ? `${count(selectedOnPage.length)} ${plural(selectedOnPage.length, "sélectionnée", "sélectionnées")}` : null,
              ].filter(Boolean).join(" · ")}
            </p>
            {selectedOnPage.length > 0 ? (
              <Button variant="outline" size="sm" disabled={busy || !ready} onClick={() => void withdrawSelection()}>
                Retirer la sélection
              </Button>
            ) : null}
            <Button
              variant={selectedOnPage.length > 0 ? "outline" : "primary"}
              size="sm"
              loading={busy}
              disabled={busy || !ready || total === 0}
              onClick={() => void validateAll()}
            >
              {`Valider les ${count(total)} ${plural(total, "référence", "références")}`}
            </Button>
            {selectedOnPage.length > 0 ? (
              <Button
                size="sm"
                disabled={busy || !ready}
                onClick={() => void review({ action: "validate", ids: selectedOnPage.map((item) => item.id) }, selectedOnPage.length)}
              >
                Valider la sélection
              </Button>
            ) : null}
          </div>
        </FilterRow>

        {isLoading && !data ? <LoadingState label="Chargement des références…" className="py-12" /> : null}
        {data && total === 0 ? (
          <EmptyState
            variant="plain"
            title={supplierId || search || importBatchId ? "Aucune référence à vérifier ne correspond à ces filtres." : "Aucune référence à vérifier."}
          />
        ) : null}
        {items.length > 0 ? (
          <RegisterTableScroll label="Références fournisseur à vérifier">
            <table aria-label="Références fournisseur à vérifier" className="register-table min-w-160">
              <thead>
                <tr>
                  <th scope="col" className="w-10">
                    <input
                      type="checkbox"
                      aria-label="Sélectionner les références de cette page"
                      checked={allSelected}
                      disabled={reviewable.length === 0}
                      onChange={(event) => setSelected(event.currentTarget.checked ? new Set(reviewable.map((item) => item.id)) : new Set())}
                    />
                  </th>
                  <th scope="col">Référence</th>
                  <th scope="col">Article</th>
                  <th scope="col">Fournisseur</th>
                  <th scope="col">Référence fournisseur</th>
                  <th scope="col">Importée le</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const url = safeProductUrl(item.product_url);
                  return (
                    <tr key={item.id}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Sélectionner ${item.supplier_sku ?? "la référence"} de ${item.supplier_name} pour ${item.product_reference ?? item.product_designation}`}
                          title={item.can_review ? undefined : "Seul l’auteur de l’article ou un administrateur peut vérifier cette référence."}
                          checked={selected.has(item.id)}
                          disabled={!item.can_review}
                          onChange={(event) => setSelected((previous) => {
                            const next = new Set(previous);
                            if (event.currentTarget.checked) next.add(item.id);
                            else next.delete(item.id);
                            return next;
                          })}
                        />
                      </td>
                      <td className="whitespace-nowrap">
                        <Link
                          href={`/dashboard/products?${new URLSearchParams({ product_id: item.product_id })}`}
                          prefetch={false}
                          className="inline-flex items-center font-mono text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11"
                        >
                          {item.product_reference ?? "Sans référence"}
                        </Link>
                      </td>
                      <td className="max-w-80"><OneLine>{item.product_designation}</OneLine></td>
                      <td className="max-w-48"><OneLine>{item.supplier_name}</OneLine></td>
                      <td className="whitespace-nowrap">
                        <span className="inline-flex items-center gap-1">
                          <span className="font-mono text-xs">{item.supplier_sku ?? <NotFilled label="Sans code" />}</span>
                          {url ? (
                            <a
                              href={url}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label="Fiche fournisseur"
                              className={buttonVariants({ variant: "ghost", size: "icon-xs", className: "pointer-coarse:size-11" })}
                            >
                              <ExternalLinkIcon aria-hidden="true" />
                            </a>
                          ) : null}
                        </span>
                      </td>
                      <td className="whitespace-nowrap text-muted-foreground">{DAY.format(new Date(item.created_at))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </RegisterTableScroll>
        ) : null}
        {total > 0 ? (
          <ListPagination
            label="Pagination des références à vérifier"
            itemsLabel="Références"
            page={page}
            totalPages={Math.max(data?.pagination.totalPages ?? 1, 1)}
            total={total}
            pageSize={size}
            pageSizes={PENDING_REFERENCE_PAGE_SIZES}
            onPageChange={(next) => {
              setPage(next);
              setSelected(new Set());
            }}
            onPageSizeChange={(next) => {
              setSize(next);
              setPage(1);
              setSelected(new Set());
            }}
          />
        ) : null}
      </RegisterCard>
    </PageLayout>
  );
}
