import { render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { UiLanguageProvider } from "@/components/i18n/ui-copy";
import { PAGE_TOOL_ACTIVITY_LABELS } from "@/lib/assistant/page-tool-activity";
import { FailedReadings, ReadingLine } from "./AssistantAnswer";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem("mergeone.ui.language");
});

it("translates the page tools' activity in the reading line and under a refused reading", async () => {
  vi.stubGlobal("fetch", async (url: string) => new Response(readFileSync(resolve("public", "." + url), "utf8")));
  localStorage.setItem("mergeone.ui.language", "en");
  render(
    <UiLanguageProvider>
      <ReadingLine text={PAGE_TOOL_ACTIVITY_LABELS.surfaceRead + "…"} />
      <FailedReadings activity={[{ name: "proposer_reperes_metre", activity: PAGE_TOOL_ACTIVITY_LABELS.countExample, ok: false }]} />
    </UiLanguageProvider>,
  );
  await waitFor(() => expect(document.documentElement.lang).toBe("en"));
  expect(screen.getByTestId("assistant-reading")).toHaveTextContent("Reading the measured surface…");
  expect(screen.getByTestId("assistant-activity")).toHaveTextContent("Proposing an example symbol (refused)");
});

it("keeps the French activity as written when the interface is in French", () => {
  render(<ReadingLine text={PAGE_TOOL_ACTIVITY_LABELS.countSheet + "…"} />);
  expect(screen.getByTestId("assistant-reading")).toHaveTextContent("Lecture de la feuille de comptage…");
});
