/** A copy on a manual order. Never written back to the affaire or site directory. */
export type ManualDelivery = { address: string; contactName: string; contactPhone: string };

export const emptyDelivery: ManualDelivery = { address: "", contactName: "", contactPhone: "" };
export const pickupDelivery: ManualDelivery = { ...emptyDelivery, address: "Retrait comptoir" };

export function manualDeliverySite(delivery: ManualDelivery) {
  return {
    name: "", project_code: null, postal_code: null, city: null,
    address: delivery.address, contact_name: delivery.contactName, contact_phone: delivery.contactPhone,
  };
}
