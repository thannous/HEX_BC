import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { badRequest, conflict, forbidden, internalError, mapSupabaseError, notFound, unprocessableEntity } from "@/lib/http/api-response";
import { checkoutDiscoveryPageSize, sharedCheckoutChargesSchema, shareCheckoutChargesSchema, type PurchaseOrderCheckout } from "@/lib/purchase-orders/checkout-contracts";
import { readOnlineBasketArticles } from "@/lib/purchase-orders/online-basket-server";
import { readAllRowsInChunks } from "@/lib/supabase/read-all";
import type { z } from "zod";

const COLUMNS = "id, tenant_id, reference, supplier_id, project_id, currency, edit_revision, status, checkout_group_id, checkout_article_total_cents, checkout_pending_discount_cents, estimate_projects!purchase_orders_project_id_fkey(name), suppliers!purchase_orders_supplier_id_fkey(name)";

export async function readPurchaseOrderCheckout(id: string, selectedIds: readonly string[], offset: number): Promise<PurchaseOrderCheckout> {
  const { supabase, tenantId, tenantRole } = await getAuthenticatedTenantContext();
  if (tenantRole !== "admin" && tenantRole !== "engineer") throw forbidden("Accès au panier d’achat refusé.");
  const { data: anchor, error } = await supabase.from("purchase_orders").select(COLUMNS)
    .eq("tenant_id", tenantId).eq("id", id).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de charger le bon de commande.");
  if (!anchor?.project_id || anchor.status !== "draft") throw notFound("Brouillon de bon de commande introuvable.");

  const related = () => supabase.from("purchase_orders").select(COLUMNS).eq("tenant_id", tenantId)
    .eq("supplier_id", anchor.supplier_id).eq("currency", anchor.currency).not("project_id", "is", null).neq("id", anchor.id);
  const candidates = () => related().eq("status", "draft").is("checkout_group_id", null).neq("project_id", anchor.project_id);
  const requested = [...new Set(selectedIds.filter((orderId) => orderId !== anchor.id))];
  const [{ data: others, error: relatedError }, selectedRead, group] = await Promise.all([
    anchor.checkout_group_id
      ? related().eq("checkout_group_id", anchor.checkout_group_id).order("reference").order("id")
      : candidates().order("reference").order("id").range(offset, offset + checkoutDiscoveryPageSize),
    !anchor.checkout_group_id && requested.length ? candidates().in("id", requested) : null,
    anchor.checkout_group_id ? supabase.rpc("read_purchase_order_checkout_complete", { p_order_id: id }) : null,
  ]);
  if (relatedError || selectedRead?.error) {
    throw mapSupabaseError(relatedError ?? selectedRead!.error!, "Impossible de charger les autres bons de ce fournisseur.");
  }
  if (group?.error) throw mapSupabaseError(group.error, "Impossible de vérifier l’accès à la répartition.");
  const page = anchor.checkout_group_id ? (others ?? []) : (others ?? []).slice(0, checkoutDiscoveryPageSize);
  const byId = new Map([anchor, ...page, ...(selectedRead?.data ?? [])].map((order) => [order.id, order]));
  const details = anchor.checkout_group_id ? [...byId.keys()] : [anchor.id, ...(selectedRead?.data ?? []).map((order) => order.id)];
  const detailIds = new Set(details);
  const lines = await readAllRowsInChunks(details, (chunk) => supabase.from("purchase_order_items")
    .select("id, purchase_order_id, product_id, designation, reference, quantity, unit, position, line_kind, line_total_ht_cents, checkout_group_id", { count: "exact" })
    .eq("tenant_id", tenantId).in("purchase_order_id", chunk));
  if (lines.error) throw mapSupabaseError(lines.error, "Impossible de lire les articles de ces bons de commande.");
  const items = (lines.data ?? []).sort((left, right) => left.position - right.position);
  const articles = items.filter((item) => item.line_kind === "article");
  const basketArticles = await readOnlineBasketArticles(supabase, anchor, articles);
  if (!basketArticles) throw internalError("Impossible de récupérer les liens et les conditionnements du panier.");
  const basketByOrder = new Map<string, typeof basketArticles>();
  const grossByOrder = new Map<string, number>();
  articles.forEach((article, index) => {
    const basket = basketByOrder.get(article.purchase_order_id) ?? [];
    basket.push(basketArticles[index]);
    basketByOrder.set(article.purchase_order_id, basket);
    grossByOrder.set(article.purchase_order_id, (grossByOrder.get(article.purchase_order_id) ?? 0) + article.line_total_ht_cents);
  });
  const shared = items.filter((item) => item.checkout_group_id !== null);
  return {
    initial_id: id, supplier: anchor.suppliers?.name ?? "Fournisseur", currency: anchor.currency,
    grouped: anchor.checkout_group_id !== null,
    complete_group: group?.data ?? true,
    next_offset: !anchor.checkout_group_id && (others?.length ?? 0) > checkoutDiscoveryPageSize
      ? offset + checkoutDiscoveryPageSize : null,
    shipping_cents: shared.filter((item) => item.line_kind === "shipping").reduce((sum, item) => sum + item.line_total_ht_cents, 0),
    discount_cents: shared.filter((item) => item.line_kind === "discount").reduce((sum, item) => sum - item.line_total_ht_cents, 0)
      + [...byId.values()].reduce((sum, order) => sum + order.checkout_pending_discount_cents, 0),
    orders: [...byId.values()].flatMap((order) => order.project_id ? [{
      id: order.id, edit_revision: order.edit_revision, reference: order.reference, project_id: order.project_id,
      project_name: order.estimate_projects?.name ?? "Affaire", status: order.status,
      article_total_cents: detailIds.has(order.id) ? grossByOrder.get(order.id) ?? 0 : null,
      checkout_article_total_cents: order.checkout_article_total_cents,
      articles: basketByOrder.get(order.id) ?? [],
    }] : []),
  };
}

export async function sharePurchaseOrderCheckoutCharges(input: z.infer<typeof shareCheckoutChargesSchema>) {
  const { supabase } = await getAuthenticatedTenantContext();
  const { data, error } = await supabase.rpc("share_purchase_order_checkout_charges", {
    p_orders: input.orders, p_shipping_cents: input.shipping_cents, p_discount_cents: input.discount_cents,
  });
  if (error) {
    switch (error.message) {
      case "PURCHASE_ORDER_CHECKOUT_INVALID":
        throw badRequest("Choisissez un bon brouillon par affaire, avec le même fournisseur et la même devise.", undefined, error.message);
      case "PURCHASE_ORDER_CHECKOUT_STALE":
        throw conflict("Un bon a changé. Rechargez le panier avant de recommencer.", undefined, error.message);
      case "PURCHASE_ORDER_CHECKOUT_GROUPED":
        throw conflict("Sélectionnez tous les bons de la répartition existante.", undefined, error.message);
      case "PURCHASE_ORDER_CHECKOUT_HAS_CHARGES":
        throw conflict("Un bon contient déjà un port ou une remise de ce type. Vérifiez le devis fournisseur ou les frais saisis.", undefined, error.message);
      case "PURCHASE_ORDER_CHECKOUT_NO_COST":
        throw unprocessableEntity("Les articles de la sélection doivent avoir un montant HT pour répartir les frais.", undefined, error.message);
      case "PURCHASE_ORDER_CHECKOUT_NEGATIVE":
        throw unprocessableEntity("La remise laisse un bon avec un total négatif. Corrigez la remise commune.", undefined, error.message);
      default:
        throw mapSupabaseError(error, "Impossible de répartir les frais du panier.");
    }
  }
  const parsed = sharedCheckoutChargesSchema.safeParse(data);
  if (!parsed.success) throw internalError("Rechargez les bons pour vérifier la répartition enregistrée.");
  return parsed.data;
}

export async function detachPurchaseOrderCheckout(id: string, revision: number) {
  const { supabase } = await getAuthenticatedTenantContext();
  const { data, error } = await supabase.rpc("detach_purchase_order_checkout", {
    p_order_id: id, p_expected_revision: revision,
  });
  if (error?.message === "PURCHASE_ORDER_CHECKOUT_STALE") {
    throw conflict("Le bon a changé. Rechargez le panier avant de le retirer.", undefined, error.message);
  }
  if (error) throw mapSupabaseError(error, "Impossible de retirer le bon de la répartition.");
  return { detached: data === true };
}
