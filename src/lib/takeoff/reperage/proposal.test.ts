import { expect, it } from "vitest";
import { levelPdf } from "../../../../e2e/army/takeoff/reperage-plan-fixture";
import { extractVectorPage } from "../vectors/extraction";
import { readVectorPage } from "../vectors/pipeline";
import { pageAnchors, registerPages } from "../rules/registration";
import { registrationMatrix } from "./frame";

it("retrouve le déplacement signé des deux PDF fictifs du parcours au millimètre des ancres", async () => {
  const [lower, upper] = await Promise.all(
    [false, true].map(async (floor) => {
      const pdf = await extractVectorPage(await levelPdf(floor), 1);
      expect(readVectorPage(pdf).scale.denominator).toBe(50);
      return pageAnchors(pdf, 50);
    }),
  );
  const r = registerPages(lower, upper);
  expect(r.status).toBe("registered");
  if (r.status !== "registered") throw Error(r.reason);
  const a = registrationMatrix({ a: 1, b: 0, tx: 0, ty: 0 }, 50, 50, r.dx, r.dy);
  expect(Math.abs(a[4] + 30)).toBeLessThan(0.06);
  expect(Math.abs(a[5] - 20)).toBeLessThan(0.06);
  expect(registerPages(lower, { ...upper, texts: upper.texts.map(([k, x, y]) => ["Autre " + k, x, y]) }).status).toBe(
    "unregistered",
  );
  expect(registerPages(lower, { version: 1, lines: [], texts: [] })).toEqual({
    status: "unregistered",
    reason: "no_anchor",
  });
});

it("compose deux PDF imprimés à des échelles différentes", async () => {
  const [a, b] = await Promise.all(
    [50, 100].map(async (d, i) => {
      const sheet = await extractVectorPage(await levelPdf(Boolean(i), d), 1);
      expect(readVectorPage(sheet).scale.denominator).toBe(d);
      return pageAnchors(sheet, d);
    }),
  );
  const r = registerPages(a, b);
  if (r.status !== "registered") throw Error(r.reason);
  const matrix = registrationMatrix({ a: 1, b: 0, tx: 0, ty: 0 }, 100, 50, r.dx, r.dy);
  expect(matrix[0]).toBe(2);
  expect(Math.abs(matrix[4] + 30)).toBeLessThan(0.06);
  expect(Math.abs(matrix[5] - 20)).toBeLessThan(0.06);
});
it("refuse deux ailes répétées qui concordent autant", async () => {
  const anchors = pageAnchors(await extractVectorPage(await levelPdf(false), 1), 50);
  const rooms = anchors.texts.filter(([name]) =>
    ["Atelier", "Local commun", "Hall central", "Escalier"].includes(name),
  );
  expect(rooms).toHaveLength(4);
  const reference = {
    ...anchors,
    lines: [
      ...anchors.lines,
      ...anchors.lines.map(([a, b, c, d]): [number, number, number, number] => [a + 30, b, c + 30, d]),
    ],
    texts: rooms.map(([name, x, y], i): [string, number, number] => [name, i < 2 ? x : x + 30, y]),
  };
  expect(registerPages(reference, { ...anchors, texts: rooms })).toMatchObject({
    status: "unregistered",
    reason: "ambiguous",
  });
});
