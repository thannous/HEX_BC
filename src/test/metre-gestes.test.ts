import { describe, expect, it } from "vitest";
import {
  clearSelection,
  equal,
  intact,
  margins,
  reference,
  report,
  scenario,
  unchangedMarks,
  type Reading,
  type Report,
} from "../../e2e/army/takeoff/metre-gestes/checks";
import { compareRuns, renderReport } from "../../e2e/army/takeoff/metre-gestes/report";
import { assertJourneySelection, GESTURE_LAB, isGestureLab } from "../../scripts/tester-army/dev-loop-state";

it("réserve la sélection Métrés de la boucle au laboratoire isolé", () => {
  const critical = "e2e/army/critical/main.e2e.ts";
  const other = "e2e/army/takeoff/poste-hand-measure.e2e.ts";
  const files = [GESTURE_LAB];
  const exists = () => true;
  expect(isGestureLab(assertJourneySelection({ files }, exists).files)).toBe(true);
  expect(isGestureLab(assertJourneySelection({ files: [critical] }, exists).files)).toBe(false);
  expect(() => assertJourneySelection({ files }, () => false)).toThrow();
  expect(() => assertJourneySelection({ files, grep: "METLAB01" }, exists)).toThrow();
  for (const selection of [[other], [GESTURE_LAB, other], [critical, GESTURE_LAB], [GESTURE_LAB, GESTURE_LAB]]) {
    expect(() => assertJourneySelection({ files: selection }, exists)).toThrow();
  }
});

const screen = { x: 0, y: 0, w: 820, h: 1180 };
const sheet = { x: 0, y: 190, w: 820, h: 574 };
const mark = { id: "personnelle", kind: "text", angle: 0, selected: true, box: { x: 289, y: 375, w: 216, h: 25 } };
const view: Reading = {
  page: 4,
  poste: 0,
  tool: "trace",
  retained: 0,
  sheet,
  viewport: screen,
  palette: { x: 69, y: 412, w: 320, h: 209 },
  draft: reference.vertices.map(({ x, y }) => ({ x: x * 1000, y: y * 700 })),
  saved: [],
  length: "11,58 m",
  scale: "échelle posée",
  marks: [mark],
  hit: null,
};
const sample: Report = {
  version: 1,
  scenario: reference,
  checkpoints: [
    {
      id: "reprise",
      title: "Reprendre le tracé",
      view,
      checks: [equal("Longueur", reference.length, view.length)],
      screenshot: "reprise.png",
    },
  ],
  completed: true,
  step: "Reprendre le tracé",
};

describe("Geste enregistré sur le plan fictif", () => {
  it("refuse un contact hors feuille, un texte libre ou une autre origine", () => {
    for (const invalid of [
      { ...reference, label: { x: 1.02, y: 0.4, by: "mouse" } },
      { ...reference, note: "confidentiel" },
      { ...reference, fixture: "autre" },
      { ...reference, screen: "autre" },
      { ...reference, vertices: reference.vertices.slice(0, 1) },
      { ...reference, vertices: [{ ...reference.label, selector: "body" }, ...reference.vertices] },
    ]) {
      expect(scenario.safeParse(invalid).success).toBe(false);
    }
  });

  it("repère un sommet perdu et une inversion même à longueur égale", () => {
    expect(intact(view.draft, [])[0]).toMatchObject({ expected: "5", actual: "0", ok: false });
    expect(intact(view.draft, [...view.draft].reverse())[1]).toMatchObject({ label: "Position du sommet 1", ok: false });
    expect(
      intact(
        view.draft,
        view.draft.map((p) => ({ ...p, x: p.x + 0.01 })),
      ).every((c) => c.ok),
    ).toBe(true);
  });

  it("détecte le point sous une note et le remplacement silencieux d’une marque", () => {
    const note = { ...mark, kind: "note" };
    const before = { ...view, marks: [note] };
    expect(unchangedMarks(before, { ...view, marks: [note, { ...mark, id: "2", kind: "ink" }] })[0].ok).toBe(false);
    expect(unchangedMarks(before, { ...view, marks: [{ ...note, id: "3" }] })[1].ok).toBe(false);
  });

  it("distingue les marges réelles de la simple présence du texte", () => {
    const box = { x: -49, y: 557, w: 246, h: 19 };
    expect(margins(view, box).ok).toBe(false);
    expect(margins(view, { x: 637, y: 338, w: 260, h: 35 }).ok).toBe(false);
    expect(margins(view, { ...box, x: 4 })).toMatchObject({ ok: true, actual: "4.0 px" });
    expect(margins(view, { x: 556, y: 338, w: 260, h: 35 })).toMatchObject({ ok: true, actual: "4.0 px" });
    expect(margins(view, { ...box, x: 4, y: 110 }).ok).toBe(false);
    expect(margins(view, { ...box, x: 4, w: 0 }).ok).toBe(false);
  });

  it("mesure les 100 × 25 pixels recouverts et relève les contrôles absents", () => {
    expect(clearSelection({ ...view, palette: { x: 69, y: 335, w: 320, h: 209 } })).toMatchObject({
      ok: false,
      actual: "2500 px²",
    });
    expect(clearSelection(view).ok).toBe(true);
    expect(clearSelection({ ...view, palette: null }).ok).toBe(false);
    expect(clearSelection({ ...view, marks: [{ ...mark, box: { ...mark.box, x: 900 } }] }).ok).toBe(false);
    expect(clearSelection({ ...view, palette: { x: -2, y: 0, w: 25, h: 40 } }).ok).toBe(false);
  });

  it("rejoue le même scénario après export, avec de nouveaux identifiants", () => {
    const replay = report.parse(JSON.parse(JSON.stringify(sample)));
    replay.checkpoints[0].view.marks[0].id = "nouvel-essai";
    expect(compareRuns(sample, replay)).toEqual([]);
    replay.checkpoints[0].view.marks[0].box.y += 22;
    expect(compareRuns(sample, replay).join()).toContain("Position et type");
  });

  it("compare l’échelle de la mesure et l’orientation du texte à position égale", () => {
    const replay = report.parse(sample);
    replay.checkpoints[0].view.marks[0].angle = 15;
    replay.checkpoints[0].view.scale = "";
    const changes = compareRuns(sample, replay).join();
    expect(changes).toContain("Échelle");
    expect(changes).toContain("rotation");
  });

  it("compare les modes de reprise, les appuis, la longueur et la quantité conservée", () => {
    const replay = report.parse(sample);
    replay.scenario!.resume = "button";
    replay.scenario!.label.x = 0.25;
    replay.checkpoints[0].view.length = "0,00 m";
    replay.checkpoints[0].view.retained = 1;
    const differences = compareRuns(sample, replay).join();
    for (const key of ["Mode de reprise", "Gestes différents", "Longueur", "Quantités retenues"])
      expect(differences).toContain(key);
  });

  it("signale un contrôle absent, un retour sans tracé et un parcours arrêté", () => {
    const finished = report.parse(sample);
    finished.checkpoints[0].view.saved = [view.draft];
    expect(compareRuns(finished, sample).join()).toContain("Nombre de tracés");
    expect(compareRuns(sample, { ...sample, checkpoints: [], completed: false }).join()).toContain("incomplet");
    expect(compareRuns(sample, { ...sample, checkpoints: [{ ...sample.checkpoints[0], checks: [] }] }).join()).toContain(
      "nombre de contrôles",
    );
  });

  it("ouvre directement la première capture différente même si tous les contrôles du nouvel essai passent", () => {
    const run = report.parse(sample);
    run.checkpoints.unshift({ ...run.checkpoints[0], id: "avant", title: "Avant" });
    const other = report.parse(run);
    other.checkpoints[1].view.length = "9,99 m";
    const text = renderReport(
      run,
      { revision: "a".repeat(40), dirty: false, seconds: 1, mode: "rejeu", loop: true, status: "échec" },
      compareRuns(other, run),
      true,
    );
    expect(text).toContain('id="step1" checked');
    expect(text).toContain('class="bad" for="step1"');
    expect(text).toContain("rejeu · boucle locale");
  });

  it("n’insère pas de balise depuis une comparaison et évite un faux lien en cas d’arrêt", () => {
    const text = renderReport(
      { ...sample, completed: false, scenario: null },
      { revision: "a".repeat(40), dirty: false, seconds: 0, mode: "guidé", status: "échec" },
      ["<script>intrus</script>"],
      true,
    );
    expect(text).toContain("&lt;script&gt;");
    expect(text).not.toContain("<script>");
    expect(text).not.toContain('href="scenario.json"');
  });
});
