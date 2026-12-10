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
  const files = [
    { id: a, names: ["Est.pdf", "Nom en double.pdf"] },
    { id: b, names: ["Ouest.pdf", "Nom en double.pdf"] },
  ];
  expect(tracedReadingFiles(traces, files).map((f) => f.id)).toEqual([a, b]);
  expect(tracedReadingFiles([traces[2]], files)).toEqual([]);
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
