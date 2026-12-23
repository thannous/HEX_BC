"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { formatDecimalInput, parseAmountCents } from "@/lib/numeric-input/parsers";
import type { PurchaseOrderCheckout, sharedCheckoutChargesSchema } from "@/lib/purchase-orders/checkout-contracts";
import { checkoutOrderLimit, isCheckoutCents } from "@/lib/purchase-orders/checkout-limits";
import { prepareOnlineBasket } from "@/lib/purchase-orders/online-basket";
import type { z } from "zod";

type Allocation = z.infer<typeof sharedCheckoutChargesSchema>["orders"];

async function checkoutResponse<Data>(url: string, init?: RequestInit): Promise<Data> {
  const response = await fetch(url, init);
  const body = await response.json() as { data?: Data; error?: { message?: string } };
  if (!response.ok || !body.data) throw new Error(body.error?.message ?? "Impossible de charger le panier.");
  return body.data;
}

export function OnlineBasket({ orderId, children }: Readonly<{
  orderId: string;
  /** What opens the basket, a button or an entry of a menu: it stands beside the dialog, not in it. */
  children: (open: () => void) => ReactNode;
}>) {
  const router = useRouter();
  const path = `/api/purchase-orders/${orderId}/checkout`;
  const [open, setOpen] = useState(false);
  const [checkout, setCheckout] = useState<PurchaseOrderCheckout | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [shipping, setShipping] = useState("");
  const [bases, setBases] = useState<Record<string, string>>({});
  const [confirmingDetach, setConfirmingDetach] = useState(false);
  const [discount, setDiscount] = useState("");
  const [phase, setPhase] = useState<"loading" | "applying" | null>(null);
  const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);
  const [allocation, setAllocation] = useState<Allocation | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selected = checkout?.orders.filter((order) => order.status === "draft" && selection.includes(order.id)) ?? [];
  const lists = selected.map((order) => ({ order, ...prepareOnlineBasket(order.articles) }));
  const text = lists.map((list) => lists.length > 1 ? `${list.order.project_name} · ${list.order.reference}\n${list.text}` : list.text).join("\n\n");
  const canEditCharges = selected.length >= 2 && (!checkout?.grouped ||
    (checkout.complete_group && checkout.orders.every((order) => order.status === "draft")));
  const initialDraft = checkout?.orders.find((order) => order.id === orderId);
  const amount = (input: string) => {
    const cents = input.trim() ? parseAmountCents(input) : 0;
    return isCheckoutCents(cents) ? cents : null;
  };
  const formattedAmount = (cents: number) => new Intl.NumberFormat("fr-FR", { style: "currency", currency: checkout?.currency ?? "EUR" }).format(cents / 100);

  async function loadCheckout() {
    setError(null);
    setCheckout(null);
    setAllocation(null);
    setConfirmingDetach(false);
    setPhase("loading");
    try {
      const current = await checkoutResponse<PurchaseOrderCheckout>(path, { cache: "no-store" });
      setCheckout(current);
      setSelection(current.grouped ? current.orders.filter((order) => order.status === "draft").map((order) => order.id) : [current.initial_id]);
      setBases(Object.fromEntries(current.orders.filter((order) => order.checkout_article_total_cents !== null)
        .map((order) => [order.id, formatDecimalInput(order.checkout_article_total_cents! / 100)])));
      setShipping(current.shipping_cents ? formatDecimalInput(current.shipping_cents / 100) : "");
      setDiscount(current.discount_cents ? formatDecimalInput(current.discount_cents / 100) : "");
    } catch (reason) {
      setError(userErrorMessage(reason, "Impossible de charger le panier."));
    } finally {
      setPhase(null);
    }
  }

  async function loadSelection(ids: string[], offset?: number) {
    setError(null);
    setPhase("loading");
    try {
      const query = new URLSearchParams({ orders: ids.join(",") });
      if (offset !== undefined) query.set("offset", String(offset));
      const current = await checkoutResponse<PurchaseOrderCheckout>(`${path}?${query}`, { cache: "no-store" });
      setCheckout((previous) => {
        if (!previous || current.grouped) return current;
        const byId = new Map(previous.orders.map((order) => [order.id, order]));
        current.orders.forEach((order) => {
          if (order.article_total_cents !== null || !byId.has(order.id)) byId.set(order.id, order);
        });
        return { ...current, orders: [...byId.values()], next_offset: offset === undefined ? previous.next_offset : current.next_offset };
      });
      setSelection(ids.filter((id) => current.orders.some((order) => order.id === id && order.article_total_cents !== null)));
    } catch (reason) {
      setError(userErrorMessage(reason, "Impossible de charger la sélection."));
    } finally {
      setPhase(null);
    }
  }

  async function copyBasket() {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setFeedback("copied");
    } catch {
      setFeedback("failed");
    }
  }

  async function applyCharges() {
    const shippingCents = amount(shipping);
    const discountCents = amount(discount);
    if (shippingCents === null || discountCents === null) {
      setError("Saisissez des montants HT positifs, avec deux décimales au maximum.");
      return;
    }
    if (!checkout?.grouped && shippingCents === 0 && discountCents === 0) {
      setError("Saisissez le montant du port ou de la remise commune.");
      return;
    }
    const orders = selected.map(({ id, edit_revision }) => {
      const explicit = bases[id]?.trim();
      return { id, edit_revision, ...(explicit ? { article_total_cents: parseAmountCents(explicit) } : {}) };
    });
    if (orders.some((order) => order.article_total_cents !== undefined &&
      (order.article_total_cents === null || !Number.isSafeInteger(order.article_total_cents) || order.article_total_cents < 0))) {
      setError("Saisissez les montants articles HT avec deux décimales au maximum.");
      return;
    }
    setPhase("applying");
    setError(null);
    try {
      const data = await checkoutResponse<{ orders: Allocation }>(path, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orders,
          shipping_cents: shippingCents, discount_cents: discountCents,
        }),
      });
      setAllocation(data.orders);
      const grouped = shippingCents > 0 || discountCents > 0;
      setCheckout(checkout && {
        ...checkout, grouped, shipping_cents: shippingCents, discount_cents: discountCents,
        orders: (grouped ? selected : checkout.orders).map((order) => ({ ...order,
          edit_revision: data.orders.find((updated) => updated.id === order.id)?.edit_revision ?? order.edit_revision,
        })),
      });
      router.refresh();
    } catch (reason) {
      setError(userErrorMessage(reason, "Impossible de répartir les frais."));
    } finally {
      setPhase(null);
    }
  }

  async function detachDraft() {
    if (!initialDraft) return;
    setPhase("applying");
    setError(null);
    try {
      await checkoutResponse(path, { method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ edit_revision: initialDraft.edit_revision }) });
      router.refresh();
      await loadCheckout();
    } catch (reason) {
      setError(userErrorMessage(reason, "Impossible de retirer le bon."));
      setPhase(null);
    }
  }

  return (
    <>
    {children(() => { setFeedback(null); setOpen(true); void loadCheckout(); })}
    <Dialog open={open} onOpenChange={(next) => { setFeedback(null); setOpen(next); }}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Panier en ligne</DialogTitle>
          <DialogDescription>Copiez la liste, puis collez-la sur le site {checkout?.supplier ? `de ${checkout.supplier}` : "du fournisseur"}.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 overflow-y-auto">
          {phase === "loading" ? <p role="status">Chargement du panier…</p> : null}
          {error ? <Alert variant="danger">{error}</Alert> : null}
          {checkout?.orders && checkout.orders.length > 1 ? (
            <fieldset className="space-y-2">
              <legend className="font-medium">Bons à inclure</legend>
              {checkout.orders.map((order) => {
                const included = order.status === "draft" && selection.includes(order.id);
                const projectSelected = selected.some((other) => other.project_id === order.project_id);
                return (
                  <label key={order.id} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={included} disabled={checkout.grouped || order.status !== "draft" || order.id === orderId || phase !== null ||
                      !included && (projectSelected || selected.length >= checkoutOrderLimit)}
                      onChange={() => {
                        if (included) setSelection((ids) => ids.filter((id) => id !== order.id));
                        else void loadSelection([...selection, order.id]);
                        setAllocation(null);
                      }} />
                    {order.project_name} · {order.reference}
                    {order.article_total_cents !== null ? ` · ${formattedAmount(order.article_total_cents)} HT` : ""}
                    {order.status !== "draft" ? <span className="text-muted-foreground"> · hors panier</span> : null}
                  </label>
                );
              })}
              {checkout.next_offset !== null ? (
                <Button type="button" variant="outline" disabled={phase !== null}
                  onClick={() => void loadSelection(selection, checkout.next_offset ?? undefined)}>Afficher d’autres bons</Button>
              ) : null}
            </fieldset>
          ) : null}
          {text ? (
            <div className="space-y-2">
              {lists.some((list) => list.rounded) ? (
                <Alert variant="warning">
                  <ul>{lists.flatMap((list) => list.roundings.map((line, index) => (
                    <li key={`${list.order.id}-${index}`}>{list.order.reference} · {line.article} · demandé {line.requested} · panier {line.ordered}</li>
                  )))}</ul>
                </Alert>
              ) : null}
              <Textarea readOnly aria-label="Liste du panier" value={text} rows={7} onFocus={(event) => event.target.select()} />
              {feedback === "copied" ? <p role="status" className="text-sm">Panier copié.</p> : null}
              {feedback === "failed" ? <Alert variant="danger">Sélectionnez le texte pour le copier manuellement.</Alert> : null}
            </div>
          ) : null}
          {canEditCharges ? (
            <fieldset className="space-y-2">
              <legend className="font-medium">Port et remise communs</legend>
              <p className="text-sm text-muted-foreground">Réparti au prorata du montant HT de chaque bon. Corrigez les montants si le fournisseur a changé ses prix.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {selected.map((order) => (
                  <label key={order.id} className="space-y-1 text-sm">
                    Articles HT · {order.reference}
                    <Input inputMode="decimal" value={bases[order.id] ?? ""} placeholder={formatDecimalInput((order.article_total_cents ?? 0) / 100)}
                      disabled={phase !== null} onChange={(event) => {
                        const value = event.target.value;
                        setBases((current) => ({ ...current, [order.id]: value }));
                      }} />
                  </label>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-4">
                <label className="space-y-1 text-sm">Port HT<Input inputMode="decimal" value={shipping} disabled={phase !== null} onChange={(event) => setShipping(event.target.value)} /></label>
                <label className="space-y-1 text-sm">Remise HT<Input inputMode="decimal" value={discount} disabled={phase !== null} onChange={(event) => setDiscount(event.target.value)} /></label>
              </div>
              <Button type="button" variant="outline" onClick={applyCharges} disabled={phase !== null}>Répartir sur les bons</Button>
            </fieldset>
          ) : null}
          {checkout?.grouped && !canEditCharges ? (
            <p className="text-sm">
              {checkout.complete_group ? "Répartition existante" : "Sous-total des bons accessibles"} · port {formattedAmount(checkout.shipping_cents)} · remise {formattedAmount(checkout.discount_cents)}
            </p>
          ) : null}
          {checkout?.grouped && initialDraft ? (
            confirmingDetach ? (
              <div className="space-y-2">
                <p className="text-sm">Les frais communs de ce brouillon seront retirés.</p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" type="button" disabled={phase !== null} onClick={() => setConfirmingDetach(false)}>Annuler</Button>
                  <Button variant="danger" type="button" disabled={phase !== null} onClick={detachDraft}>Confirmer le retrait</Button>
                </div>
              </div>
            ) : <Button type="button" variant="outline" disabled={phase !== null} onClick={() => setConfirmingDetach(true)}>Retirer ce bon de la répartition</Button>
          ) : null}
          {allocation ? (
            <div className="space-y-2">
              <p role="status">Répartition enregistrée.</p>
              <ul className="text-sm">
                {allocation.map((share) => <li key={share.id}>{selected.find((order) => order.id === share.id)?.reference} · port {formattedAmount(share.shipping_cents)} · remise {formattedAmount(share.discount_cents)} · total actuel {formattedAmount(share.total_ht_cents)} HT
                  {share.pending_discount_cents > 0 ? <span> · remise imputée à la confirmation</span> : null}
                </li>)}
              </ul>
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" onClick={copyBasket} disabled={!text || phase === "loading"}>Copier le panier</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  );
}
