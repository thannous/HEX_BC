import { it, expect } from "vitest";
import { studyPage, studyPdf } from "./document-study";
import { identify, buildTriage, type Signal } from "./dce-triage";
import { adviseReading } from "@/components/affaires/dce-study-advice";
import { presentRow } from "@/components/affaires/dce-presentation";
import { planReadingOrder } from "@/components/affaires/dce-plan-reading";

const page = (text: string, n = 1) => ({ page: n, text, textTruncated: false });
it("reads labelled scales without whitespace", () => {
  expect(studyPage(page("Échelle:1/100")).scales).toEqual([100]);
  expect(studyPage(page("Scale:1:50")).scales).toEqual([50]);
});
it("retains the page, separates views, and never derives a scale from a date, an index or a DN", () => {
  expect(studyPage(page("Plan de niveau\nÉchelle 1/100e\nCoupe A-A\nSCALE: 1:20", 2))).toMatchObject({
    view: "mixte",
    page: 2,
    scales: [100, 20],
  });
  expect(studyPage(page("Le plan se lit en A0\nRévision 1/12/2026\nDN 1/2\nPente 1:50"))).toMatchObject({
    unscaled: false,
    scales: [],
  });
  expect(studyPage(page("Water Services Layout\nSCALE\n1:50"))).toMatchObject({
    view: "implantation",
    scales: [50],
  });
  expect(studyPage(page("Synoptique\nNTS"))).toMatchObject({ view: "synoptique", unscaled: true });
  for (const text of ["Pente\n1/100", "Plan de niveau · pente 1/100", "Échelle variable, pente 1:50"])
    expect(studyPage(page(text)).scales).toEqual([]);
});

it("suggests roles without mutating decisions or letting a general view, duplicate or uncalibrated page add quantities", () => {
  const plan = "Plan de niveau\nÉchelle 1:50";
  const sample = [
    ["Plan général", plan],
    ["Plan niveau 1 zone C", plan],
    ["Coupe", "Coupe A\n1/20"],
    ["Schéma", "Synoptique\n1:50"],
    ["Plan zone B", plan],
    ["Plan zone C", plan + "\nÉchelle 1:20"],
    ["Plan zone D", plan],
    ["Plan zone E", plan],
    ["Plan zone F", "Vue en plan\nSans échelle"],
    ["Plan zone G", plan],
    ["Plan de niveau 1", plan],
    ["Plan niveau 1 zone A", plan],
    ["Plan niveau 2 zone B", "Pente 1:100"],
    ["Plan niveau 2", plan],
    ["Plan niveau 3", "Échelle 1/100"],
  ];
  const files = sample.map(([name], i) => ({
    path: "Lot 21 Plomberie/" + name + ".pdf",
    size: 12,
    parts: [String(i === 4 ? 1 : i)],
  }));
  const signals: Signal[] = files.map((file, i) => ({
    ...identify(file.path, sample[i][1]),
    study: studyPdf(sample[i][0], [page(sample[i][1])], i === 6 ? 4 : 1),
  }));
  const lots = ["Lot 21 · Plomberie"];
  const rows = buildTriage(files, signals).rows.map((r) => presentRow(r, lots));
  const values = rows.map((r) => r.decision);
  values[4] = "keep";
  values[7] = "skip";
  values[9] = "reference";
  const frozen = JSON.stringify({ rows, values });
  const results = adviseReading(rows, planReadingOrder(rows, lots, values), values);
  expect(results.map((r) => r.advice?.role)).toEqual([
    "cross_check",
    "measure",
    "cross_check",
    "cross_check",
    "consult",
    "review",
    "consult",
    undefined,
    "consult",
    "consult",
    "cross_check",
    "measure",
    "consult",
    "measure",
    "consult",
  ]);
  expect(results[1].advice?.sources.join(" ")).toContain("p. 1 · Plan d’implantation · 1/50");
  expect(JSON.stringify({ rows, values })).toEqual(frozen);
});
