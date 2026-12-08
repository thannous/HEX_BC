import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { UiLanguageProvider } from "@/components/i18n/ui-copy";
import { PAGE_TOOL_ACTIVITY_LABELS } from "@/lib/assistant/page-tool-activity";
import { FailedReadings, ReadingLine } from "./AssistantAnswer";

it("renders the page tools' activity in French in the reading line and under a refused reading", () => {
  render(
    <UiLanguageProvider>
      <ReadingLine text={PAGE_TOOL_ACTIVITY_LABELS.surfaceRead + "…"} />
      <FailedReadings activity={[{ name: "proposer_reperes_metre", activity: PAGE_TOOL_ACTIVITY_LABELS.countExample, ok: false }]} />
    </UiLanguageProvider>,
  );
  expect(screen.getByTestId("assistant-reading")).toHaveTextContent("Lecture de la surface mesurée…");
  expect(screen.getByTestId("assistant-activity")).toHaveTextContent("Proposition d’un symbole d’exemple (refusée)");
});

it("keeps the French activity as written when rendered directly", () => {
  render(<ReadingLine text={PAGE_TOOL_ACTIVITY_LABELS.countSheet + "…"} />);
  expect(screen.getByTestId("assistant-reading")).toHaveTextContent("Lecture de la feuille de comptage…");
});
