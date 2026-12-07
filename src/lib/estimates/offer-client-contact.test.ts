import { describe, expect, it } from "vitest";

import {
  embeddedOfferClientContact,
  offerClientContactLines,
  offerClientContactOf,
  withOfferClientContact,
} from "@/lib/estimates/offer-client-contact";

// TI-768: the live interlocutor must equal what public.capture_estimate_offer_identity captures (the publication
// compares both). Same cases as supabase/tests/database/customer-records.test.sql § 5.
const NBSP = String.fromCharCode(0xa0);
const IDEOGRAPHIC_SPACE = String.fromCharCode(0x3000);
const LINE_SEPARATOR = String.fromCharCode(0x2028);

const project = { name: "Affaire fictive", reference: null, estimateReference: "HEX_FICTIF", clientName: "SCI Les Pins Fictive",
  siteAddress: null };

describe("the affaire's interlocutor in the offer (TI-768)", () => {
  it("names it « first last », every run of spaces made one, and keeps empty fields null", () => {
    expect(offerClientContactOf({ first_name: "Jean \t Marc", last_name: "Fictif", job_title: "Conducteur de travaux",
      phone: "06 00 00 00 01", email: null })).toEqual({ name: "Jean Marc Fictif", jobTitle: "Conducteur de travaux",
      phone: "06 00 00 00 01", email: null });
    expect(offerClientContactOf({ first_name: null, last_name: "Fictive", job_title: null, phone: null,
      email: "c.fictive@example.test" })).toEqual({ name: "Fictive", jobTitle: null, phone: null, email: "c.fictive@example.test" });
  });

  it("trims with the offer contract's whitespace class, as estimate_offer_trim does", () => {
    expect(offerClientContactOf({ first_name: `${NBSP}Camille${LINE_SEPARATOR}`, last_name: `Fictive${IDEOGRAPHIC_SPACE}`,
      job_title: `${NBSP} `, phone: " 06 ", email: "" })).toEqual({ name: "Camille Fictive", jobTitle: null, phone: "06", email: null });
  });

  it("gives no interlocutor without a row or with an empty name", () => {
    expect(offerClientContactOf(null)).toBeNull();
    expect(offerClientContactOf({ first_name: null, last_name: ` ${NBSP}`, job_title: "Gérant", phone: null, email: null })).toBeNull();
  });

  it("adds the key only when there is an interlocutor, never as undefined", () => {
    const without = withOfferClientContact(project, null);
    expect(Object.hasOwn(without, "clientContact")).toBe(false);
    expect(JSON.stringify(without)).toBe(JSON.stringify(project));
    const withContact = withOfferClientContact(project, embeddedOfferClientContact([{ first_name: "Jean", last_name: "Fictif",
      job_title: null, phone: null, email: null }]));
    expect(withContact).toEqual({ ...project, clientContact: { name: "Jean Fictif", jobTitle: null, phone: null, email: null } });
  });

  it("prints each line only when it is filled", () => {
    expect(offerClientContactLines({ name: "Jean Fictif", jobTitle: "Conducteur de travaux", phone: "06 00 00 00 01",
      email: "jean.fictif@example.test" })).toEqual(["À l'attention de Jean Fictif", "Conducteur de travaux", "Tél. 06 00 00 00 01",
      "jean.fictif@example.test"]);
    expect(offerClientContactLines({ name: "Jean Fictif", jobTitle: null, phone: null, email: null }))
      .toEqual(["À l'attention de Jean Fictif"]);
    expect(offerClientContactLines(undefined)).toEqual([]);
  });
});
