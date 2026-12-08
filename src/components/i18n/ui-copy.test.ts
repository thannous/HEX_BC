import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const requireFromProject = createRequire(path.join(process.cwd(), "package.json"));
const { inspect } = requireFromProject("./scripts/i18n/ui-copy.cjs") as {
  inspect(source: string, path: string): { messages: string[]; code: string };
};
const catalogue = requireFromProject("./scripts/i18n/catalogue.cjs") as {
  uiMessages(): string[];
  uiSourceFiles(): string[];
  missingKeys(dict: Record<string, string>, messages: string[]): string[];
  MISSING_HELP: string;
};
it("ships the same interface keys in all fifteen translated catalogs", () => {
  const keys = catalogue.uiMessages();
  const locales = ["de", "en", "es", "hi", "it", "ja", "ko", "ms", "nl", "pl", "pt-BR", "ru", "ta", "vi", "zh-Hans"];
  const catalogs = Object.fromEntries(locales.map((locale) => [locale, JSON.parse(
    readFileSync(path.resolve("public/locales/ui", locale + ".json"), "utf8"),
  ) as Record<string, string>]));
  // One failure names every locale and key to translate, with the commands that fill them.
  expect(
    Object.fromEntries(locales.map((locale) => [locale, catalogue.missingKeys(catalogs[locale], keys)]).filter(([, missing]) => missing.length)),
    catalogue.MISSING_HELP,
  ).toEqual({});
  for (const locale of locales) {
    const dict = catalogs[locale];
    for (const symbol of ["m", "mm", "mm (", "m²", "/h)"]) expect(dict[symbol], locale).toBe(symbol);
    for (const token of ["{lignes}", "{désignation}", "{conditionnement}", "E", "I", "V", "F2"]) {
      expect(dict[token], locale).toBe(token);
    }
    expect(dict["FO HT"], locale).not.toBe(dict["MO HT"]);
    expect(dict.Qte, locale).toBe(dict["Qté"]);
    for (const key of ["Modifier la ligne {number}", "{field}, ligne {number}", "Arrondir à {count} {pack} ({amount})"]) {
      expect(dict[key].match(/\{\w+\}/g)?.sort(), locale).toEqual(key.match(/\{\w+\}/g)?.sort());
    }
    expect(dict["P.U. HT"], locale).toBe(dict["PU HT"]);
    expect(dict.EUR, locale).toBe("EUR");
    for (const example of ["CU.TU.100", "Tub.I4S.50", "MAC-CLOI-048", "STALE_PRICE_DAYS"]) {
      expect(dict["Ex. " + example], locale).toContain(example);
    }
    if (locale === "en") {
      expect([dict["FO HT"], dict["MO HT"]]).toEqual(["Materials excl. tax", "Labour excl. tax"]);
      expect(dict.Qte).toBe("Qty");
      expect([dict.Calques, dict.Mètres, dict.Centimètres]).toEqual(["Layers", "Metres", "Centimetres"]);
      expect(dict["Sous-ouvrages"]).toBe("Subassemblies");
      expect(dict["Chargement…"]).toBe("Loading…");
      expect(dict["Chargement des indices…"]).toBe("Loading material price indices…");
      expect(dict["Chargement des modèles d’IA…"]).toBe("Loading AI models…");
      expect(dict["Chargement des modèles…"]).toBe("Loading templates…");
    }
    if (locale === "es") expect(dict["Aucun ouvrage disponible"]).toBe("No hay unidades de obra disponibles");
    if (locale === "de") expect(dict.Conditionnement).toBe("Verpackungseinheit");
    if (locale === "zh-Hans") expect([dict.Conditionnement, dict.Lignes]).toEqual(["包装单位", "明细行"]);
    if (locale === "ru") expect(dict.Référence).toBe("Код");
    if (locale === "it") expect(dict["Sous-ouvrages"]).toBe("Sottolavorazioni");
    const profiles = "Profils successifs · abscisse (m), surface de déblai (m²), surface de remblai (m²)";
    expect(dict[profiles], locale).not.toBe(profiles);
    expect(dict[profiles].match(/\(m²?\)/g), locale).toEqual(["(m)", "(m²)", "(m²)"]);
    for (const key of ["Déblai (m³)", "Remblai (m³)", "Excédent de déblai (m³)"]) {
      expect(dict[key], locale).not.toBe(key);
      expect(dict[key], locale).toContain("(m³)");
    }
    for (const [count, key] of [
      [1, "{count} ligne sans taux horaire. Son coût de main-d’œuvre reste à chiffrer."],
      [2, "{count} lignes sans taux horaire. Leur coût de main-d’œuvre reste à chiffrer."],
    ] as const) {
      expect(dict[key]?.match(/\{count\}/g), locale).toHaveLength(1);
      if (locale === "en") expect(dict[key].replace("{count}", String(count))).toBe(
        count === 1 ? "1 line has no hourly rate. Its labour cost is still unpriced." : "2 lines have no hourly rate. Their labour costs are still unpriced.",
      );
    }
    expect(dict["Choisissez un PDF de 2 à 1 000 pages."], locale).not.toBe("Choisissez un PDF de 2 à 1 000 pages.");
    expect(dict).not.toHaveProperty("MergeOne");
    for (const label of ["contribution(s) reportée(s) ·", "colonne(s) associée(s) automatiquement."]) {
      expect(dict[label], locale).not.toBe(label);
    }
    const hourly = "Heures MO : heures par unité (h/u)";
    expect(dict[hourly], locale).not.toBe(hourly);
    expect(dict[hourly], locale).toContain("h/u");
    expect(dict.brouillon, locale).toBe(dict.Brouillon);
    for (const key of ["{count} point bloque la remise", "{count} points bloquent la remise"]) {
      expect(dict[key], locale).not.toBe(key);
      expect(dict[key]?.match(/\{count\}/g), locale).toHaveLength(1);
    }
    expect(dict["PU HT :"], locale).toBe(dict["PU HT"] + " :");
    expect(dict["Prix unitaire HT (EUR)"], locale).toBe(dict["Prix unitaire HT"] + " (EUR)");
  }
});

it("runs on every pull request that changes a source the catalogue reads", () => {
  const { isCatalogueInput, LABEL_FILES } = requireFromProject("./scripts/i18n/catalogue-inputs.cjs") as {
    isCatalogueInput(file: string): boolean;
    LABEL_FILES: string[];
  };
  // scripts/ci-vitest-plan.mjs adds this file to a pull request's jsdom run through isCatalogueInput.
  const unselected = [...catalogue.uiSourceFiles(), ...LABEL_FILES, "public/locales/ui/de.json", "scripts/i18n/ui-copy.cjs"]
    .filter((file) => !isCatalogueInput(file));
  expect(unselected).toEqual([]);
});

it("translates announced loading labels while preserving dynamic dossier content", () => {
  const { code, messages } = inspect(
    'export function Status({name}){return <><LoadingState label="Chargement de l’historique…"/><LoadingState label={name}/></>}',
    "/src/components/Example.tsx",
  );
  expect(messages).toContain("Chargement de l’historique…");
  expect(code).toContain('label={<M1UiText value={"Chargement de l’historique…"}');
  expect(code).toContain("label={name}");
});
it("keeps contact addresses, URLs and product names as written on a drawing", () => {
  const source = '<p>MergeOne<a href="mailto:plan@example.org">plan@example.org</a><input placeholder="a@example.org, b@example.org"/><code>https://example.org</code><span>https://example.org</span></p>';
  expect(inspect(source, "/src/components/Example.tsx")).toEqual({ code: source, messages: [] });
});
it("preserves executable template variables and physical key names in the components that display them", () => {
  for (const [file, fixed] of [
    ["material-requests/ConsultationTemplateEditor", ["{lignes}", "{désignation}", "{conditionnement}"]],
    ["takeoff/review/TargetedReviewDecision", ["E", "V", "I", "F2"]],
  ] as const) {
    const name = path.resolve("src/components", file + ".tsx");
    const { code, messages } = inspect(readFileSync(name, "utf8"), name);
    for (const value of fixed) {
      expect(messages).not.toContain(value);
      expect(code).toContain(value.startsWith("{") ? JSON.stringify(value) : "<Key>" + value + "</Key>");
    }
  }
});
it("collects whole sentences with named quantities from server or client controls", () => {
  const { messages } = inspect(
    '<UiText value={n > 1 ? "{count} points bloquent la remise" : "{count} point bloque la remise"} values={{ count: n }} />',
    "/src/components/Example.tsx",
  );
  expect(messages).toEqual(expect.arrayContaining(["{count} points bloquent la remise", "{count} point bloque la remise"]));
});
it("marks interface literals, preserving entered data, scripts, submission values and render callbacks", () => {
  const prior =
    '"use client"; export function Page({project}:{project:string}){return <><Script>{\`window.foo=1\`}</Script><p>{project} · En attente</p><input placeholder="Rechercher" value={project}/><select><option>Valeur métier</option><option value="quoted">Choisir</option></select></>}';
  const result = inspect(prior, "/src/components/Example.tsx");
  expect(result.messages).toEqual(expect.arrayContaining(["· En attente", "Rechercher", "Choisir"]));
  expect(result.messages).not.toContain("window.foo=1");
  expect(result.messages).not.toContain("Valeur métier");
  expect(result.code).toContain("{project}");
  expect(result.code).toContain('value="quoted"');
  expect(result.code).toContain("value={project}");
  const tree = ts.createSourceFile(
    "example.tsx",
    result.code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  expect(
    ts.transpileModule(tree.text, {
      fileName: "example.tsx",
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX },
      reportDiagnostics: true,
    }).diagnostics,
  ).toHaveLength(0);
});

it("passes a serializable control key from server modules", () => {
  const result = inspect(
    'import {Input} from "@/components/ui/input"; export function Page(){return <Input placeholder="Filtrer"/>}',
    "/src/app/example/page.tsx",
  );
  expect(result.code).toContain('M1UiFormControl tag="Input"');
  expect(result.code).not.toContain("tag={Input}");
  expect(result.code).toContain("ui-form-control");
});

it("keeps JSX punctuation, source IDs and user-supplied names intact", () => {
  const { code, messages } = inspect(
    'const PAGE_TITLE="Mon profil"; export function Page({project}){return <><PageHeader title={PAGE_TITLE} description={project}/><PageSection title="Mon dossier"><p>&laquo; Choix &raquo; &#x2191;</p><kbd>&uarr;&darr;</kbd></PageSection></>}',
    "/src/app/example/page.tsx",
  );
  expect(messages).toEqual(expect.arrayContaining(["« Choix » ↑", "Mon profil", "Mon dossier"]));
  expect(code).toContain("<kbd>&uarr;&darr;</kbd>");
  expect(code).toContain('title="Mon dossier" headingContent={');
  expect(code).toContain("description={project}");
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
