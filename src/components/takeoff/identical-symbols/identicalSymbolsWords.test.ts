import { describe, expect, it } from "vitest";

import type { IdenticalSymbolsResponse } from "@/lib/takeoff/identical-symbols-contracts";

import {
  identicalSymbolsDoubtPosition, identicalSymbolsEdgeLabel, identicalSymbolsNotice, identicalSymbolsPosition, identicalSymbolsSentence,
} from "./identicalSymbolsWords";

const copy = (x: number, y: number, legend = false) => ({ box: { x0: x - 0.01, y0: y - 0.01, x1: x + 0.01, y1: y + 0.01 }, legend });
const answer = (occurrences: IdenticalSymbolsResponse["occurrences"], status: IdenticalSymbolsResponse["status"] = "vector") =>
  ({ status, example: occurrences[0]?.box ?? null, occurrences, elapsedMs: 1 });

describe("what the bar says", () => {
  it("counts the copies, puts the legend's apart, and says a partial result is partial", () => {
    expect(identicalSymbolsSentence(answer([copy(0.5, 0.5), copy(0.2, 0.2)]))).toBe("2 symboles identiques sur cette feuille");
    expect(identicalSymbolsSentence(answer([copy(0.5, 0.5), copy(0.2, 0.2), copy(0.9, 0.1, true)])))
      .toBe("2 symboles identiques sur cette feuille · 1 dans la légende, non compté");
    expect(identicalSymbolsSentence(answer([copy(0.5, 0.5), copy(0.2, 0.2), copy(0.9, 0.1, true), copy(0.9, 0.2, true)], "limited")))
      .toBe("2 symboles identiques sur cette feuille · 2 dans la légende, non comptés · résultat partiel");
  });

  it("puts the doubtful copies apart, then those not shown and those set aside, only when there are some", () => {
    const doubtful = { ...copy(0.7, 0.7), doubts: ["pen" as const] };
    expect(identicalSymbolsSentence({ ...answer([copy(0.5, 0.5), copy(0.2, 0.2), doubtful, copy(0.9, 0.1, true)]),
      setAside: 3, unpresented: 1 })).toBe("2 symboles identiques sur cette feuille · 1 copie douteuse, non comptée · "
      + "1 autre douteuse non présentée · 3 écartées : texte différent · 1 dans la légende, non compté");
    expect(identicalSymbolsSentence({ ...answer([copy(0.5, 0.5), doubtful, doubtful]), setAside: 1, unpresented: 4 }))
      .toBe("2 copies douteuses, non comptées · 4 autres douteuses non présentées · "
        + "1 écartée : texte différent");
    expect(identicalSymbolsSentence({ ...answer([copy(0.5, 0.5), copy(0.2, 0.2)]), setAside: 0 })).toBe("2 symboles identiques sur cette feuille");
  });

  it("says the tapped symbol appears only once when it is the only copy found", () => {
    expect(identicalSymbolsSentence(answer([copy(0.5, 0.5)], "limited"))).toBe("résultat partiel");
    expect(identicalSymbolsSentence(answer([copy(0.5, 0.5)]))).toBe("Ce symbole n’apparaît qu’une fois sur cette feuille");
    expect(identicalSymbolsSentence(answer([copy(0.5, 0.5), copy(0.9, 0.1, true)])))
      .toBe("Ce symbole n’apparaît qu’une fois sur cette feuille · 1 dans la légende, non compté");
  });

  it("asks to frame the symbol where nothing is recognised or the page is a scan", () => {
    expect(identicalSymbolsNotice(answer([], "no_symbol"), false))
      .toEqual({ text: "Aucun symbole reconnu ici. Touchez le centre du symbole ou encadrez-le.", frame: true });
    expect(identicalSymbolsNotice(answer([], "no_symbol"), true))
      .toEqual({ text: "Aucun symbole dans ce cadre. Encadrez le symbole de plus près.", frame: true });
    expect(identicalSymbolsNotice(answer([], "raster"), false)).toEqual({ text: "Ce plan est une image : encadrez le symbole.", frame: true });
    expect(identicalSymbolsNotice(answer([copy(0.5, 0.5)]), false)).toBeNull();
  });

  it("names the copy visited and the copies beyond an edge, numbers in place", () => {
    expect(identicalSymbolsPosition(2, 9)).toBe("Symbole 2 sur 9");
    expect(identicalSymbolsDoubtPosition(1, 3, ["pen", "size"])).toBe("Copie douteuse 1 sur 3 : trait d’une autre couleur, autre taille");
    expect(identicalSymbolsEdgeLabel("right", 1)).toBe("1 symbole identique à droite : montrer le plus proche");
    expect(identicalSymbolsEdgeLabel("top", 3)).toBe("3 symboles identiques plus haut : montrer le plus proche");
  });
});
