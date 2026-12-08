import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { LanguagePicker } from "@/components/i18n/LanguagePicker";
import { UiLanguageProvider } from "@/components/i18n/ui-copy";
import { describeTakeoffLaunchReason } from "@/lib/takeoff/launch-request";
import { TakeoffReasonText, uiTakeoffReason } from "./TakeoffReasonText";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem("mergeone.ui.language");
});

// The server writes a request's reason in French, with the documents it names; a member reading another language reads
// it in that language, the names as they are in the dossier. Any other text stays as written.
it("says a takeoff reason in the chosen language, the document's name kept", async () => {
  vi.stubGlobal("fetch", async (url: string) => new Response(readFileSync(resolve("public", "." + url), "utf8")));
  const reason = describeTakeoffLaunchReason("PLAN_COPY_MISSING", [{ id: "p1", name: "Plan RDC.pdf" }]);
  render(<UiLanguageProvider><LanguagePicker /><p><TakeoffReasonText message={reason} /></p><p><TakeoffReasonText message="Analyse annulée." /></p></UiLanguageProvider>);
  expect(screen.getByText(reason)).toBeTruthy();

  fireEvent.change(screen.getByRole("combobox"), { target: { value: "es" } });
  await waitFor(() => expect(document.documentElement.lang).toBe("es"));
  const spanish = "Copia de trabajo ausente o ilegible para « Plan RDC.pdf ». Haga accesible el documento o retírelo del expediente.";
  expect(screen.getByText(spanish)).toBeTruthy();
  expect(screen.getByText("Analyse annulée.")).toBeTruthy();
  // Said outside a render (a toast, an error kept in state), in the same language.
  expect(uiTakeoffReason(describeTakeoffLaunchReason("ANOTHER_ANALYSIS_RUNNING"))).toBe("Hay otro análisis del proyecto en curso.");
});
