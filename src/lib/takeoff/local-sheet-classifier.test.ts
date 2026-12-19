import { describe, expect, it } from "vitest";
import { classifyLocalSheet } from "./local-sheet-classifier";

const page = { fileName: "Dossier.pdf", pageCount: 6 };

describe("local sheet suggestions", () => {
  it.each([
    ["PLAN PLB — Réseaux EF / ECS", "reseau", "Plomberie", ["Alimentation en eau"]],
    ["Plan de masse – réseaux EU / EV", "reseau", "Plomberie", ["Évacuation des eaux"]],
    ["TOITURE – descentes EP", "reseau", "Plomberie", ["Évacuation des eaux"]],
    ["Synoptique d’eau chaude sanitaire", "schema", "Plomberie", ["Alimentation en eau"]],
    ["Plan C.V.C. – soufflage", "reseau", "CVC", ["Ventilation"]],
    ["Schéma de principe chauffage", "schema", "CVC", ["Chauffage"]],
    ["Plan de liaisons frigorifiques", "reseau", "CVC", ["Climatisation"]],
    ["Plan électriQue – CFO / CFA", "reseau", "Électricité", ["Courants forts", "Courants faibles"]],
    ["Plan C.F.A. - VDI", "reseau", "Électricité", ["Courants faibles"]],
    ["Plan d'implantation BAES", "reseau", "Électricité", ["Éclairage"]],
    ["Schéma SSI", "schema", "Sécurité incendie", []],
    ["Plan S.S.I. - détection incendie", "reseau", "Sécurité incendie", ["Détection et alarme"]],
    ["Plan des réseaux sprinkleurs et RIA", "reseau", "Sécurité incendie", ["Extinction"]],
    ["Synoptique de désenfumage", "schema", "Sécurité incendie", ["Désenfumage"]],
    ["Implantation des chemins de câbles", "reseau", "Électricité", []],
    ["Plans d’architecture — RDC", "architecture", "Architecture", []],
    ["Détail de coffrage", "detail", "Structure", []],
    ["Plan des réseaux divers – VRD", "reseau", "VRD", []],
  ] as const)("reads the title %s", (titleBlock, type, trade, specialties) => {
    expect(classifyLocalSheet({ ...page, titleBlock, text: titleBlock })).toEqual({
      type, trades: [trade], basis: "title", uncertain: false, ...(specialties.length && { specialties }),
    });
  });

  it.each([
    ["Façade nord", "facade"], ["Plan de masse", "masse"], ["Plan de toiture", "toiture"],
    ["COUPE A-A", "coupe"], ["Détail de raccordement", "detail"], ["Notice technique", "piece_ecrite"],
  ])("suggests the page type without a selection decision for %s", (text, type) => {
    expect(classifyLocalSheet({ ...page, text })).toEqual({ type, trades: [], basis: "text", uncertain: true });
  });

  it("distinguishes the plan title from consultants and references in a dense cartouche", () => {
    const titleBlock = "BET structure – BET façade – PLAN DE RÉSEAU PLB";
    expect(classifyLocalSheet({ ...page, titleBlock, text: titleBlock + " coupe B" }))
      .toEqual({ type: "reseau", trades: ["Plomberie"], uncertain: true, basis: "title", reviewReason: "Vue ambiguë" });
    expect(classifyLocalSheet({ ...page, titleBlock, text: "Légende CVC, CFO-CFA, PLB" }))
      .toMatchObject({ trades: ["Plomberie"], uncertain: true });
    expect(classifyLocalSheet({ ...page, titleBlock: "Plan de toiture", text: "CFA" }))
      .toMatchObject({ type: "toiture", trades: [], uncertain: true });
    expect(classifyLocalSheet({ ...page, text: "PLAN HYDRAULIQUE NIVEAU 1 · Détail A" }))
      .toMatchObject({ type: "reseau", uncertain: true });
    expect(classifyLocalSheet({ ...page, text: "PLAN DE NIVEAU RDC" }))
      .toMatchObject({ type: "architecture", uncertain: true });
  });

  it("keeps a conflicting title and text visible for review", () => {
    expect(classifyLocalSheet({ ...page, titleBlock: "Schéma de ventilation", text: "PLAN PLOMBERIE" }))
      .toEqual({ type: "schema", trades: ["CVC", "Plomberie"], uncertain: true, basis: "title",
        specialties: ["Ventilation"], reviewReason: "Indices contradictoires" });
    expect(classifyLocalSheet({ ...page, titleBlock: "Plan CVC", text: "COUPE B-B" }))
      .toMatchObject({ type: "reseau", uncertain: true });
  });

  it("recognizes multiple trades, views and mixed sheets even with matching labels", () => {
    expect(classifyLocalSheet({ ...page, text: "PLAN PLOMBERIE_CVC / Chauffage CVC" }))
      .toEqual({ type: "reseau", trades: ["Plomberie", "CVC"], uncertain: true, basis: "text",
        specialties: ["Chauffage"], reviewReason: "Plusieurs lots repérés" });
    for (const text of ["Plan et coupes CVC", "Synoptique et détails CVC", "Plan de synthèse CVC"]) {
      expect(classifyLocalSheet({ ...page, text }).uncertain).toBe(true);
    }
  });

  it("uses only fixed, relevant clues and defers conflicts to the reader", () => {
    const titleBlock = "Coordination conseil sécurité incendie · Plan de réseau PLB";
    expect(classifyLocalSheet({ ...page, titleBlock, text: "Confidentiel 57 — ECS, EU / EV, légende CFO et VMC" }))
      .toEqual({ type: "reseau", trades: ["Plomberie"], basis: "title", uncertain: true,
        specialties: ["Alimentation en eau", "Évacuation des eaux"], reviewReason: "Autres lots dans le texte" });
    expect(classifyLocalSheet({ ...page, titleBlock: "Plan CFO", text: "Plan CFA" }))
      .toMatchObject({ trades: ["Électricité"], specialties: ["Courants forts"], uncertain: true, reviewReason: "Indices contradictoires" });
    expect(classifyLocalSheet({ ...page, text: "Local TGBT, chaufferie, coordinateur SSI, BET sécurité incendie" }))
      .toEqual({ type: null, trades: [], basis: "none", uncertain: true });
    expect(classifyLocalSheet({ pageCount: 1, fileName: "PLAN_RIA.pdf" }))
      .toMatchObject({ trades: ["Sécurité incendie"], specialties: ["Extinction"], uncertain: true, basis: "filename" });
  });

  it("checks a single file name against the specialty read on the page even with no specific title", () => {
    expect(classifyLocalSheet({ pageCount: 1, fileName: "Plan CFO.pdf", text: "Plan CFA" }))
      .toMatchObject({ specialties: ["Courants faibles"], uncertain: true, reviewReason: "Indices contradictoires" });
    expect(classifyLocalSheet({ pageCount: 1, fileName: "Plan chauffage.pdf", titleBlock: "Plan CVC", text: "Plan ventilation" }))
      .toMatchObject({ specialties: ["Ventilation"], uncertain: true, reviewReason: "Indices contradictoires" });
  });

  it("uses only the page inside a multi-page PDF and treats a single file name as a weak hint", () => {
    const fileName = "PLAN-CVC_02.PDF";
    expect(classifyLocalSheet({ ...page, fileName, text: "Plan plomberie" }))
      .toEqual({ type: "reseau", trades: ["Plomberie"], uncertain: false, basis: "text" });
    expect(classifyLocalSheet({ ...page, fileName, text: "" }))
      .toEqual({ type: null, trades: [], uncertain: true, basis: "none" });
    expect(classifyLocalSheet({ fileName, pageCount: 1 }))
      .toEqual({ type: "reseau", trades: ["CVC"], uncertain: true, basis: "filename" });
    expect(classifyLocalSheet({ fileName, pageCount: 1, titleBlock: "Plan plomberie" }))
      .toMatchObject({ trades: ["Plomberie"], uncertain: true, basis: "title" });
  });

  it("avoids guessing from a room, company field, abbreviation in prose or reference", () => {
    for (const text of ["WC PMR – sanitaires", "Architecte : J. Exemple", "ép. 12 mm", "a eu lieu", "XCVC2 RPLB12 PCFO3", ""]) {
      expect(classifyLocalSheet({ ...page, text })).toEqual({ type: null, trades: [], basis: "none", uncertain: true });
    }
    expect(classifyLocalSheet({ ...page, text: "Plan de chauffage — coupe-feu" })).toMatchObject({ type: "reseau", uncertain: false });
  });

  it("treats partial input and clipped excerpts as uncertain and ignores data beyond the bounds", () => {
    const text = "PLAN CVC";
    expect(classifyLocalSheet({ ...page, text, incomplete: true })).toMatchObject({ uncertain: true });
    expect(classifyLocalSheet({ ...page, text: text.padEnd(12_000) + "PLOMBERIE" }))
      .toEqual({ type: "reseau", trades: ["CVC"], basis: "text", uncertain: true, reviewReason: "Lecture partielle" });
    expect(classifyLocalSheet({ ...page, titleBlock: text.padEnd(2_000) + "PLOMBERIE" }))
      .toEqual({ type: "reseau", trades: ["CVC"], basis: "title", uncertain: true, reviewReason: "Lecture partielle" });
  });
});
