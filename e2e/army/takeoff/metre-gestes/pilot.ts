import { recordEvidence } from "../../critical/fixtures";
import { waitForHydration } from "../../critical/hydration-support";
import { expect, type NativeUi } from "../native-ui";
import { sheetPointers, tapPdf } from "../plan-gestures";
import { sheet } from "./atelier";
import {
  clearSelection,
  equal,
  intact,
  margins,
  reference,
  scenario,
  unchangedMarks,
  type Check,
  type Contact,
  type Reading,
  type Report,
  type Scenario,
} from "./checks";
import { guideLabel, inspect, recorded, watchPlan } from "./inspect";

const exact = { exact: true };
const point = (x: number, y: number, by: Contact["by"] = "mouse"): Contact => ({
  x: x / sheet.width,
  y: y / sheet.height,
  by,
});

async function tap(ui: NativeUi, p: Contact) {
  const x = p.x * sheet.width,
    y = (1 - p.y) * sheet.height;
  if (p.by === "mouse") return tapPdf(ui, sheet, x, y);
  const pen = { x, y, pointerType: "pen" as const, pointerId: 27 };
  await sheetPointers(
    ui,
    sheet,
    [
      { ...pen, type: "pointerdown", buttons: 1 },
      { ...pen, type: "pointerup", buttons: 0 },
    ],
    true,
  );
}

type Fixture = { projectId: string; items: string[]; url: (item: number, page: number) => string };

export async function pilot(ui: NativeUi, fixture: Fixture) {
  const request = process.env.ARMY_METRE_LAB;
  const guided = request === "record";
  const script: Scenario = request && !guided ? scenario.parse(JSON.parse(request)) : reference;
  const screens = { desktop: [1550, 1000], portrait: [820, 1180], landscape: [1180, 820] } as const;
  const [width, height] = screens[script.screen];
  const result: Report = {
    version: 1,
    scenario: guided ? null : script,
    checkpoints: [],
    completed: false,
    step: "Ouverture de la feuille",
  };
  const detail = ui.getByTestId("poste-detail");
  const layer = ui.getByTestId("annotations-feuille");
  const palette = ui.getByTestId("annotations-palette");
  const stroke = ui.getByTestId("mesures-main-trait");
  // The totals panel can collapse in portrait. Wait for the saved drawing on the sheet itself.
  const drawing = ui.locator(
    '[data-testid="mesures-main-calque"] [data-plan-traces] svg[viewBox] g > polyline:last-of-type',
  );
  const button = (name: string) => detail.getByRole("button", name, exact).click();
  const tool = (name: string) => palette.getByRole("button", name, exact).click();
  const key = (name: string) => ui.keyboard.press(name);
  const saved = () => expect(ui.getByTestId("annotations-etat")).toContainText("Enregistré", { timeout: 15000 });
  const annotate = async () => {
    await button("Annoter");
    await expect(layer).toHaveAttribute("data-tool", "ink");
  };
  let expectedPage = 4,
    expectedItem = 0;
  async function open(item: number, page: number, width: number, height: number) {
    expectedPage = page;
    expectedItem = item;
    await ui.browser.setViewport({ width, height });
    await ui.app.open(fixture.url(item, page));
    await waitForHydration(ui.browser);
    await expect(layer).toBeVisible({ timeout: 60_000 });
  }

  type Verify = (v: Reading) => Check[];
  const read = (probe?: Contact) => inspect(ui, fixture.projectId, fixture.items, probe);
  async function check(id: string, title: string, verify: Verify, probe?: Contact) {
    result.step = title;
    const view = await read(probe);
    const checks = [
      equal("Feuille", expectedPage, view.page),
      equal("Poste", expectedItem + 1, view.poste + 1),
      equal("Quantités retenues", 0, view.retained),
      ...verify(view),
    ];
    const screenshot = await ui.app.screenshot("metre-" + id);
    result.checkpoints.push({ id, title, view, checks, screenshot });
    const failed = checks.find((c) => !c.ok);
    if (failed)
      throw new Error(title + " · " + failed.label + " · attendu " + failed.expected + " · observé " + failed.actual);
    return view;
  }

  try {
    await open(0, 4, width, height);
    result.step = "Étalonner le plan sur la cote de 12,05 m";
    await annotate();
    await key("l");
    await expect(stroke).toContainText("Tracer sans échelle");
    await tap(ui, point(85, 580));
    await tap(ui, point(905, 580));
    await ui.getByLabel("Longueur réelle de la cote", exact).fill("12,05");
    await button("Poser l’échelle");
    await expect(stroke).toContainText("Terminer");
    await watchPlan(ui, guided);
    result.step = "Poser les sommets sur la conduite";
    if (!guided) for (const p of script.vertices) await tap(ui, p);
    await expect
      .poll(async () => (await recorded(ui, "points")).length, { timeout: guided ? 180000 : 5000 })
      .toBe(script.vertices.length);
    await ui.mouse.move(8, 8);
    const vertices = await recorded(ui, "points");
    await expect(stroke).toContainText(vertices.length + " points", { timeout: 5000 });
    const start = await check("trace", "Tracé avant interruption", (v) => [
      equal("Sommets", vertices.length, v.draft.length),
      equal("Tracés terminés", 0, v.saved.length),
      equal("Outil", "trace", v.tool),
      equal("Marques", 0, v.marks.length),
      equal("Échelle", "échelle posée", v.scale),
      equal("Longueur", guided ? v.length || "mesurable" : script.length, v.length),
    ]);

    result.step = "Annoter sans terminer la mesure";
    await annotate();
    await tool("Texte");
    if (guided) await guideLabel(ui);
    else await tap(ui, script.label);
    const input = ui.getByLabel("Texte sur le plan", exact);
    await expect(input).toBeVisible({ timeout: guided ? 120000 : 6000 });
    const [label] = await recorded(ui, "label");
    result.scenario = scenario.parse({ ...script, vertices, label, length: start.length });
    await input.fill("Redescente à vérifier");
    await key("Enter");
    await saved();
    const paused = await check("pause", "Remarque enregistrée", (v) => [
      equal("Tracés terminés", 0, v.saved.length),
      equal("Marques", 1, v.marks.length),
      equal("Nature de la marque", "text", v.marks[0]?.kind ?? "absente"),
    ]);
    result.step = "Reprendre la mesure";
    if (script.resume === "button") await tool("Reprendre le tracé");
    else await key("l");
    await expect(stroke).toContainText("Terminer");
    await ui.mouse.move(8, 8);
    await check("reprise", "Reprise du même tracé", (v) => [
      ...intact(start.draft, v.draft),
      equal("Échelle", start.scale, v.scale),
      equal("Longueur", start.length, v.length),
      equal("Outil", start.tool, v.tool),
      ...unchangedMarks(paused, v),
      equal("Tracés terminés", 0, v.saved.length),
    ]);
    result.step = "Terminer la mesure";
    await button("Terminer");
    await expect(drawing).toHaveCount(1);
    const completed: Verify = (v) => [
      equal("Tracés terminés", 1, v.saved.length),
      ...intact(start.draft, v.saved[0] ?? []),
      equal("Échelle", start.scale, v.scale),
      equal("Longueur", start.length, v.length),
      equal("Sommets en cours", 0, v.draft.length),
      ...unchangedMarks(paused, v),
    ];
    await check("fin", "Mesure terminée et non retenue", completed);
    result.step = "Rouvrir le plan";
    await open(0, 4, width, height);
    await expect(layer).toContainText("Redescente à vérifier");
    await expect(drawing).toHaveCount(1);
    await check("retour", "Mesure après rechargement", completed);

    result.step = "Créer une bulle sur le premier poste";
    await open(0, 2, 1550, 1000);
    await annotate();
    await tool("Note");
    const note = point(402, 399);
    await tap(ui, note);
    const message = "Les ballons sont-ils conservés ?";
    await ui.getByLabel("Contenu de la note", exact).fill(message);
    await key("Enter");
    await saved();
    result.step = "Lire la bulle en navigation";
    await open(1, 2, 820, 1180);
    await expect(ui.locator("[data-plan-note]")).toBeVisible();
    const before = await check(
      "bulle",
      "Bulle sur le second poste",
      (v) => [equal("Marques", 1, v.marks.length), equal("Cible du toucher", "note", v.hit?.target ?? "absente")],
      note,
    );
    result.step = "Ouvrir la bulle au toucher";
    await tap(ui, note);
    await expect(ui.getByText(message, exact)).toBeVisible();
    await check("lecture", "Note ouverte en navigation", (v) => unchangedMarks(before, v));
    await key("Escape");
    result.step = "Lire la bulle avec le crayon";
    await annotate();
    await tap(ui, { ...note, by: "pen" });
    await expect(palette).toContainText(message);
    await check("stylet", "Lecture au crayon sans point ajouté", (v) => unchangedMarks(before, v), note);

    result.step = "Atteindre la légende de la feuille";
    await tool("Texte");
    const legend = point(164, 660);
    await check(
      "legende",
      "Légende accessible en portrait",
      (v) => [equal("Cible du toucher", "annotations", v.hit?.target ?? "absente")],
      legend,
    );
    result.step = "Écrire sur la légende sans changer de poste";
    await tap(ui, legend);
    await input.fill("Hors bouclage");
    await check("saisie", "Texte en cours sur la légende", (v) => unchangedMarks(before, v));
    await key("Escape");

    result.step = "Placer deux consignes en bord de feuille";
    const left = "NE PAS compter les vannes existantes";
    const right = "NE PAS CHIFFRER les sanitaires avant validation du lot par le client.";
    await open(0, 3, 820, 1180);
    await annotate();
    for (const [x, y, text] of [
      [90, 458, left],
      [935, 201, right],
    ] as const) {
      await tool("Texte");
      if (text === left) await tool("Petit");
      await tap(ui, point(x, y));
      await input.fill(text);
      await key("Enter");
      await saved();
    }
    await open(1, 3, 820, 1180);
    await expect(layer).toContainText(left);
    await expect(layer).toContainText(right);
    await check("bords", "Consignes entières à gauche et à droite", (v) => [
      equal("Consignes", 2, v.marks.filter((m) => m.kind === "text").length),
      ...v.marks.map((m) => margins(v, m.box)),
    ]);

    result.step = "Valider un texte à proximité de la palette";
    await open(1, 2, 1180, 820);
    await expect(ui.locator("[data-plan-note]")).toBeVisible();
    await button("Ajuster");
    await annotate();
    await tool("Texte");
    await tap(ui, point(440, 305));
    await input.fill("Départ commun à vérifier");
    await key("Enter");
    await saved();
    await check("palette", "Texte sélectionné en paysage", (v) => [clearSelection(v)]);
    result.step = "Pivoter la consigne de 15°";
    await tool("Pivoter de 15°");
    await saved();
    const rotated = (v: Reading) => v.marks.find((m) => m.kind === "text");
    const angle: Verify = (v) => [equal("Rotation du texte", "15°", (rotated(v)?.angle ?? 0) + "°")];
    const turned = await check("rotation", "Consigne tournée de 15°", (v) => [...angle(v), clearSelection(v)]);
    result.step = "Retrouver la consigne tournée";
    await open(1, 2, 1180, 820);
    await expect(layer).toContainText("Départ commun à vérifier");
    await check("orientation", "Rotation après réouverture", (v) => [
      ...angle(v),
      ...unchangedMarks(turned, v),
      ...v.marks.filter((m) => m.kind === "text").map((m) => margins(v, m.box)),
    ]);
    result.completed = true;
  } finally {
    if (!result.completed && !result.checkpoints.at(-1)?.checks.some((c) => !c.ok)) {
      // A failed locator also deserves a picture. Preserve the original failure if navigation has gone away.
      try {
        await check("interruption", result.step, () => [equal("Étape", "terminée", "interrompue")]);
      } catch {
        /* primary error above */
      }
    }
    await recordEvidence(ui.army, "METLAB01", result);
  }
}
