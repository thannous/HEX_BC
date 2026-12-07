import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";

import { DoorScheduleReview } from "@/components/takeoff/review/DoorScheduleReview";
import { LanguagePicker } from "./LanguagePicker";
import { languageNames, UiLanguageProvider } from "./ui-copy";

it("keeps the sample door, its two leaves and six hinges linked when the user copies the localized examples", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    const file = resolve("public", "." + url);
    return new Response(readFileSync(file, "utf8"));
  });
  try {
    render(<UiLanguageProvider><LanguagePicker /><DoorScheduleReview marks={["P01"]} source="Doors.pdf" /></UiLanguageProvider>);
    const schedule = screen.getByLabelText(/^Nomenclature ·/) as HTMLTextAreaElement;
    const hardware = screen.getByLabelText(/^Ensembles ·/) as HTMLTextAreaElement;
    for (const language of Object.keys(languageNames)) {
      fireEvent.change(screen.getByRole("combobox"), { target: { value: language } });
      await waitFor(() => expect(document.documentElement.lang).toBe(language));
      expect(schedule.placeholder).toBe("P01;2;Q1");
      const [set, part, perOpening, perLeaf] = hardware.placeholder.split(";");
      expect([set, perOpening, perLeaf]).toEqual(["Q1", "0", "3"]);
      fireEvent.change(schedule, { target: { value: schedule.placeholder } });
      fireEvent.change(hardware, { target: { value: hardware.placeholder } });
      fireEvent.click(screen.getByRole("button", { name: "Rapprocher portes et quincaillerie" }));
      expect(screen.getByText("1 ouverture(s) · 2 vantail(aux) identifiés")).toBeTruthy();
      expect(screen.getByText(part + " · 6")).toBeTruthy();
    }
  } finally {
    vi.unstubAllGlobals();
    localStorage.removeItem("mergeone.ui.language");
  }
});
