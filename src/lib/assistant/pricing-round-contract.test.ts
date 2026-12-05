import { describe, expect, it } from "vitest";

import {
  PRICING_ROUND_FREE_PRICE_REFUSAL, pricingRoundChange, pricingRoundPrepareTool, saidEuroCents, type SaidOffer,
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

  // Review 1, finding 8: a K FO is a plain number said right next to « K FO » or « coefficient » (said-numbers.ts).
  it.each([
    ["Ligne 2 : K FO 1,35", 2], ["Pas 1,5 : mets le K FO à 1,35", 1.5], ["K FO 1,2 ou 1,3 ? je ne sais pas encore", 1.3],
    ["Les 3 robinets, K FO 1,2", 3], ["offre du 4 décembre, K FO 1,2", 4], ["passe à la ligne 2", 2],
    ["K FO 1,2 ou 1,3 ? je ne sais pas encore", 1.2], ["ne mets pas le K FO à 1,5", 1.5], ["mets le K FO de la ligne 2 à 1,35", 2],
  ])("takes no K FO from %j with %j", (question, kFo) => {
    expect(pricingRoundChange({ changement: "k_fo", kFo }, null, question)).toEqual({ refusal: expect.stringContaining("K FO") });
  });

  it.each([
    ["Ligne 2 : K FO 1,35", 1.35], ["passe le K FO à 1,15", 1.15], ["K FO : 1.2", 1.2], ["mets un coefficient de 1,35", 1.35],
    ["mets le K FO de la ligne 2 à 1,35", 1.35], ["Non, mets le K FO à 1,25", 1.25], ["kfo 1,4 sur cette ligne", 1.4],
  ])("takes the K FO said in %j", (question, kFo) => {
    expect(pricingRoundChange({ changement: "k_fo", kFo }, null, question)).toEqual({ change: { type: "k_fo", kFo } });
  });

  // Review 1, finding 9: the negations of said-numbers.ts (« n’ », « ne … plus », « nulle part ») deny a status, a
  // reason and an offer's name, reference or price.
  describe("with a negation", () => {
    const rexel: SaidOffer = { ...dear, id: "55555555-5555-4555-8555-555555555555", supplierName: "Rexel", reference: "RX-77", linePriceCents: 12_000 };
    const cedeo: SaidOffer = { ...cheap, id: "66666666-6666-4666-8666-666666666666", supplierName: "Cedeo", reference: "CED-100" };
    const pair = [rexel, cedeo];

    it.each([
      ["Ne retiens surtout pas Rexel, prends Cedeo", rexel], ["pas l’offre à 120 euros, celle de Cedeo", rexel],
      ["ne prends pas la moins chère", cedeo], ["N’oublie pas : surtout pas RX-77, Cedeo", rexel],
    ])("takes no offer denied in %j", (question, chosen) => {
      expect(pricingRoundChange(offer(chosen.id), pair, question)).toEqual({ refusal: expect.any(String) });
    });

    it.each([
      ["Ne retiens surtout pas Rexel, prends Cedeo"], ["pas l’offre à 120 euros, celle de Cedeo"], ["n’oublie pas de retenir Cedeo"],
    ])("takes the offer said beside a denied one in %j", (question) => {
      expect(pricingRoundChange(offer(cedeo.id), pair, question)).toEqual({ change: { type: "offer", offerId: cedeo.id } });
    });

    it.each([
      ["Cette ligne n’est plus incluse, elle n’est plus comprise ailleurs", "inclus", "compris_ailleurs"],
      ["Elle n’est incluse nulle part", "inclus", null], ["ce n’est pas pour mémoire", "pour_memoire", null],
    ] as const)("takes no status denied in %j", (question, statut, motif) => {
      expect(pricingRoundChange({ changement: "statut", statut, ...(motif ? { motif } : {}) }, null, question))
        .toEqual({ refusal: expect.stringContaining("doit être dit") });
    });

    it("takes no reason denied, and keeps the status said", () => {
      expect(pricingRoundChange({ changement: "statut", statut: "inclus", motif: "compris_ailleurs" }, null, "Passe-la en inclus, ce n’est pas compris ailleurs"))
        .toEqual({ change: { type: "status", status: "included", reason: null } });
      expect(pricingRoundChange({ changement: "statut", statut: "inclus", motif: "compris_ailleurs" }, null, "Non, passe-la en inclus : c’est compris ailleurs"))
        .toEqual({ change: { type: "status", status: "included", reason: "included_elsewhere" } });
    });
  });

  // Review 1, finding 10: a supplier or a reference is named by whole words, and names one offer of the line only.
  describe("by its supplier or reference", () => {
    const cedeo: SaidOffer = { ...cheap, id: "77777777-7777-4777-8777-777777777777", supplierName: "Cedeo", reference: "CED-100" };
    const lot: SaidOffer = { ...dear, id: "88888888-8888-4888-8888-888888888888", supplierName: "Lot", reference: "R-77" };
    const off: SaidOffer = { ...dear, id: "99999999-9999-4999-8999-999999999999", supplierName: "Rexel", reference: "OFF", linePriceCents: 9_500 };
    const cedeoDear: SaidOffer = { ...dear, id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", supplierName: "Cedeo", reference: "CED-200", linePriceCents: 9_900 };
    const pointP: SaidOffer = { ...dear, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", supplierName: "Point P", reference: "PP-1", linePriceCents: 9_700 };
    const lines = [cedeo, lot, off, pointP];

    it.each([
      ["Retiens l’offre de Cedeo pour ce lot", lot], ["Retiens l’offre de Cedeo", off], ["Retiens l’offre de Cedeo pour ce lot", cedeo],
      ["Mets le point sur cette ligne", pointP], ["Retiens Lotus", lot], ["prends CED-1000", cedeo],
    ])("names no single offer in %j with %s", (question, chosen) => {
      expect(pricingRoundChange(offer(chosen.id), lines, question)).toEqual({ refusal: expect.any(String) });
    });

    it.each([
      ["Retiens Point P", pointP], ["prends l’offre ced-100", cedeo], ["Retiens l’offre Lot", lot], ["la référence OFF", off],
    ])("names one offer in %j", (question, chosen) => {
      expect(pricingRoundChange(offer(chosen.id), lines, question)).toEqual({ change: { type: "offer", offerId: chosen.id } });
    });

    it("asks for the price or the reference when the supplier has two offers on the line", () => {
      const both = [cedeo, cedeoDear];
      expect(pricingRoundChange(offer(cedeoDear.id), both, "Retiens Cedeo")).toEqual({ refusal: expect.stringMatching(/prix|référence/) });
      expect(pricingRoundChange(offer(cedeoDear.id), both, "Retiens Cedeo à 99 euros")).toEqual({ change: { type: "offer", offerId: cedeoDear.id } });
      expect(pricingRoundChange(offer(cedeoDear.id), both, "Retiens Cedeo, CED-200")).toEqual({ change: { type: "offer", offerId: cedeoDear.id } });
    });
  });

  it("acts on WebMCP's input without a question, an offer still being one read", () => {
    expect(pricingRoundChange(offer(dear.id), offers)).toEqual({ change: { type: "offer", offerId: dear.id } });
    expect(pricingRoundChange({ changement: "statut", statut: "hors_lot", motif: "autre_lot" }, null))
      .toEqual({ change: { type: "status", status: "out_of_scope", reason: "other_trade" } });
  });
});
