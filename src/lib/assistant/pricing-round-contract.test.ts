import { describe, expect, it } from "vitest";

import {
  PRICING_ROUND_FREE_PRICE_REFUSAL, pricingRoundChange, pricingRoundPrepareTool, saidDecimals, saidEuroCents, type SaidOffer,
} from "./pricing-round-contract";

const cheap: SaidOffer = {
  id: "11111111-1111-4111-8111-111111111111", supplierName: "Négoce Alpha", reference: "ALP-2040", linePriceCents: 8_400, applicable: true, cheapest: true,
};
const dear: SaidOffer = {
  id: "22222222-2222-4222-8222-222222222222", supplierName: "Comptoir Beta", reference: null, linePriceCents: 9_000, applicable: true, cheapest: false,
};
const expired: SaidOffer = { ...dear, id: "33333333-3333-4333-8333-333333333333", supplierName: "Gamma", applicable: false };
const offers = [cheap, dear, expired];
const offer = (id: string) => ({ changement: "retenir_offre" as const, offre: id });

describe("the numbers a request says", () => {
  it.each([
    ["mets le K FO à 1,15", [1.15]], ["k fo 1.2 sur la ligne 5.2.1", [1.2]], ["1 200,50 et 84", [1200.5, 84]], ["-5", []],
  ])("reads %j as %j", (text, numbers) => {
    expect(saidDecimals(text)).toEqual(numbers);
  });

  it.each([
    ["mets 90 euros", [9_000]], ["à 84,5 € HT", [8_450]], ["1 200 EUR", [120_000]], ["le K FO à 1,15", []],
  ])("reads the euros of %j as %j cents", (text, cents) => {
    expect(saidEuroCents(text)).toEqual(cents);
  });
});

describe("the change a request prepares", () => {
  it("takes no price field from the model: the input has none", () => {
    expect(pricingRoundPrepareTool.input.safeParse({ changement: "retenir_offre", offre: cheap.id, prix: 9_000 }).success).toBe(false);
  });

  it("prepares nothing on an offer the model made up", () => {
    expect(pricingRoundChange(offer("44444444-4444-4444-8444-444444444444"), offers, "retiens la moins chère"))
      .toEqual({ refusal: expect.stringContaining("n’est pas une offre lue") });
    expect(pricingRoundChange(offer(cheap.id), null, "retiens la moins chère")).toEqual({ refusal: expect.any(String) });
  });

  it("refuses a dictated price that no offer read carries", () => {
    expect(pricingRoundChange(offer(cheap.id), offers, "mets 90 euros")).toEqual({ refusal: expect.stringContaining("dicté") });
    expect(pricingRoundChange(offer(dear.id), offers, "mets 90 euros")).toEqual({ change: { type: "offer", offerId: dear.id } });
    expect(pricingRoundChange({ changement: "k_fo", kFo: 1.2 }, offers, "mets 90 € avec un K FO de 1,2"))
      .toEqual({ refusal: PRICING_ROUND_FREE_PRICE_REFUSAL });
  });

  it.each([
    ["by its supplier", "prends Négoce Alpha", cheap],
    ["by its reference", "l’offre alp-2040", cheap],
    ["as the cheapest", "retiens la moins chère", cheap],
    ["by its price read", "celle à 90 €", dear],
  ])("takes an offer named %s", (_how, question, chosen) => {
    expect(pricingRoundChange(offer(chosen.id), offers, question)).toEqual({ change: { type: "offer", offerId: chosen.id } });
  });

  it("takes no offer the member did not name, nor « the cheapest » when it is not", () => {
    expect(pricingRoundChange(offer(cheap.id), offers, "chiffre cette ligne")).toEqual({ refusal: expect.stringContaining("nommée") });
    expect(pricingRoundChange(offer(dear.id), offers, "retiens la moins chère")).toEqual({ refusal: expect.stringContaining("nommée") });
  });

  it("takes no offer that is not applicable", () => {
    expect(pricingRoundChange(offer(expired.id), offers, "prends Gamma")).toEqual({ refusal: expect.stringContaining("pas applicable") });
  });

  it("takes a K FO only as said", () => {
    expect(pricingRoundChange({ changement: "k_fo", kFo: 1.15 }, null, "passe le K FO à 1,15")).toEqual({ change: { type: "k_fo", kFo: 1.15 } });
    expect(pricingRoundChange({ changement: "k_fo", kFo: 1.2 }, null, "augmente un peu le K FO")).toEqual({ refusal: expect.stringContaining("dit") });
  });

  it("takes a status and its reason only as said, without a negation", () => {
    const status = { changement: "statut" as const, statut: "inclus" as const, motif: "compris_ailleurs" as const };
    expect(pricingRoundChange(status, null, "passe-la en inclus, c’est compris dans une autre ligne"))
      .toEqual({ change: { type: "status", status: "included", reason: "included_elsewhere" } });
    expect(pricingRoundChange(status, null, "passe-la en inclus")).toEqual({ change: { type: "status", status: "included", reason: null } });
    expect(pricingRoundChange(status, null, "elle n’est pas incluse")).toEqual({ refusal: expect.stringContaining("doit être dit") });
  });

  it("acts on WebMCP's input without a question, an offer still being one read", () => {
    expect(pricingRoundChange(offer(dear.id), offers)).toEqual({ change: { type: "offer", offerId: dear.id } });
    expect(pricingRoundChange({ changement: "statut", statut: "hors_lot", motif: "autre_lot" }, null))
      .toEqual({ change: { type: "status", status: "out_of_scope", reason: "other_trade" } });
  });
});
