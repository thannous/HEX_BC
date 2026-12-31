import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { UiLanguageProvider } from "@/components/i18n/ui-copy";
import { describeTakeoffLaunchReason } from "@/lib/takeoff/launch-request";
import { TakeoffReasonText, uiTakeoffReason } from "./TakeoffReasonText";

// The interface is French-only: the server writes a request's reason in French, with the documents it names, and the
// screen shows it as written. Any other text stays as written too.
it("says a takeoff reason with plain punctuation, the document's name kept", () => {
  const reason = describeTakeoffLaunchReason("PLAN_COPY_MISSING", [{ id: "p1", name: "Plan RDC.pdf" }]);
  render(<UiLanguageProvider><p><TakeoffReasonText message={reason} /></p><p><TakeoffReasonText message="Analyse annulée." /></p></UiLanguageProvider>);
  expect(screen.getByText(reason)).toBeTruthy();
  expect(reason).toContain("Plan RDC.pdf");
  expect(screen.getByText("Analyse annulée.")).toBeTruthy();
  // Said outside a render (a toast, an error kept in state), the same sentence.
  const running = describeTakeoffLaunchReason("ANOTHER_ANALYSIS_RUNNING");
  expect(uiTakeoffReason(running)).toBe("Une autre analyse de l'affaire est en cours.");
});
