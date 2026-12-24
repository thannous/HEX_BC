import { describe, expect, it } from "vitest";

import { orderRequestOrigin } from "@/lib/purchase-orders/order-lines";
import { orderNextStepTitle } from "@/lib/purchase-orders/next-step";

// TI-691 (owner's walkthrough of 14/11/2026): the order of an affaire says what comes next and leads back to its request.
describe("orderNextStepTitle", () => {
  it.each([
    ["draft", "Envoyer le bon au fournisseur"],
    ["sent", "Confirmer la commande"],
    ["confirmed", "Enregistrer la réception"],
    ["received", "Commande reçue"],
    ["canceled", "Bon annulé"],
  ] as const)("names the step of a %s order", (status, title) => {
    expect(orderNextStepTitle(status)).toBe(title);
  });

  it("asks for the internal validation first, on a draft only", () => {
    expect(orderNextStepTitle("draft", true)).toBe("Valider le bon en interne");
    expect(orderNextStepTitle("sent", true)).toBe("Confirmer la commande");
  });
});

describe("orderRequestOrigin", () => {
  const line = (requestId: string, requestedOn: string | null) => ({
    material_request_lines: { position: 1, request_id: requestId, material_requests: { project_id: "p", requested_on: requestedOn } },
  });

  it("leads to the one request, open on its orders, dated", () => {
    expect(orderRequestOrigin("p", [line("r1", "2026-11-14"), line("r1", "2026-11-14"), {}])).toEqual({
      href: "/dashboard/affaires/p/demandes-materiel/r1?etape=commande", label: "Demande du 14/11/2026",
    });
  });

  it("names an undated request, leads to the affaire's purchases for several, and nowhere without one", () => {
    expect(orderRequestOrigin("p", [line("r1", null)])?.label).toBe("Demande de matériel");
    expect(orderRequestOrigin("p", [line("r1", "2026-11-14"), line("r2", "2026-11-15")]))
      .toEqual({ href: "/dashboard/affaires/p/demandes-materiel", label: "Achats" });
    expect(orderRequestOrigin("p", [{}])).toBeNull();
  });
});
