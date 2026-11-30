"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ClipboardCopy } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatDecimalInput, parseAmountCents } from "@/lib/numeric-input/parsers";
import { checkoutCents, type PurchaseOrderCheckout, type sharedCheckoutChargesSchema } from "@/lib/purchase-orders/checkout-contracts";
import { prepareOnlineBasket } from "@/lib/purchase-orders/online-basket";
import type { z } from "zod";

type Allocation = z.infer<typeof sharedCheckoutChargesSchema>["orders"];

async function checkoutResponse<Data>(url: string, init?: RequestInit): Promise<Data> {
  const response = await fetch(url, init);
  const body = await response.json() as { data?: Data; error?: { message?: string } };
  if (!response.ok || !body.data) throw new Error(body.error?.message ?? "Impossible de charger le panier.");
  return body.data;
}

export function OnlineBasket({ orderId }: Readonly<{ orderId: string }>) {
  const router = useRouter();
  const path = `/api/purchase-orders/${orderId}/checkout`;
  const [checkout, setCheckout] = useState<PurchaseOrderCheckout | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [shipping, setShipping] = useState("");
  const [discount, setDiscount] = useState("");
  const [phase, setPhase] = useState<"loading" | "applying" | null>(null);
  const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);
  const [allocation, setAllocation] = useState<Allocation | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selected = checkout?.orders.filter((order) => selection.includes(order.id)) ?? [];
  const lists = selected.map((order) => ({ order, ...prepareOnlineBasket(order.articles) }));
  const text = lists.map((list) => lists.length > 1 ? `${list.order.project_name} · ${list.order.reference}\n${list.text}` : list.text).join("\n\n");
  const canEditCharges = selected.length >= 2 && selected.every((order) => order.status === "draft");
  const amount = (input: string) => checkoutCents.safeParse(input.trim() ? parseAmountCents(input) : 0);
  const formattedAmount = (cents: number) => new Intl.NumberFormat("fr-FR", { style: "currency", currency: checkout?.currency ?? "EUR" }).format(cents / 100);

  async function loadCheckout() {
    setError(null);
    setPhase("loading");
    try {
      const current = await checkoutResponse<PurchaseOrderCheckout>(path, { cache: "no-store" });
      setCheckout(current);
      setSelection(current.grouped ? current.orders.map((order) => order.id) : [current.initial_id]);
      setShipping(current.shipping_cents ? formatDecimalInput(current.shipping_cents / 100) : "");
      setDiscount(current.discount_cents ? formatDecimalInput(current.discount_cents / 100) : "");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Impossible de charger le panier.");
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
    if (!shippingCents.success || !discountCents.success) {
      setError("Saisissez des montants HT positifs, avec deux décimales au maximum.");
      return;
    }
    if (!checkout?.grouped && shippingCents.data === 0 && discountCents.data === 0) {
      setError("Saisissez le montant du port ou de la remise commune.");
      return;
    }
    setPhase("applying");
    setError(null);
    try {
      const data = await checkoutResponse<{ orders: Allocation }>(path, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orders: selected.map(({ id, edit_revision }) => ({ id, edit_revision })),
          shipping_cents: shippingCents.data, discount_cents: discountCents.data,
        }),
      });
      setAllocation(data.orders);
      setCheckout(checkout && {
        ...checkout, grouped: shippingCents.data > 0 || discountCents.data > 0,
        orders: checkout.orders.map((order) => ({ ...order,
          edit_revision: data.orders.find((updated) => updated.id === order.id)?.edit_revision ?? order.edit_revision,
        })),
      });
      router.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Impossible de répartir les frais.");
    } finally {
      setPhase(null);
    }
  }

  return (
    <Dialog onOpenChange={(open) => {
      setFeedback(null);
      if (open) { setAllocation(null); void loadCheckout(); }
    }}>
      <DialogTrigger render={<Button variant="outline" size="lg" />}>
        <ClipboardCopy aria-hidden="true" /> Panier en ligne
      </DialogTrigger>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Panier en ligne</DialogTitle>
          <DialogDescription>Copiez la liste pour {checkout?.supplier ?? "le fournisseur"}. Chaque affaire garde son bon de commande.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 overflow-y-auto">
          {phase === "loading" ? <p role="status">Chargement du panier…</p> : null}
          {error ? <Alert variant="danger">{error}</Alert> : null}
          {checkout?.orders && checkout.orders.length > 1 ? (
            <fieldset className="space-y-2">
              <legend className="font-medium">Bons à inclure</legend>
              {checkout.orders.map((order) => {
                const included = selection.includes(order.id);
                const projectSelected = selected.some((other) => other.project_id === order.project_id);
                return (
                  <label key={order.id} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={included} disabled={checkout.grouped || order.id === orderId || phase !== null || !included && projectSelected}
                      onChange={() => {
                        setSelection((ids) => included ? ids.filter((id) => id !== order.id) : [...ids, order.id]);
                        setAllocation(null);
                      }} />
                    {order.project_name} · {order.reference} · {formattedAmount(order.article_total_cents)} HT
                  </label>
                );
              })}
            </fieldset>
          ) : null}
          {text ? (
            <div className="space-y-2">
              {lists.some((list) => list.rounded) ? <Alert variant="warning">Les quantités du panier tiennent compte du conditionnement. Vérifiez le bon de commande avant sa confirmation.</Alert> : null}
              <Textarea readOnly aria-label="Liste du panier" value={text} rows={7} onFocus={(event) => event.target.select()} />
              {feedback === "copied" ? <p role="status" className="text-sm">Panier copié.</p> : null}
              {feedback === "failed" ? <Alert variant="danger">Sélectionnez le texte pour le copier manuellement.</Alert> : null}
            </div>
          ) : null}
          {canEditCharges ? (
            <fieldset className="space-y-2">
              <legend className="font-medium">Port et remise communs</legend>
              <p className="text-sm text-muted-foreground">Répartition au prorata du montant HT des articles de chaque bon.</p>
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1 text-sm">Port HT<Input inputMode="decimal" value={shipping} disabled={phase !== null} onChange={(event) => setShipping(event.target.value)} /></label>
                <label className="space-y-1 text-sm">Remise HT<Input inputMode="decimal" value={discount} disabled={phase !== null} onChange={(event) => setDiscount(event.target.value)} /></label>
              </div>
              <Button type="button" variant="outline" onClick={applyCharges} disabled={phase !== null}>Répartir sur les bons</Button>
            </fieldset>
          ) : null}
          {allocation ? (
            <div className="space-y-2">
              <p role="status">Répartition enregistrée.</p>
              <ul className="text-sm">
                {allocation.map((share) => <li key={share.id}>{selected.find((order) => order.id === share.id)?.reference} · port {formattedAmount(share.shipping_cents)} · remise {formattedAmount(share.discount_cents)} · total {formattedAmount(share.total_ht_cents)} HT</li>)}
              </ul>
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" onClick={copyBasket} disabled={!text || phase === "loading"}>Copier le panier</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
