import { describe, expect, it } from "vitest";
import { classifyLocalSheet } from "./local-sheet-classifier";

const page = { fileName: "Dossier.pdf", pageCount: 6 };

describe("local sheet suggestions", () => {
  it.each([
    ["PLAN PLB — Réseaux EF / ECS", "reseau", "Plomberie"],
    ["Plan de masse – réseaux EU / EV", "reseau", "Plomberie"],
    ["TOITURE – descentes EP", "reseau", "Plomberie"],
    ["Synoptique d’eau chaude sanitaire", "schema", "Plomberie"],
    ["Plan C.V.C. – soufflage", "reseau", "CVC"],
    ["Schéma de principe chauffage", "schema", "CVC"],
    ["Plan électriQue – CFO / CFA", "reseau", "Électricité"],
    ["Implantation des chemins de câbles", "reseau", "Électricité"],
    ["Plans d’architecture — RDC", "architecture", "Architecture"],
    ["Détail de coffrage", "detail", "Structure"],
    ["Plan des réseaux divers – VRD", "reseau", "VRD"],
  ])("reads the title %s", (titleBlock, type, trade) => {
    expect(classifyLocalSheet({ ...page, titleBlock, text: titleBlock })).toEqual({
      type, trades: [trade], basis: "title", uncertain: false,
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
      .toEqual({ type: "reseau", trades: ["Plomberie"], uncertain: true, basis: "title" });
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
      .toEqual({ type: "schema", trades: ["CVC", "Plomberie"], uncertain: true, basis: "title" });
    expect(classifyLocalSheet({ ...page, titleBlock: "Plan CVC", text: "COUPE B-B" }))
      .toMatchObject({ type: "reseau", uncertain: true });
  });

  it("recognizes multiple trades, views and mixed sheets even with matching labels", () => {
    expect(classifyLocalSheet({ ...page, text: "PLAN PLOMBERIE_CVC / Chauffage CVC" }))
      .toEqual({ type: "reseau", trades: ["Plomberie", "CVC"], uncertain: true, basis: "text" });
    for (const text of ["Plan et coupes CVC", "Synoptique et détails CVC", "Plan de synthèse CVC"]) {
      expect(classifyLocalSheet({ ...page, text }).uncertain).toBe(true);
    }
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
      .toEqual({ type: "reseau", trades: ["CVC"], basis: "text", uncertain: true });
    expect(classifyLocalSheet({ ...page, titleBlock: text.padEnd(2_000) + "PLOMBERIE" }))
      .toEqual({ type: "reseau", trades: ["CVC"], basis: "title", uncertain: true });
  });
});
