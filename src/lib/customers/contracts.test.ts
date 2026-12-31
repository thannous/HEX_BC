import { describe, expect, it } from "vitest";

import { customerContactLabel, customerContactName, customerContactReach, saveCustomerContactSchema } from "@/lib/customers/contracts";

const CONTACT = { firstName: "Léa", lastName: "Fictive", jobTitle: "Conductrice de travaux", phone: "01 00 00 00 01", email: "lea.fictive@example.test" };

describe("an interlocutor as the fiche shows it", () => {
  it("names the person, then their function, and how to reach them", () => {
    expect(customerContactName(CONTACT)).toBe("Léa Fictive");
    expect(customerContactLabel(CONTACT)).toBe("Léa Fictive, conductrice de travaux");
    expect(customerContactReach(CONTACT)).toBe("01 00 00 00 01 ou lea.fictive@example.test");
  });

  it("keeps acronyms and single phone numbers intact", () => {
    expect(customerContactLabel({ ...CONTACT, jobTitle: "Chargée d’affaires" })).toBe("Léa Fictive, chargée d'affaires");
    expect(customerContactLabel({ ...CONTACT, jobTitle: "DAF" })).toBe("Léa Fictive, DAF");
    expect(customerContactReach({ ...CONTACT, email: null })).toBe(CONTACT.phone);
  });

  it("says only what is filled in", () => {
    const bare = { firstName: null, lastName: "  Fictif ", jobTitle: " ", phone: null, email: "contact@example.test" };
    expect(customerContactName(bare)).toBe("Fictif");
    expect(customerContactLabel(bare)).toBe("Fictif");
    expect(customerContactReach(bare)).toBe("contact@example.test");
    expect(customerContactReach({ ...bare, email: null })).toBe("");
  });
});

describe("the checks of an interlocutor typed in the fiche", () => {
  const base = { customerId: "00000000-0000-4000-8000-000000000001", lastName: "Fictif" };

  it("asks for a name and a well-formed e-mail", () => {
    expect(saveCustomerContactSchema.safeParse({ ...base, lastName: "  " }).error?.issues[0]?.message).toBe("Le nom de l'interlocuteur est requis.");
    expect(saveCustomerContactSchema.safeParse({ ...base, email: "sans-arobase" }).error?.issues[0]?.message).toBe("Adresse e-mail invalide.");
    expect(saveCustomerContactSchema.safeParse({ ...base, phone: "0".repeat(41) }).error?.issues[0]?.message).toBe("Téléphone : 40 caractères au plus.");
  });
});
