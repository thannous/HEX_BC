import { describe, expect, it } from "vitest";

import {
  SUPPLIER_OFFER_VALIDITY_LABELS,
  SUPPLIER_OFFER_WATCH_DAYS,
  supplierOfferValidityEnd,
  supplierOfferValidityState,
} from "@/lib/catalogue/supplier-offer-validity";

/**
 * Failure modes guarded here (« État du tarif », TypeScript side of public.supplier_offer_validity_state):
 *  1. a boundary day (last day, six months after the start, start day) differs from the SQL rule and the reference
 *     price's `expired` rule, so a tariff read in the interface is judged otherwise than in the database;
 *  2. the 30-day « À surveiller » window starts one day early or late;
 *  3. a month without the start's day (31 August + 6 months) is computed otherwise than PostgreSQL.
 * The same cases as supabase/tests/database/supplier-offer-validity-state.test.sql.
 */

describe("supplier offer validity", () => {
  it("ends on valid_to or six months after valid_from, whichever comes first (1, 3)", () => {
    expect(supplierOfferValidityEnd("2026-06-09", "2026-12-09")).toBe("2026-12-09");
    expect(supplierOfferValidityEnd("2026-06-09", "2027-01-31")).toBe("2026-12-09");
    expect(supplierOfferValidityEnd("2026-08-31", "2027-12-31")).toBe("2027-02-28");
    expect(supplierOfferValidityEnd("not a day", "2027-12-31")).toBeNull();
  });

  it("states each boundary as the SQL rule does (1)", () => {
    expect(supplierOfferValidityState("2026-11-01", "2026-12-09", "2026-12-09")).toBe("watch");
    expect(supplierOfferValidityState("2026-11-01", "2026-12-08", "2026-12-09")).toBe("expired");
    expect(supplierOfferValidityState("2026-06-09", "2026-12-09", "2026-12-09")).toBe("watch");
    expect(supplierOfferValidityState("2026-06-08", "2026-12-08", "2026-12-09")).toBe("expired");
    expect(supplierOfferValidityState("2026-06-09", "2027-06-09", "2026-12-10")).toBe("expired");
    expect(supplierOfferValidityState("2026-12-10", "2027-01-10", "2026-12-09")).toBe("upcoming");
    expect(supplierOfferValidityState("2026-12-09", "2027-01-10", "2026-12-09")).toBe("current");
  });

  it("watches a tariff whose last day is less than 30 days away (2)", () => {
    expect(SUPPLIER_OFFER_WATCH_DAYS).toBe(30);
    expect(supplierOfferValidityState("2026-11-01", "2027-01-07", "2026-12-09")).toBe("watch");
    expect(supplierOfferValidityState("2026-11-01", "2027-01-08", "2026-12-09")).toBe("current");
    expect(supplierOfferValidityState("2026-11-01", "2027-01-09", "2026-12-09")).toBe("current");
  });

  it("names the states in French", () => {
    expect(SUPPLIER_OFFER_VALIDITY_LABELS).toEqual({
      current: "À jour",
      watch: "À surveiller",
      expired: "Expiré",
      upcoming: "À venir",
    });
  });
});
