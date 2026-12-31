import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { callOpenAiDecisions, getOpenAiDecisionsCapability } from "@/lib/ai/decisions";
import { callStructuredAi } from "@/lib/ai/structured-ai";
import { validateFileForUpload } from "@/lib/file-validation";
import { affaireSelectionError, createEmptyAffaireIntakeExtractedMetadata, getAffaireIntakeAllowedMimeTypes,
  inferAffaireIntakeMimeType, normalizeAffaireIntakeExtractedMetadata } from "./intake";
import { classifyAffaireIntakeDocument } from "./intake-classification";
import { readPowerPoint } from "./intake-powerpoint";
import { buildAffaireIntakeReanalysisUpdate } from "./intake-reanalysis";
import { __securityTesting__ } from "./intake-upload-server";

vi.mock("@/lib/ai/structured-ai", () => ({ callStructuredAi: vi.fn() }));
vi.mock("@/lib/ai/decisions", () => ({ getOpenAiDecisionsCapability: vi.fn(), callOpenAiDecisions: vi.fn() }));

const original = readFileSync("e2e/fixtures/phasage-fictif.pptx");
const input = { fileName: "Phasage.PPTX", mimeType: inferAffaireIntakeMimeType("Phasage.PPTX")!, bytes: new Uint8Array(original).buffer };
const first = "ppt/slides/slide1.xml";
const second = "ppt/slides/slide2.xml";
function modified(changes: Record<string, (xml: string) => string>) {
  const zip = unzipSync(original);
  for (const [part, update] of Object.entries(changes)) zip[part] = strToU8(update(strFromU8(zip[part])));
  return new Uint8Array(zipSync(zip)).buffer;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MERGEONE_INTAKE_DECISIONS", "0");
});
afterEach(() => { vi.unstubAllEnvs(); });

it("accepts PowerPoint at creation and stores original bytes under the private bucket's binary type", async () => {
  for (const ext of ["PPTX", "ppt"]) {
    const name = "Phasage." + ext;
    const mimeType = inferAffaireIntakeMimeType(name)!;
    const allowedMimeTypes = [...getAffaireIntakeAllowedMimeTypes(name)];
    for (const type of [mimeType, "", "application/octet-stream"]) {
      const file = new File([original], name, { type });
      expect(affaireSelectionError([file])).toBe("");
      expect(validateFileForUpload(file, { allowedMimeTypes }).valid).toBe(true);
      const stored = __securityTesting__.toStoredUpload(file);
      expect(stored.mimeType).toBe(mimeType);
      expect(stored.body.type).toBe("application/octet-stream");
      expect(Buffer.from(await stored.body.arrayBuffer()).equals(original)).toBe(true);
    }
    expect(allowedMimeTypes).not.toContain("application/pdf");
  }
  expect(affaireSelectionError([{ name: "Macros.pptm", size: 12 }])).not.toBe("");
  expect(getAffaireIntakeAllowedMimeTypes("notice.pdf")).not.toContain(input.mimeType);
});

it("links a real table and a plan to their slide, filters invented pages and preserves manual choices", async () => {
  const run = vi.fn().mockResolvedValue({ data: { documentKind: "plans", confidence: .9, issues: [],
    extractedMetadata: { ...createEmptyAffaireIntakeExtractedMetadata(), drawingNotes: [
      { page: 2, text: "Sens de circulation vers l'atelier" }, { page: 3, text: "Intrus" },
    ] } } });
  const gate = vi.fn();
  const classification = await classifyAffaireIntakeDocument({ ...input, beforeProviderCall: gate, ai: { source: "personal_api_key", run } });
  expect(run).toHaveBeenCalledOnce();
  const [stage, options] = run.mock.calls[0];
  expect(stage).toBe("classification");
  expect(gate).toHaveBeenCalledOnce();
  expect(options.beforeSend).toBe(gate);
  expect(options.prompt).toContain("numéro de diapositive");
  expect(options.files.map((file: { mimeType: string }) => file.mimeType)).toEqual(["text/plain", "image/jpeg"]);
  const text = Buffer.from(options.files[0].data, "base64").toString();
  expect(text).toContain("Image 1 = diapositive 2");
  expect(text).toContain("Diapositive 1\nAtelier des lucioles");
  expect(text).toContain("Pose | Zone Est | 12 juin");
  expect(text).toContain("Accès par la cour");
  expect(Buffer.from(options.files[1].data, "base64").readUInt16BE()).toBe(0xffd8);
  const { values } = buildAffaireIntakeReanalysisUpdate({ classification, preserveManualClassification: true,
    document: { document_kind: "annexes", extracted_metadata: createEmptyAffaireIntakeExtractedMetadata() }, now: new Date().toISOString() });
  expect(values).not.toHaveProperty("document_kind");
  const metadata = normalizeAffaireIntakeExtractedMetadata(values.extracted_metadata);
  expect(metadata.drawingNotes).toBeUndefined();
  expect(metadata.presentation?.slides).toMatchObject([{ number: 1, observations: [] },
    { number: 2, observations: ["Sens de circulation vers l'atelier"] }]);
});

it("uses the relationship order and excludes hidden objects, slides and unrelated media", async () => {
  const deck = await readPowerPoint(modified({
    "ppt/presentation.xml": xml => xml.replace(/(<p:sldId [^>]+>)(<p:sldId [^>]+>)/, "$2$1"),
    [first]: xml => xml.replace("<p:sld ", '<p:sld show="0" '),
    [second]: xml => xml.replace("<p:nvPicPr><p:cNvPr ", '<p:nvPicPr><p:cNvPr hidden="1" ')
      .replace("<p:nvSpPr><p:cNvPr ", '<p:nvSpPr><p:cNvPr hidden="true" '),
  }), true);
  expect(deck.presentation.slides.map(s => s.number)).toEqual([1]);
  expect(deck.text).toContain("Zone Est");
  expect(deck.text).not.toMatch(/lucioles|Accès par la cour/);
  expect(deck.images).toEqual([]);
  expect(deck.issues.join(" ")).toContain("partielle");
});

it("keeps local text under rules only and excludes all images when scan reading is off", async () => {
  const run = vi.fn();
  const result = await classifyAffaireIntakeDocument({ ...input, ai: { source: "rules_only", run } });
  expect(result.result.extractedMetadata.presentation?.slides[1].text).toContain("Zone Est");
  expect(run).not.toHaveBeenCalled();
  expect(callStructuredAi).not.toHaveBeenCalled();
  const deck = await readPowerPoint(input.bytes, false);
  expect(deck.images).toEqual([]);
  expect(deck.issues.join(" ")).toContain("uniquement");
});

it("sends a bounded sample to Decisions with the same slide numbers, never the Office binary", async () => {
  vi.stubEnv("MERGEONE_INTAKE_DECISIONS", "1");
  vi.mocked(getOpenAiDecisionsCapability).mockReturnValue({ status: "available" } as never);
  vi.mocked(callOpenAiDecisions).mockResolvedValue({ status: "available", answers: [{ name: "document_category", status: "answered", value: "annexes" }],
    provenance: { model: "fixture", request_fingerprint: "request" } } as never);
  const result = await classifyAffaireIntakeDocument({ ...input, decisionsContext: {
    owner: { tenantId: "tenant", userId: "user" }, projectId: "project", documentId: "doc", sourceVersion: "version" } });
  expect(callOpenAiDecisions).toHaveBeenCalledWith(expect.objectContaining({
    evidence: expect.objectContaining({ sampled_pages: [1, 2], text_excerpt: expect.stringContaining("Image 1 = diapositive 2") }),
    images: [expect.objectContaining({ mimeType: "image/jpeg" })],
  }));
  expect(callStructuredAi).not.toHaveBeenCalled();
  expect(result.result.extractedMetadata.presentation?.slides[1].text).toContain("Accès par la cour");
});

it("supports image-only slides without external reads or text invented from labels", async () => {
  const bytes = modified({ [first]: () => "<sld/>", [second]: xml => xml.replace(/<a:t>.*?<\/a:t>/g, "") });
  expect((await readPowerPoint(bytes, true)).images).toHaveLength(1);
  await expect(readPowerPoint(bytes, false)).rejects.toMatchObject({ code: "PPTX_IMAGES_ONLY" });
  const external = modified({ "ppt/slides/_rels/slide2.xml.rels": xml => xml.replace('Target="../media/image1.png"', 'Target="https://example.invalid/a.png" TargetMode="External"') });
  expect((await readPowerPoint(external, true)).images).toEqual([]);
});

it("bounds text, including labels used for positioning", async () => {
  const bytes = modified({ [first]: xml => xml.replace("Atelier des lucioles", "A".repeat(12001) + "OMIS") });
  const deck = await readPowerPoint(bytes, true);
  expect(deck.text).not.toMatch(/OMIS|Zone Est|Accès par la cour/);
  expect(deck.presentation.slides[0].text).toHaveLength(12000);
  expect(deck.issues.join(" ")).toContain("partielle");
});

it("refuses legacy, malformed, encrypted, unbounded and DTD documents before any provider call", async () => {
  const oversized = Buffer.from(original);
  oversized.writeUInt32LE(64 * 1024 ** 2, oversized.indexOf(Buffer.from("504b0102", "hex")) + 24);
  for (const [source, code] of [
    [{ ...input, fileName: "archive.ppt" }, "UNSUPPORTED_FORMAT"],
    [{ ...input, bytes: new ArrayBuffer(7) }, "PPTX_INVALID"],
    [{ ...input, bytes: new Uint8Array(Buffer.from("d0cf11e0a1b11ae1", "hex")).buffer }, "PPTX_PROTECTED"],
    [{ ...input, bytes: new Uint8Array(oversized).buffer }, "PPTX_LIMIT"],
    [{ ...input, bytes: modified({ [first]: () => "<!DOCTYPE sld><sld/>" }) }, "PPTX_INVALID"],
  ] as const) {
    const result = await classifyAffaireIntakeDocument(source);
    expect(result.analysisFailure).toMatchObject({ code, scope: "document" });
  }
  expect(callStructuredAi).not.toHaveBeenCalled();
  expect(callOpenAiDecisions).not.toHaveBeenCalled();
});
