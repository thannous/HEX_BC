import { expect, it } from "vitest";
import { itemOnReadingFile, manifestReadingFiles, tracedReadingFiles } from "./plan-reading-provenance";

const a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
it("retrouve les deux PDF du groupe par la provenance des lignes et des pages", () => {
  const traces = [
    { plan_file_id: a, source_file_name: "Est.pdf" },
    { plan_file_id: b, source_file_name: null },
    { plan_file_id: null, source_file_name: "Nom en double.pdf" },
  ];
  const when = "2026-04-04T00:00:00Z";
  const files = [
    { id: a, createdAt: when, names: ["Est.pdf", "Nom en double.pdf"] },
    { id: b, createdAt: when, names: ["Ouest.pdf", "Nom en double.pdf"] },
  ];
  expect(tracedReadingFiles(traces, files, when).files.map((f) => f.id)).toEqual([a, b]);
  expect(tracedReadingFiles([traces[2]], files, when)).toEqual({ files: [], unknown: new Set([a,b]) });
  expect(manifestReadingFiles([{ plan_file_id: b, name: "Ouest.pdf", pages: [2] }])).toEqual([
    { id: b, name: "Ouest.pdf", pages: [2] },
  ]);
});
it("une revue de plan respecte la copie avant le nom, même dans une lecture groupée", () => {
  const file = { id: b, name: "Ouest.pdf" };
  expect(
    itemOnReadingFile(
      {
        metadata: { source_document: { kind: "plan_file", plan_file_id: a } },
        source_file_name: "Ouest.pdf",
      },
      file,
    ),
  ).toBe(false);
  expect(itemOnReadingFile({ metadata: { source_document: { kind: "plan_file", plan_file_id: b } } }, file)).toBe(true);
  expect(itemOnReadingFile({ source_file_name: "Ouest.pdf" }, file)).toBe(true);
  expect(itemOnReadingFile({ source_file_name: "Ouest.pdf" }, { ...file, name: null })).toBe(false);
});

it("une nouvelle copie homonyme reste de couverture inconnue si le PDF lu a disparu", () => {
  const name = "Feuille.pdf";
  const trace = [{ plan_file_id: null, source_file_name: name }];
  const job = "2026-04-02T00:00:00Z";
  const old = { id: a, names: [name], createdAt: "2026-04-01T00:00:00Z" };
  const later = { id: b, names: [name], createdAt: "2026-04-03T00:00:00Z" };
  expect(tracedReadingFiles(trace, [later], job)).toEqual({ files: [], unknown: new Set([b]) });
  expect(tracedReadingFiles(trace, [old, later], job)).toEqual({
    files: [{ id: a, name, pages: [] }], unknown: new Set([b]),
  });
});
