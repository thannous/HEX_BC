import { describe, expect, it } from "vitest";

import { orderPartiesOutsideCompany, type OrderCompanyRead } from "./order-company";

const COMPANY = "c6210000-0000-4000-8000-000000000101";
const OTHER = "c6210000-0000-4000-8000-000000000102";

const order: OrderCompanyRead = {
  tenant_id: COMPANY,
  supplier_id: "c6210000-0000-4000-8000-000000000301",
  delivery_site_id: "c6210000-0000-4000-8000-000000000801",
  suppliers: { tenant_id: COMPANY },
  delivery_sites: { tenant_id: COMPANY },
  estimate_projects: { tenant_id: COMPANY },
};

describe("orderPartiesOutsideCompany", () => {
  it("accepts an order whose supplier, site and affaire are its company's", () => {
    expect(orderPartiesOutsideCompany(order)).toEqual([]);
    expect(orderPartiesOutsideCompany({ ...order, delivery_site_id: null, delivery_sites: null, estimate_projects: null }))
      .toEqual([]);
  });

  it("names a supplier, a site or an affaire of another company", () => {
    expect(orderPartiesOutsideCompany({
      ...order,
      suppliers: { tenant_id: OTHER },
      delivery_sites: { tenant_id: OTHER },
      estimate_projects: { tenant_id: OTHER },
    })).toEqual(["supplier", "delivery_site", "affaire"]);
  });

  it("takes a named supplier or site the member cannot read for another company's", () => {
    expect(orderPartiesOutsideCompany({ ...order, suppliers: null, delivery_sites: null }))
      .toEqual(["supplier", "delivery_site"]);
  });

  it("does not take an affaire the member cannot read for another company's", () => {
    expect(orderPartiesOutsideCompany({ ...order, estimate_projects: null })).toEqual([]);
  });
});
