import { expect, it } from "vitest";
import { documentReading } from "./document-reading";
import type { DossierDocument } from "./document-triage";
import { createEmptyAffaireIntakeExtractedMetadata } from "./intake";

const file: DossierDocument = {
  documentId: "demo", fileName: "Atelier.pdf", confidence: 1, detectedCategory: "plans",
  classificationStatus: "classified", classificationSource: "manual", issues: [],
  extractedMetadata: { ...createEmptyAffaireIntakeExtractedMetadata(), drawingView: { kind: "coupe", manual: true } },
};

it("uses reading evidence, never a validation, a cover hint or the launch alone", () => {
  expect(documentReading({ ...file, analysisLaunched: true })).toBe("unread");
  expect(documentReading({ ...file, issues: ["Analyse IA en cours."] })).toBe("reading");
  expect(documentReading({ ...file, issues: ["Analyse IA en cours."], classificationUpdatedAt: "2001-01-01" })).toBe("failed");
  expect(documentReading({ ...file, transcriptionStatus: "completed" })).toBe("completed");
  expect(documentReading({ ...file, transcriptionStatus: "failed" })).toBe("failed");
  expect(documentReading({ ...file, transcriptionStatus: "partial" })).toBe("partial");
  expect(documentReading({ ...file, extractedMetadata: { ...file.extractedMetadata, drawingPartial: true } })).toBe("partial");
  const mail = { ...file, fileName: "A.eml", extractedMetadata: { ...file.extractedMetadata, mailFindings: [] } };
  expect(documentReading(mail)).toBe("completed");
  expect(documentReading({ ...mail, issues: ["Lecture limitée aux 12 000 premiers caractères du courriel."] })).toBe("partial");
  expect(documentReading({ ...mail, extractedMetadata: { ...mail.extractedMetadata, contentReading: { status: "failed" } } })).toBe("failed");
});
