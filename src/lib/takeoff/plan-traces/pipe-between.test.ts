import { describe, expect, it } from "vitest";
import { pipesBetween, savedPipeRoutes } from "./pipe-between";
import type { PipeProposal } from "./pipe-proposal";

const size = { width: 1200, height: 600 };
const point = (x: number, y: number) => ({ x, y });
const tap = (x: number, y: number) => ({
  point: point(x, y),
  tolerance: 0.001,
});
const run = (
  coords: number[][],
  text: string,
  continuity = "EF/cuivre/DN25",
): PipeProposal => ({
  continuity,
  dn: 25,
  network: "EF",
  points: coords.map(([x, y]) => point(x, y)),
  proof: [{ text, box: { x0: 0, y0: 0, x1: 0.1, y1: 0.1 } }],
  constraintLabels: [text],
});
describe("chemin pointé sur les axes justifiés du PDF", () => {
  const trunk = run(
    [
      [0, 0.5],
      [0.5, 0.5],
    ],
    "amont",
  );
  const spur = run(
    [
      [0.5, 0.5],
      [0.5, 0.8],
    ],
    "branche",
  );
  it("découpe dans les deux sens et retrouve les deux preuves après rechargement", () => {
    const [path] = pipesBetween(
      [trunk, spur],
      tap(0.25, 0.5),
      tap(0.5, 0.65),
      size,
    );
    expect(path.points).toEqual([
      point(0.25, 0.5),
      point(0.5, 0.5),
      point(0.5, 0.65),
    ]);
    expect(path.proof.map((p) => p.text)).toEqual(["amont", "branche"]);
    expect(
      savedPipeRoutes([trunk, spur], [...path.points].reverse(), size),
    ).toHaveLength(1);
  });
  it("laisse choisir les deux côtés d’une boucle et conserve leurs preuves distinctes", () => {
    const upper = run(
      [
        [0.5, 0.5],
        [0.5, 0.2],
        [0.8, 0.2],
        [0.8, 0.5],
      ],
      "haut",
    );
    const lower = run(
      [
        [0.5, 0.5],
        [0.5, 0.8],
        [0.8, 0.8],
        [0.8, 0.5],
      ],
      "bas",
    );
    const tail = run(
      [
        [0.8, 0.5],
        [1, 0.5],
      ],
      "aval",
    );
    const options = pipesBetween(
      [trunk, upper, lower, tail],
      tap(0.25, 0.5),
      tap(0.95, 0.5),
      size,
    );
    expect(options.map((p) => p.constraintLabels)).toEqual([
      ["amont", "haut", "aval"],
      ["amont", "bas", "aval"],
    ]);
  });
  it("propose les deux arcs d’une seule conduite fermée et retrouve chaque choix enregistré", () => {
    const loop = run(
      [
        [0.2, 0.2],
        [0.8, 0.2],
        [0.8, 0.8],
        [0.2, 0.8],
        [0.2, 0.2],
      ],
      "boucle EF",
    );
    const arcs = pipesBetween([loop], tap(0.5, 0.2), tap(0.5, 0.8), size);
    expect(arcs).toHaveLength(2);
    for (const arc of arcs) {
      expect(arc.proof.map((p) => p.text)).toEqual(["boucle EF"]);
      expect(savedPipeRoutes([loop], arc.points, size)).toHaveLength(1);
    }
    expect(arcs.map((arc) => arc.points[1].x).sort()).toEqual([0.2, 0.8]);
  });
  it("écarte le détour par une boucle latérale qui revient à la même jonction", () => {
    const loop = run(
      [
        [0.5, 0.5],
        [0.65, 0.7],
        [0.75, 0.7],
        [0.5, 0.5],
      ],
      "boucle",
    );
    const tail = run(
      [
        [0.5, 0.5],
        [0.9, 0.5],
      ],
      "aval",
    );
    expect(
      pipesBetween(
        [trunk, loop, tail],
        tap(0.1, 0.5),
        tap(0.85, 0.5),
        size,
      ).map((r) => r.constraintLabels),
    ).toEqual([["amont", "aval"]]);
  });
  it("part de la jonction elle-même sans compter ni la boucle ni le repère d’une portion de longueur nulle", () => {
    const sides = [
      run(
        [
          [0.5, 0.5],
          [0.65, 0.7],
        ],
        "montée",
      ),
      run(
        [
          [0.65, 0.7],
          [0.75, 0.7],
        ],
        "sommet",
      ),
      run(
        [
          [0.75, 0.7],
          [0.5, 0.5],
        ],
        "retour",
      ),
    ];
    const tail = run(
      [
        [0.5, 0.5],
        [0.9, 0.5],
      ],
      "aval",
    );
    const routes = [trunk, ...sides, tail];
    for (const [a, b] of [
      [tap(0.5, 0.5), tap(0.85, 0.5)],
      [tap(0.85, 0.5), tap(0.5, 0.5)],
    ]) {
      expect(
        pipesBetween(routes, a, b, size).map((r) => r.constraintLabels),
      ).toEqual([["aval"]]);
    }
  });
  it("accroche un point près du coude sur la portion la plus proche", () => {
    const elbow = run(
      [
        [0, 0.5],
        [0.5, 0.5],
        [0.5, 0.8],
      ],
      "coude",
    );
    const options = pipesBetween(
      [elbow],
      { point: point(0.499, 0.505), tolerance: 0.01 },
      tap(0.5, 0.7),
      size,
    );
    expect(options).toHaveLength(1);
    expect(options[0].points[0]).toEqual(point(0.5, 0.505));
  });
  it("laisse séparés un croisement sans jonction et un changement de section", () => {
    const crossing = run(
      [
        [0.25, 0.2],
        [0.25, 0.8],
      ],
      "croisement",
    );
    expect(
      pipesBetween([trunk, crossing], tap(0.1, 0.5), tap(0.25, 0.7), size),
    ).toEqual([]);
    expect(
      pipesBetween(
        [trunk, { ...spur, continuity: "autre diamètre" }],
        tap(0.1, 0.5),
        tap(0.5, 0.65),
        size,
      ),
    ).toEqual([]);
  });
});
