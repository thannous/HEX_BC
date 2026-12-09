"use client";

import { useEffect, useRef, useState } from "react";

import Link from "next/link";

import { useConfirm } from "@/components/feedback/confirm-provider";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { fetchCatalogueImportBatches, undoCatalogueImport, validateDraftProducts } from "@/lib/catalogue/import-review-client";
import type { CatalogueImportBatch, CatalogueImportBatchPage, UndoImportResult } from "@/lib/catalogue/import-review-contract";
import { bulkValidationSummary, CATALOGUE_BULK_INCOMPLETE } from "@/lib/catalogue/import-review-feedback";
import { isEstimateApiError } from "@/lib/estimates/client-errors";
import { importedArticlesHref } from "@/lib/catalogue/imported-articles";
import { catalogueErrorMessage } from "@/lib/catalogue/supplier-items-client";

import { formatCount, plural } from "./shared";

/**
 * The imports of the costing workbook and what is left to do on each (TI-711): validate the complete
 * drafts of an import together, check its references together, or undo it. An undo removes only what the import
 * created and nobody touched since: untouched drafts and references still « à vérifier ». What it kept stays
 * the import's: an undone import says how much it still holds, and keeps the actions on what is left open.
 */

const MOMENT = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
});

type Message = { tone: "success" | "danger"; text: string };

/**
 * The list and its actions, apart from where it is drawn (lot 5): the import screen draws it above the file picker,
 * then under the page once a file is read. Held by the page that stays, moving it neither reads the list again nor
 * loses the message of an undo or a validation still running.
 */
export function useImportBatches({ refreshKey, onChanged }: Readonly<{
  /** Changes after each confirmed import: the list is read again. */
  refreshKey: number;
  /** Drafts were validated or removed: the catalogue's cached pages no longer hold. */
  onChanged: () => void | Promise<void>;
}>) {
  const [expanded, setExpanded] = useState(false);
  const confirm = useConfirm();
  const [page, setPage] = useState<CatalogueImportBatchPage | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const listRequest = useRef<AbortController | null>(null);
  const loadedPages = useRef(1);

  useEffect(() => {
    const abort = new AbortController();
    listRequest.current = abort;
    async function refresh() {
      let latest = await fetchCatalogueImportBatches(undefined, abort.signal);
      let pages = 1;
      // Keep older imports in view after an action, including an undo that needs to be resumed.
      while (pages < loadedPages.current && latest.next_cursor && !abort.signal.aborted) {
        const next = await fetchCatalogueImportBatches(latest.next_cursor, abort.signal);
        latest = { items: [...latest.items, ...next.items], next_cursor: next.next_cursor };
        pages += 1;
      }
      if (abort.signal.aborted) return;
      loadedPages.current = pages;
      setPage(latest);
      setOlderError(null);
      setLoadError(null);
    }
    void refresh()
      // The last list read stays on screen; the failure is said with a way to read it again.
      .catch((failure: unknown) => {
        if (!abort.signal.aborted) setLoadError(catalogueErrorMessage(failure, "Les imports récents n’ont pas pu être chargés."));
      })
      .finally(() => {
        if (listRequest.current === abort) listRequest.current = null;
      });
    return () => listRequest.current?.abort();
  }, [refreshKey, reload]);

  async function loadOlder() {
    if (!page?.next_cursor || listRequest.current) return;
    // Older imports asked for: the whole list is shown.
    setExpanded(true);
    const abort = new AbortController();
    listRequest.current = abort;
    setLoadingOlder(true);
    setOlderError(null);
    try {
      const next = await fetchCatalogueImportBatches(page.next_cursor, abort.signal);
      if (abort.signal.aborted) return;
      loadedPages.current += 1;
      setPage({ items: [...page.items, ...next.items], next_cursor: next.next_cursor });
    } catch (failure) {
      if (!abort.signal.aborted) {
        setOlderError(catalogueErrorMessage(failure, "Les imports plus anciens n’ont pas pu être chargés."));
      }
    } finally {
      if (listRequest.current === abort) listRequest.current = null;
      setLoadingOlder(false);
    }
  }

  async function run(batch: CatalogueImportBatch, action: () => Promise<string>, fallback: string) {
    setWorking(batch.id);
    setMessage(null);
    try {
      setMessage({ tone: "success", text: await action() });
      await onChanged();
    } catch (failure) {
      setMessage({ tone: "danger", text: catalogueErrorMessage(failure, fallback) });
    } finally {
      setWorking(null);
      setReload((value) => value + 1);
    }
  }

  const validate = (batch: CatalogueImportBatch) => run(batch, async () => {
    try {
      return bulkValidationSummary(await validateDraftProducts({ import_batch_id: batch.id }));
    } catch (failure) {
      if (isEstimateApiError(failure) && failure.code === CATALOGUE_BULK_INCOMPLETE) {
        await Promise.resolve().then(onChanged).catch(() => {});
      }
      throw failure;
    }
  }, "Ces brouillons n’ont pas pu être validés.");

  async function undo(batch: CatalogueImportBatch) {
    if (batch.kind === "product_price_template") return undoTemplate(batch);
    if (batch.kind === "mergeone_workbook") return undoMergeOne(batch);
    const articles = batch.kind === "workbook_articles";
    const confirmed = await confirm({
      title: articles ? "Annuler cet import d’articles ?" : "Annuler cet import de références ?",
      description: articles
        ? "Les brouillons de cet import que personne n’a validés ni utilisés sont supprimés, avec leurs références à vérifier. Les articles validés sont conservés."
        : "Les références de cet import encore à vérifier sont supprimées. Celles déjà vérifiées sont conservées.",
      confirmLabel: "Annuler l’import",
      cancelLabel: "Garder l’import",
      tone: "danger",
    });
    if (!confirmed) return;
    await run(batch, async () => {
      const { deleted, kept } = await undoCatalogueImport(batch.id);
      const noun = articles ? ["brouillon supprimé", "brouillons supprimés"] : ["référence supprimée", "références supprimées"];
      const left = kept > 0 ? ` ${formatCount(kept)} ${plural(kept, "conservé", "conservés")}.` : "";
      return `Import annulé : ${formatCount(deleted)} ${plural(deleted, noun[0], noun[1])}.${left}`;
    }, "Cet import n’a pas pu être annulé.");
  }

  /** A template import is undone as a whole: the server refuses, naming the articles, when that would undo later work. */
  async function undoTemplate(batch: CatalogueImportBatch) {
    const confirmed = await confirm({
      title: "Annuler cet import de produits et tarifs ?",
      description: "Les articles, références fournisseur et tarifs créés par cet import sont supprimés, et les articles qu’il a mis à jour retrouvent leurs valeurs précédentes. Si un article a été modifié ou utilisé depuis, rien n’est annulé et ces articles vous sont indiqués.",
      confirmLabel: "Annuler l’import",
      cancelLabel: "Garder l’import",
      tone: "danger",
    });
    if (!confirmed) return;
    await run(batch, async () => templateUndoSummary(await undoCatalogueImport(batch.id)), "Cet import n’a pas pu être annulé.");
  }

  /** A MergeOne workbook import is undone as a whole too, giving back the values it overwrote. */
  async function undoMergeOne(batch: CatalogueImportBatch) {
    const confirmed = await confirm({
      title: "Annuler cet import du classeur MergeOne ?",
      description: "Les articles, tarifs et ouvrages créés par cet import sont supprimés, et ceux qu’il a modifiés retrouvent leurs valeurs précédentes. Si l’un d’eux a été modifié ou utilisé depuis, rien n’est annulé et ces lignes vous sont indiquées.",
      confirmLabel: "Annuler l’import",
      cancelLabel: "Garder l’import",
      tone: "danger",
    });
    if (!confirmed) return;
    await run(batch, async () => mergeOneUndoSummary(await undoCatalogueImport(batch.id)), "Cet import n’a pas pu être annulé.");
  }

  return {
    page, expanded, setExpanded, loadingOlder, olderError, working, message, loadError, loadOlder, validate, undo,
    retry: () => setReload((value) => value + 1),
  };
}

export type ImportBatches = ReturnType<typeof useImportBatches>;

/** What the undo of a template import removed and gave back. */
export function templateUndoSummary({ deleted, restored = 0, deleted_prices: prices = 0 }: UndoImportResult) {
  const parts = [`${formatCount(deleted)} ${plural(deleted, "article supprimé", "articles supprimés")}`];
  if (restored > 0) parts.push(`${formatCount(restored)} ${plural(restored, "article remis", "articles remis")} à leurs valeurs précédentes`);
  if (prices > 0) parts.push(`${formatCount(prices)} ${plural(prices, "tarif supprimé", "tarifs supprimés")}`);
  return `Import annulé : ${parts.join(", ")}.`;
}

/** What the undo of a MergeOne workbook import removed and gave back. */
export function mergeOneUndoSummary(result: UndoImportResult) {
  const parts: string[] = [];
  const add = (count: number | undefined, one: string, many: string) => {
    if (count && count > 0) parts.push(`${formatCount(count)} ${plural(count, one, many)}`);
  };
  add(result.deleted, "article supprimé", "articles supprimés");
  add(result.restored, "article remis à ses valeurs précédentes", "articles remis à leurs valeurs précédentes");
  add(result.deleted_prices, "tarif supprimé", "tarifs supprimés");
  add(result.restored_prices, "tarif remis à ses valeurs précédentes", "tarifs remis à leurs valeurs précédentes");
  add(result.deleted_kits, "ouvrage supprimé", "ouvrages supprimés");
  add(result.restored_kits, "ouvrage remis à ses valeurs précédentes", "ouvrages remis à leurs valeurs précédentes");
  return parts.length > 0 ? `Import annulé : ${parts.join(", ")}.` : "Import annulé.";
}

function MergeOneBatchRow({ batch, busy, onUndo }: Readonly<{ batch: CatalogueImportBatch; busy: boolean; onUndo: () => void }>) {
  const counts = batch.mergeone;
  const summary = counts ? [
    `${formatCount(counts.created_products)} ${plural(counts.created_products, "article créé", "articles créés")}, ${formatCount(counts.updated_products)} modifié${counts.updated_products > 1 ? "s" : ""}`,
    `${formatCount(counts.created_prices)} ${plural(counts.created_prices, "tarif créé", "tarifs créés")}, ${formatCount(counts.updated_prices)} modifié${counts.updated_prices > 1 ? "s" : ""}`,
    `${formatCount(counts.created_kits)} ${plural(counts.created_kits, "ouvrage créé", "ouvrages créés")}, ${formatCount(counts.updated_kits)} modifié${counts.updated_kits > 1 ? "s" : ""}`,
  ].join(" · ") : null;
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-4">
      <div className="min-w-0 space-y-1">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <span>Classeur MergeOne</span>
          <span className="font-normal text-muted-foreground">{MOMENT.format(new Date(batch.created_at))}</span>
          {batch.undone_at ? <Badge variant="neutral" size="sm">annulé</Badge> : null}
        </p>
        {summary ? (
          <p className="text-xs text-muted-foreground wrap-anywhere">{batch.source_name ? `${batch.source_name} · ` : ""}{summary}</p>
        ) : null}
      </div>
      {batch.undone_at || !batch.can_undo ? null : (
        <Button variant="danger" size="sm" disabled={busy} onClick={onUndo}>Annuler cet import</Button>
      )}
    </li>
  );
}

function TemplateBatchRow({ batch, busy, onUndo }: Readonly<{ batch: CatalogueImportBatch; busy: boolean; onUndo: () => void }>) {
  const counts = batch.template;
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-4">
      <div className="min-w-0 space-y-1">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <span>Produits et tarifs</span>
          <span className="font-normal text-muted-foreground">{MOMENT.format(new Date(batch.created_at))}</span>
          {batch.undone_at ? <Badge variant="neutral" size="sm">annulé</Badge> : null}
        </p>
        {counts ? (
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {batch.source_name ? `${batch.source_name} · ` : ""}
            {`${formatCount(counts.created_products)} ${plural(counts.created_products, "article créé", "articles créés")}, `}
            {`${formatCount(counts.updated_products)} mis à jour · `}
            {`${formatCount(counts.created_prices)} ${plural(counts.created_prices, "tarif ajouté", "tarifs ajoutés")}`}
          </p>
        ) : null}
      </div>
      {batch.undone_at ? null : (
        <div className="flex flex-wrap items-center gap-2">
          {batch.total > 0 ? (
            <Link className={buttonVariants({ variant: "outline", size: "sm" })} href={importedArticlesHref(batch.id)}>Voir ces articles</Link>
          ) : null}
          {batch.can_undo ? (
            <Button variant="danger" size="sm" disabled={busy} onClick={onUndo}>Annuler cet import</Button>
          ) : null}
        </div>
      )}
    </li>
  );
}

export function ImportBatchesPanel({ batches, draftsHref, shown }: Readonly<{
  batches: ImportBatches;
  draftsHref: string;
  /** How many imports to show before the office asks for the others: above the file picker, the list stays short. */
  shown?: number;
}>) {
  const isAdmin = useOptionalUserContext()?.profile?.tenant_role === "admin";
  const { page, expanded, setExpanded, loadingOlder, olderError, working, message, loadError, loadOlder, validate, undo, retry } = batches;
  if (!page?.items.length && !loadError) return null;

  return (
    <section aria-labelledby="costing-workbook-batches-title" className="space-y-4 rounded-control border border-border bg-surface p-4 sm:p-6">
      <h2 id="costing-workbook-batches-title" className="typo-h3">Imports récents</h2>
      {loadError ? (
        <Alert variant="danger">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span>{loadError}</span>
            <Button variant="outline" size="sm" disabled={working !== null} onClick={retry}>
              Réessayer
            </Button>
          </div>
        </Alert>
      ) : null}
      {message ? <Alert variant={message.tone}>{message.text}</Alert> : null}
      {page?.items.length ? (
      <ul aria-label="Imports récents" className="divide-y divide-border">
        {(shown === undefined || expanded ? page.items : page.items.slice(0, shown)).map((batch) => {
          const articles = batch.kind === "workbook_articles";
          const busy = working !== null || loadingOlder;
          if (batch.kind === "product_price_template") {
            return <TemplateBatchRow key={batch.id} batch={batch} busy={busy} onUndo={() => void undo(batch)} />;
          }
          if (batch.kind === "mergeone_workbook") {
            return <MergeOneBatchRow key={batch.id} batch={batch} busy={busy} onUndo={() => void undo(batch)} />;
          }
          const undoInProgress = Boolean(batch.undo_started_at && !batch.undone_at);
          const kept = articles ? plural(batch.total, "article gardé", "articles gardés")
            : plural(batch.total, "référence gardée", "références gardées");
          return (
            <li key={batch.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-4">
              <div className="min-w-0 space-y-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  <span>{articles ? "Articles en brouillon" : "Références fournisseur"}</span>
                  <span className="font-normal text-muted-foreground">{MOMENT.format(new Date(batch.created_at))}</span>
                  {batch.undone_at ? (
                    <Badge variant="neutral" size="sm">{batch.total > 0 ? `annulé, ${formatCount(batch.total)} ${kept}` : "annulé"}</Badge>
                  ) : null}
                  {undoInProgress ? <Badge variant="neutral" size="sm">Annulation en cours</Badge> : null}
                </p>
                <p className="text-xs text-muted-foreground wrap-anywhere">
                  {batch.source_name ? `${batch.source_name} · ` : ""}
                  {articles
                    ? `${formatCount(batch.total)} ${plural(batch.total, "article", "articles")}, dont ${formatCount(batch.open)} encore en brouillon`
                    : `${formatCount(batch.total)} ${plural(batch.total, "référence", "références")}, dont ${formatCount(batch.open)} à vérifier`}
                </p>
              </div>
              {batch.undone_at && batch.open === 0 ? null : (
                <div className="flex flex-wrap items-center gap-2">
                  {articles && batch.open > 0 ? (
                    <>
                      <Link className={buttonVariants({ variant: "outline", size: "sm" })} href={draftsHref}>Voir les brouillons</Link>
                      {isAdmin && !undoInProgress ? (
                        <Button variant="secondary" size="sm" loading={working === batch.id} disabled={busy} onClick={() => void validate(batch)}>
                          Valider les brouillons complets
                        </Button>
                      ) : null}
                    </>
                  ) : null}
                  {!articles && batch.open > 0 ? (
                    <Link
                      className={buttonVariants({ variant: "secondary", size: "sm" })}
                      href={`/dashboard/products/supplier-references?${new URLSearchParams({ import_batch_id: batch.id })}`}
                    >
                      Vérifier les références
                    </Link>
                  ) : null}
                  {!batch.undone_at && batch.can_undo && (batch.open > 0 || undoInProgress) ? (
                    <Button variant="danger" size="sm" disabled={busy} onClick={() => void undo(batch)}>Annuler l’import</Button>
                  ) : null}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      ) : null}
      {shown !== undefined && !expanded && page && page.items.length > shown ? (
        <Button variant="outline" size="sm" onClick={() => setExpanded(true)}>
          {`Afficher ${formatCount(page.items.length - shown)} ${plural(page.items.length - shown, "autre import", "autres imports")}`}
        </Button>
      ) : null}
      {olderError ? <Alert variant="danger">{olderError}</Alert> : null}
      {page?.next_cursor ? (
        <Button variant="outline" size="sm" loading={loadingOlder} disabled={working !== null} onClick={() => void loadOlder()}>
          Afficher les imports plus anciens
        </Button>
      ) : null}
      {isAdmin ? null : (
        <p className="text-xs text-muted-foreground">La validation des brouillons est réservée aux administrateurs.</p>
      )}
    </section>
  );
}
