import { createSupabaseBrowserClient } from "@/lib/supabase/client";

export type DeliverySiteOption = {
  id: string;
  name: string;
  projectCode: string | null;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  contactName: string | null;
  contactPhone: string | null;
  updatedAt: string;
};

export function formatSiteLabel(site: DeliverySiteOption) {
  return site.projectCode ? `${site.projectCode} - ${site.name}` : site.name;
}

/**
 * The sites a draft may name: the active company's. create_estimate_purchase_order_drafts writes the orders in the
 * active company and refuses another company's site; its preparation (private.estimate_purchase_access) refuses an
 * affaire of any other company, so the picker only shows for an affaire of the active company. Row policies show a
 * member of several companies the sites of all of them (#620).
 */
export async function fetchDeliverySites(tenantId: string): Promise<DeliverySiteOption[]> {
  const supabase = createSupabaseBrowserClient();
  const { data, error } = await supabase
    .from("delivery_sites")
    .select(
      "id, name, project_code, address, postal_code, city, contact_name, contact_phone, updated_at",
    )
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .order("name", { ascending: true });

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []).map((site) => ({
    id: site.id,
    name: site.name,
    projectCode: site.project_code ?? null,
    address: site.address ?? null,
    postalCode: site.postal_code ?? null,
    city: site.city ?? null,
    contactName: site.contact_name ?? null,
    contactPhone: site.contact_phone ?? null,
    updatedAt: site.updated_at,
  }));
}
