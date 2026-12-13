import { readIndexedPlanFilename, readPlanFilenameRevision } from "./plan-revision-identity";

/** Present a visible reference and index without changing the source filename or the matching rules. */
export function planIndexLabel(fileName: string) {
  const stem = fileName.replace(/\.(?:pdf|dwg|dxf)$/iu, "");
  const [code, ...description] = stem.split(/\s+[-–—]\s+/u);
  const longCode = code.match(/^([\p{L}\d]+(?:_[\p{L}\d]+){2,}_([0-9]{3,6}))_([A-Z]\d{0,2}|\d{1,2})$/iu);
  if (longCode) return { reference: longCode[2], index: longCode[3].toUpperCase(), description: description.join(" – ") };
  const identity = readIndexedPlanFilename(code + ".pdf");
  const index = identity?.revision ?? readPlanFilenameRevision(code + ".pdf");
  return index ? { reference: identity?.number?.toUpperCase() ?? "", index, description: description.join(" – ") } : null;
}

export function labelledPlanFile(fileName: string) {
  const label = planIndexLabel(fileName);
  if (!label) return fileName;
  return [label.reference, `indice ${label.index}`, fileName].filter(Boolean).join(" · ");
}
