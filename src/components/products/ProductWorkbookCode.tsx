"use client";

import { useEffect, useRef, useState } from "react";

import { fetchApi } from "@/components/catalogue/api";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { Button } from "@/components/ui/button";
import { workbookReferenceKey } from "@/lib/catalogue/costing-workbook";
import { userErrorMessage } from "@/lib/http/user-error-message";

type Codes = { productId: string; code: string | null; reference: string | null };

/**
 * The code of the costing workbook an article was imported under (workbook_source_reference), once the office gave
 * the article another reference: every import of that code still falls on this article (its row counts « déjà au
 * catalogue », its supplier references come here). An administrator forgets it (the server refuses anyone else);
 * the next import of the code then proposes a new article.
 *
 * Nothing is shown while the code is the article's reference (every draft is created so): the article is matched
 * by its reference anyway, and forgetting the code would change nothing.
 */
export function ProductWorkbookCode({ productId, code: known, reference, canForget = false }: Readonly<{
  productId: string;
  /** The code when the article's record carries it; undefined when the record was read without it. */
  code?: string | null;
  /** The article's saved reference. */
  reference: string | null;
  /** The member is an administrator of the active tenant. */
  canForget?: boolean;
}>) {
  const confirm = useConfirm();
  const [codes, setCodes] = useState<Codes | null>(known === undefined ? null : { productId, code: known, reference });
  const [forgetting, setForgetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forgotten, setForgotten] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (known !== undefined) return;
    // The catalogue's page lists articles without this column: read the article itself, as its link opens it.
    const abort = new AbortController();
    fetchApi<{ items: Array<{ id: string; reference?: string | null; workbook_source_reference?: string | null }> }>(
      `/api/catalogue?${new URLSearchParams({ id: productId, include_inactive: "true", limit: "1" })}`,
      { signal: abort.signal },
    )
      .then(({ items }) => {
        if (abort.signal.aborted) return;
        const item = (items ?? []).find((entry) => entry.id === productId);
        setCodes({ productId, code: item?.workbook_source_reference ?? null, reference: item?.reference ?? reference });
      })
      .catch(() => {
        // Not shown when it cannot be read: the article's sheet stays usable.
        if (!abort.signal.aborted) setCodes({ productId, code: null, reference });
      });
    return () => abort.abort();
  }, [known, productId, reference]);

  useEffect(() => {
    // The button that had the focus is gone: the focus goes to what replaced it.
    if (forgotten) status.current?.focus();
  }, [forgotten]);

  const current = codes?.productId === productId ? codes : null;
  const code = current?.code?.trim() || null;
  const held = current?.reference?.trim() || null;
  // Compared as the server compares them before a forget: case and spaces aside, never the costing prefix.
  const shown = Boolean(code && !(held && workbookReferenceKey(code, "list") === workbookReferenceKey(held, "list")));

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
      setCodes({ productId, code: null, reference: held });
      setForgotten(true);
    } catch (failure) {
      setError(userErrorMessage(failure, "Le code d’import n’a pas pu être oublié."));
    } finally {
      setForgetting(false);
    }
  };

  return (
    <>
      {shown && code ? (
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
      ) : null}
      {/* Mounted before its sentence, so that the sentence is announced; out of the layout while empty. */}
      <p ref={status} role="status" tabIndex={-1} className={forgotten ? "text-xs text-muted-foreground outline-none" : "sr-only"}>
        {forgotten ? "Code d’import oublié." : ""}
      </p>
    </>
  );
}
