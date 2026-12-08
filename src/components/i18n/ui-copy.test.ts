import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { LanguagePicker } from "./LanguagePicker";
import { isUiLanguage, languageNames, UiLanguageProvider, uiFill, uiString, UiText, useUiLanguage } from "./ui-copy";

const requireFromProject = createRequire(path.join(process.cwd(), "package.json"));
const { inspect } = requireFromProject("./scripts/i18n/ui-copy.cjs") as {
  inspect(source: string, path: string): { messages: string[]; code: string };
};
const catalogue = requireFromProject("./scripts/i18n/catalogue.cjs") as { uiMessages(): string[] };

function Probe() {
  const { language, text } = useUiLanguage();
  return createElement(
    "div",
    null,
    createElement("span", { "data-testid": "lang" }, language),
    createElement("span", { "data-testid": "text" }, text("Connexion")),
    createElement(
      "span",
      { "data-testid": "filled" },
      createElement(UiText, { value: "{count} points bloquent la remise", values: { count: 2 } }),
    ),
  );
}

it("keeps the interface French-only without exposing a language picker", () => {
  expect(Object.keys(languageNames)).toEqual(["fr"]);
  expect(isUiLanguage("fr")).toBe(true);
  expect(isUiLanguage("en")).toBe(false);
  expect(uiString("Bonjour")).toBe("Bonjour");
  expect(uiFill("Ligne {number}", { number: 3 })).toBe("Ligne 3");

  const { container } = render(
    createElement(UiLanguageProvider, null, createElement(LanguagePicker), createElement(Probe)),
  );

  expect(container.querySelector("select")).toBeNull();
  expect(screen.getByTestId("lang")).toHaveTextContent("fr");
  expect(screen.getByTestId("text")).toHaveTextContent("Connexion");
  expect(screen.getByTestId("filled")).toHaveTextContent("2 points bloquent la remise");
});
