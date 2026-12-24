import { describe, expect, it } from "vitest";
import { takeoffPreparationSchema } from "@/lib/takeoff/preparation";
import { confirmedPreparationFixture } from "@/lib/takeoff/preparation.test-utils";
import { assertTakeoffPreparationProcessing } from "@/lib/takeoff/preparation-processing-server";

describe("confirmed takeoff processing choices", () => {
  it("reads old drafts as unset without inventing a level or explicit provider", () => {
    const legacy = { ...confirmedPreparationFixture().preparation };
    Reflect.deleteProperty(legacy, "processing");
    const preparation = takeoffPreparationSchema.parse(legacy);
    expect(preparation.processing).toEqual({ level: null, provider: "auto" });
    expect(takeoffPreparationSchema.parse({ ...legacy, processing: null }).processing).toEqual({ level: null, provider: "auto" });
    expect(() => assertTakeoffPreparationProcessing(preparation, { level: "B", provider: "auto" })).toThrow("Choisissez le niveau");
  });

  it.each(["B", "C"] as const)("keeps level %s and explicit ChatGPT through serialization and reload", (level) => {
    const preparation = confirmedPreparationFixture().preparation;
    preparation.processing = { level, provider: "chatgpt" };
    const reloaded = takeoffPreparationSchema.parse(JSON.parse(JSON.stringify(preparation)));
    expect(reloaded.processing).toEqual({ level, provider: "chatgpt" });
    expect(() => assertTakeoffPreparationProcessing(reloaded, { level, provider: "chatgpt" })).not.toThrow();
    expect(() => assertTakeoffPreparationProcessing(reloaded, { level: level === "B" ? "C" : "B", provider: "chatgpt" })).toThrow("réglages de traitement");
    expect(() => assertTakeoffPreparationProcessing(reloaded, { level, provider: "gemini" })).toThrow("réglages de traitement");
  });
});
