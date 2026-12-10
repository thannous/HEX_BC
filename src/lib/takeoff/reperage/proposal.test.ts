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
