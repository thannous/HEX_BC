// What a plan or a model of the dossier gives one poste: the lines in its unit, the closest to its name first, as the
// sheet its survey is chosen from.

import { surveyCsv, type CadSurvey } from "@/lib/cad/survey";
import { bimSurveySearchText, bimSurveyUnitKey } from "./bim-survey";

/** A DWG and a DXF are drawings, an IFC a model: the originals whose quantities MergeOne reads. */
export const isSurveyedModel = (fileName: string) => /\.(?:dwg|dxf|ifc)$/i.test(fileName.trim());

const EMPTY = new Set(["au", "de", "du", "en", "et", "la", "le", "ou", "un", "des", "les", "par", "pour", "sur", "une"]);
/** « Radiateurs » is « Radiateur ». Two letters are often a network, « EF », and two figures a size. */
const wordsOf = (text: string) => bimSurveySearchText(text).split(" ")
  .filter((word) => word.length > 1 && !EMPTY.has(word))
  .map((word) => (word.length > 3 ? word.replace(/[sx]$/, "") : word));

export function modelSurveySheet(survey: Pick<CadSurvey, "objects" | "runs">, poste: { label: string; unit: string | null }): { csv: string; lines: number; metres: boolean } {
  const wanted = new Set(wordsOf(poste.label)), unit = poste.unit?.trim() ? bimSurveyUnitKey(poste.unit) : null;
  // A word half the lines share, « acier », says less than one a single line has, « radiateur ».
  const closest = <T>(rows: readonly T[], textOf: (row: T) => string) => {
    const read = rows.map((row) => ({ row, words: [...new Set(wordsOf(textOf(row)))].filter((word) => wanted.has(word)) }));
    const lines = new Map<string, number>();
    for (const { words } of read) for (const word of words) lines.set(word, (lines.get(word) ?? 0) + 1);
    const near = (words: string[]) => words.reduce((sum, word) => sum + 1 / lines.get(word)!, 0);
    return read.sort((a, b) => near(b.words) - near(a.words)).map(({ row }) => row);
  };
  const runs = unit === null || unit === bimSurveyUnitKey("m") ? closest(survey.runs, ({ network, nature, size }) => `${network} ${nature} ${size}`) : [];
  const objects = unit === null || unit === bimSurveyUnitKey("u") ? closest(survey.objects, ({ name, nature }) => `${name} ${nature}`) : [];
  return { csv: surveyCsv({ runs, objects }), lines: runs.length + objects.length, metres: runs.length > 0 };
}
