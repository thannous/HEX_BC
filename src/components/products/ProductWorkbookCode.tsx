"use client";

import { useEffect, useState } from "react";

import { fetchApi } from "@/components/catalogue/api";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { Button } from "@/components/ui/button";

type CodeState = { productId: string; code: string | null };

/**
 * The code of the costing workbook an article was imported under (workbook_source_reference). Every import of that
 * code falls on this article, even under another reference: its row counts « déjà au catalogue » and its supplier
 * references come here. An administrator forgets it (the server refuses anyone else); the next import of the code
 * then proposes a new article. Nothing is shown for an article without one.
 */
export function ProductWorkbookCode({ productId, code: known, canForget = false }: Readonly<{
  productId: string;
  /** The code when the article's record carries it; undefined when the record was read without it. */
  code?: string | null;
  /** The member is an administrator of the active tenant. */
  canForget?: boolean;
}>) {
  const confirm = useConfirm();
  const [state, setState] = useState<CodeState | null>(known === undefined ? null : { productId, code: known });
  const [forgetting, setForgetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forgotten, setForgotten] = useState(false);

  useEffect(() => {
    if (known !== undefined) return;
    // The catalogue's page lists articles without this column: read the article itself, as its link opens it.
    const abort = new AbortController();
    fetchApi<{ items: Array<{ id: string; workbook_source_reference?: string | null }> }>(
      `/api/catalogue?${new URLSearchParams({ id: productId, include_inactive: "true", limit: "1" })}`,
      { signal: abort.signal },
    )
      .then(({ items }) => {
        if (abort.signal.aborted) return;
        const item = (items ?? []).find((entry) => entry.id === productId);
        setState({ productId, code: item?.workbook_source_reference ?? null });
      })
      .catch(() => {
        // Not shown when it cannot be read: the article's sheet stays usable.
        if (!abort.signal.aborted) setState({ productId, code: null });
      });
    return () => abort.abort();
  }, [known, productId]);

  const code = state?.productId === productId ? state.code?.trim() : null;

  const forget = async () => {
    if (!code) return;
    const confirmed = await confirm({
      title: `Oublier le code d’import « ${code} » ?`,
      description: "La prochaine importation de ce code proposera un nouvel article.",
      confirmLabel: "Oublier ce code",
      tone: "danger",
    });
    if (!confirmed) return;
    setForgetting(true);
    setError(null);
    try {
      await fetchApi("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update", id: productId, item: { workbook_source_reference: null } }),
      });
      setState({ productId, code: null });
      setForgotten(true);
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : "Le code d’import n’a pas pu être oublié.");
    } finally {
      setForgetting(false);
    }
  };

  if (forgotten) {
    return <p role="status" className="text-xs text-muted-foreground">Code d’import oublié.</p>;
  }
  if (!code) return null;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm text-foreground-secondary">
        Code d’import : <span className="font-mono text-foreground">{code}</span>
      </p>
      <p className="text-xs text-muted-foreground">
        Les imports du classeur reconnaissent cet article par ce code, même sous une autre référence.
      </p>
      {canForget ? (
        <div>
          <Button variant="outline" size="sm" loading={forgetting} onClick={() => void forget()}>
            Oublier ce code
          </Button>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-xs text-danger">{error}</p> : null}
    </div>
  );
}
