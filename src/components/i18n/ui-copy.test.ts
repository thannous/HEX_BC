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

// The affaire pages' frame and the overview's figures: a page's title and its line under the head are translated like
// a PageHeader's, and the counted texts of the overview's steps and the takeoff zone are catalogue keys, their
// placeholders kept in every language.
it("translates the affaire pages' head and the overview's counted texts", () => {
  const { code, messages } = inspect(
    'export function Page({ name }){return <AffairePageHead projectId="p" projectName={name} title="Plans" facts="Rangez les plans." />}',
    "/src/app/example/page.tsx",
  );
  expect(messages).toEqual(expect.arrayContaining(["Plans", "Rangez les plans."]));
  expect(code).toContain('title={<M1UiText value={"Plans"}');
  expect(code).toContain("projectName={name}");
  const keys = catalogue.uiMessages();
  const counted = ["{count} écarts à trancher", "{count} postes à valider", "{count} questions ouvertes", "{count} postes retenus sur {listed}",
    "Quantités de {count} plans à valider", "Arrêtée le {date}", "{count} plans", "Plan {rank}", "Revoir {name}", "Revoir le dernier plan lu"];
  expect(counted.filter((key) => !keys.includes(key))).toEqual([]);
  const english = JSON.parse(readFileSync(path.resolve("public/locales/ui/en.json"), "utf8")) as Record<string, string>;
  for (const key of counted) expect(english[key].match(/\{\w+\}/g)?.sort(), key).toEqual(key.match(/\{\w+\}/g)?.sort());
});

// A takeoff's reasons travel as the French sentence the server writes (launch-reason-copy.ts): each text they are
// written from is a catalogue key, so that the screen can say them in the member's language.
it("collects the takeoff's reason sentences as catalogue keys", () => {
  const keys = catalogue.uiMessages();
  const reasons = ["Copie de travail manquante ou illisible pour {names}. Rendez la pièce accessible ou retirez-la du dossier.",
    "Les plans {names} dépassent les limites d’une lecture contre la liste des postes. {bounds}",
    "Lecture de {items} sur {plans} : {calls}, environ {duration} sur un Mac.", "{count} postes", "{count} appels de lecture",
    "Trop d’analyses en cours ou récentes sur ce forfait. Le métré démarrera dès que possible.",
    "Une limite de cette demande payée avec la clé API OpenAI est atteinte. Le motif est indiqué sur chaque plan.",
    "Forfait ChatGPT non connecté. Reprenez la demande avec la source IA choisie.",
    "{withoutCopy} : l’analyse se relance quand ces plans ont de nouveau leur copie.", "{names} n’est plus dans les plans de l’affaire"];
  expect(reasons.filter((key) => !keys.includes(key))).toEqual([]);
});
