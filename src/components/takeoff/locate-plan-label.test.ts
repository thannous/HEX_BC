import { describe, expect, it, vi } from "vitest";

import { locatePlanLabel } from "./locate-plan-label";

type Page = Parameters<typeof locatePlanLabel>[0];
const signal = () => new AbortController().signal;
const item = (str: string, x: number, y: number, width = 24) => ({ str, transform: [10, 0, 0, 10, x, y], width });

function drawn(items: ReturnType<typeof item>[], rotated = false) {
  const getTextContent = vi.fn(async () => ({ items }));
  const pdfPage = {
    userUnit: 1, getTextContent,
    getViewport: () => rotated
      ? { width: 500, height: 1000, transform: [0, 1, 1, 0, 0, 0], convertToViewportPoint: (x: number, y: number) => [y, x] }
      : { width: 1000, height: 500, transform: [1, 0, 0, -1, 0, 500], convertToViewportPoint: (x: number, y: number) => [x, 500 - y] },
  };
  return { page: { pdfPage } as unknown as Page, getTextContent };
}

describe("repérage du libellé de la feuille affichée", () => {
  it("réunit les variantes des WC sans perdre les choix, dans l’ordre du plan", async () => {
    const { page } = drawn([item("WC PMR", 500, 300), item("W.C.", 200, 300), item("WCAG", 20, 200),
      item("Toilettes", 90, 400), item("kWc", 30, 190), item("Sanitaires", 25, 30), item("W.C.", 200, 300)]);
    const result = await locatePlanLabel(page, "les toilettes", signal());
    expect(result).toMatchObject({ status: "ok", total: 3, hits: [
      { label: "Toilettes" }, { label: "W.C.", box: { x0: 0.2, y0: 0.38, x1: 0.224, y1: 0.4 } }, { label: "WC PMR" },
    ] });
    expect(await locatePlanLabel(page, "Toilettes PMR", signal())).toMatchObject({ total: 1, hits: [{ label: "WC PMR" }] });
    expect(await locatePlanLabel(page, "sanitaire", signal())).toMatchObject({ total: 1, hits: [{ label: "Sanitaires" }] });
  });

  it("ne rend pas un WC artificiellement unique si le PDF colle le qualificatif PMR", async () => {
    const { page } = drawn([item("WC", 20, 120), item("WCPMR", 180, 120), item("WCAG", 300, 120)]);
    expect(await locatePlanLabel(page, "WC", signal())).toMatchObject({ total: 2, hits: [{ label: "WC" }, { label: "WCPMR" }] });
    expect(await locatePlanLabel(page, "Toilettes PMR", signal())).toMatchObject({ total: 1, hits: [{ label: "WCPMR" }] });
    const combined = drawn([item("WC   Toilettes", 120, 110)]).page;
    expect(await locatePlanLabel(combined, "WC", signal())).toEqual({ status: "unavailable" });
  });

  it("respecte la rotation du PDF et les pourcentages de la feuille entière", async () => {
    const { page } = drawn([item("WC", 200, 300, 20)], true);
    expect(await locatePlanLabel(page, "W.C.", signal())).toEqual({
      status: "ok", total: 1, hits: [{ label: "WC", box: { x0: 0.6, y0: 0.2, x1: 0.62, y1: 0.22 } }],
    });
  });

  it("réunit les mots voisins et conserve les numéros de locaux", async () => {
    const { page } = drawn([item("Local", 20, 400), item("vélo", 48, 400, 18), item("Bureau 12", 20, 200)]);
    expect(await locatePlanLabel(page, "local velo", signal())).toMatchObject({ total: 1, hits: [{ label: "Local vélo" }] });
    expect(await locatePlanLabel(page, "bureau 1", signal())).toEqual({ status: "ok", total: 0, hits: [] });
  });

  it("écarte le cartouche, la légende de réseaux et les textes hors feuille", async () => {
    const { page } = drawn([item("Échelle", 800, 70), item("Projet", 800, 54), item("Date", 800, 38), item("WC", 814, 54),
      item("EF", 20, 408), item("ECS", 20, 390), item("EU", 20, 370), item("WC", 62, 390), item("WC", -12, 340)]);
    expect(await locatePlanLabel(page, "WC", signal())).toEqual({ status: "ok", hits: [], total: 0 });
  });

  it("ignore les notes techniques sans masquer les noms de locaux", async () => {
    const labels = ["WC PMR", "WC F", "WC H", "WC 1", "WC public", "WC enfants", "WC du personnel", "A12 WC", "WC visiteurs"];
    const { page } = drawn([
      item("Poser un extracteur WC, débit 15 m3/h", 30, 430, 260),
      item("WC : prévoir une prise pour extracteur", 30, 380, 250),
      item("Ventilation WC", 30, 330, 90),
      ...labels.map((label, i) => item(label, 30 + i * 95, 250, 50)),
    ]);
    expect(await locatePlanLabel(page, "toilettes", signal(), labels.length)).toMatchObject({
      total: labels.length, hits: labels.slice(0, 8).map(label => ({ label })), selected: { label: labels.at(-1) },
    });
  });

  it.each([
    "SÉJOUR              WC", "WC              ENTRÉE", "WC" + " ".repeat(120) + "WC", "WCWC",
    "WC" + " abc".repeat(34) + " WC", "WC PMR WC",
  ])("n’utilise pas le centre d’un groupe de textes dans une seule boîte (%#)", async label => {
    const { page } = drawn([item(label, 30, 330, 140)]);
    expect(await locatePlanLabel(page, "WC", signal())).toEqual({ status: "unavailable" });
  });

  it("une demande qualifiée ne rend pas deux libellés indissociables ciblables", async () => {
    const { page } = drawn([item("WC PMR W.C.", 50, 150, 67)]);
    expect(await locatePlanLabel(page, "toilettes PMR", signal())).toEqual({ status: "unavailable" });
  });

  it("refuse les boîtes disproportionnées même si le PDF n’indique que WC", async () => {
    const { page } = drawn([item("WC", 20, 250, 400)]);
    expect(await locatePlanLabel(page, "WC", signal())).toEqual({ status: "unavailable" });
  });

  it("un groupe ambigu empêche une fausse unicité, les choix séparables restent accessibles", async () => {
    const group = item("WCWC Toilettes", 120, 110, 75);
    const first = item("WC 1", 20, 310);
    expect(await locatePlanLabel(drawn([group, first]).page, "WC", signal())).toEqual({ status: "unavailable" });
    const { page } = drawn([group, first, item("WC 2", 150, 320)]);
    expect(await locatePlanLabel(page, "WC", signal(), 2)).toMatchObject({
      total: 2, hits: [{ label: "WC 2" }, { label: "WC 1" }], selected: { label: "WC 1" },
    });
  });

  it("annonce les choix non affichés et ne prend pas deux mentions dans un libellé pour une cible unique", async () => {
    const { page } = drawn(Array.from({ length: 10 }, (_, i) => item("WC", 20 + i * 75, 120)));
    expect(await locatePlanLabel(page, "WC", signal())).toMatchObject({ total: 10, hits: { length: 8 } });
    expect(await locatePlanLabel(drawn([item("WC   WC", 20, 40)]).page, "WC", signal())).toEqual({ status: "unavailable" });
  });

  it("sélectionne un rang au-delà des premiers résultats et ne substitue aucun choix", async () => {
    const { page } = drawn(Array.from({ length: 10 }, (_, i) => item("WC " + (i + 1), 20 + i * 75, 120)).reverse());
    const all = await locatePlanLabel(page, "WC", signal());
    expect(all).not.toHaveProperty("selected");
    expect(await locatePlanLabel(page, "WC", signal(), 9)).toEqual({ ...all, selected: { label: "WC 9",
      box: { x0: 0.62, y0: 0.74, x1: 0.644, y1: 0.76 } } });
    for (const n of [0, -1, 1.5, 11]) expect(await locatePlanLabel(page, "WC", signal(), n)).toEqual(all);
  });

  it("conserve l’ordre gauche-droite quand deux mentions de la même ligne diffèrent légèrement en hauteur", async () => {
    const { page } = drawn([item("WC PMR", 500, 301), item("WC 1", 50, 300), item("WC 3", 15, 245),
      item("Légende : WC", 30, 430)]);
    expect(await locatePlanLabel(page, "WC", signal(), 2)).toMatchObject({
      total: 3, hits: [{ label: "WC 1" }, { label: "WC PMR" }, { label: "WC 3" }], selected: { label: "WC PMR" },
    });
  });

  it("ne lit pas de calque masqué, ne lance pas d’OCR et refuse les données indisponibles", async () => {
    const { page, getTextContent } = drawn([item("WC", 20, 80)]);
    const optionalContent = vi.fn(async () => new Map([["masqué", { visible: false }]])) as unknown as Page["optionalContent"];
    expect(await locatePlanLabel({ ...page, optionalContent }, "WC", signal())).toEqual({ status: "hidden_layer" });
    expect(await locatePlanLabel(page, "WC", AbortSignal.abort())).toEqual({ status: "unavailable" });
    expect(getTextContent).not.toHaveBeenCalled();
    expect(await locatePlanLabel(drawn([]).page, "WC", signal())).toEqual({ status: "no_text" });
    expect(await locatePlanLabel({}, "WC", signal())).toEqual({ status: "unavailable" });
    getTextContent.mockRejectedValueOnce(new Error("PDF indisponible"));
    expect(await locatePlanLabel(page, "WC", signal())).toEqual({ status: "unavailable" });
  });

  it("cesse d’attendre la couche texte dès le changement de feuille", async () => {
    const { page, getTextContent } = drawn([]);
    getTextContent.mockReturnValueOnce(new Promise(() => {}));
    const controller = new AbortController();
    const result = locatePlanLabel(page, "WC", controller.signal);
    await vi.waitFor(() => expect(getTextContent).toHaveBeenCalledOnce());
    controller.abort();
    await expect(result).resolves.toEqual({ status: "unavailable" });
  });
});
