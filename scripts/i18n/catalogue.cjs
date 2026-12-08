/* eslint-disable @typescript-eslint/no-require-imports -- also invoked directly by the build toolchain */
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { inspect, isFixedReference } = require("./ui-copy.cjs");
const { SOURCE_DIRECTORIES, SOURCE_FILES, LABEL_FILES, CATALOGUE_DIRECTORY, LOCALES, isScannedSource } =
  require("./catalogue-inputs.cjs");

/** What a developer does when an interface text has no translation (shared by the CLI and ui-copy.test.ts). */
const MISSING_HELP =
  "Each French interface text needs a translation in the fifteen public/locales/ui catalogs: run " +
  "`node scripts/i18n/catalogue.cjs --missing tmp/ui-missing.json`, fill every empty locale of each key, then " +
  "`node scripts/i18n/catalogue.cjs --add tmp/ui-missing.json` (it checks placeholders and keeps the catalogs sorted).";

/** Repository-relative paths of the sources uiMessages() reads, label files aside. */
function uiSourceFiles(root = process.cwd()) {
  const files = [];
  for (const dir of SOURCE_DIRECTORIES) {
    for (const entry of fs.readdirSync(path.join(root, dir), { recursive: true }).sort()) {
      if (isScannedSource(entry)) files.push(path.posix.join(dir, entry.split(path.sep).join("/")));
    }
  }
  return [...files, ...SOURCE_FILES];
}

function uiMessages(root = process.cwd()) {
  const keys = new Set(["Langue de l’interface", "Impossible de charger la langue.", "Remise de l’offre", "Projection 3D des ouvrages mesurés", "Ouvrir le menu principal",
    "Géométrie, source ou échelle à vérifier.", "La quantité retenue diffère de la géométrie mesurée.",
    "L’échelle physique du nouvel indice reste à vérifier.", "Tracé hors du nouveau cadre.",
    "Modification sur le tracé ou dans la zone.", "mur", "cloison", "retombée", "comptoir",
    "panneau de chambre froide", "à revoir", "plafond", "gaine", "Plans", "BPU / DQE", "Annexes", "Emails / courriers", "À classer",
    ...LABEL_FILES.flatMap((file) => Object.values(require(path.join(root, file))))]);
  for (const relative of uiSourceFiles(root)) {
    const file = path.join(root, relative),
      source = fs.readFileSync(file, "utf8");
    if (file.endsWith(".tsx")) for (const item of inspect(source, file).messages) keys.add(item);
    if (relative.startsWith("src/lib/")) {
      const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
      const visit = (node) => {
        if (
          ts.isPropertyAssignment(node) &&
          ["title", "description", "label"].includes(node.name.getText(tree)) &&
          ts.isStringLiteral(node.initializer)
        )
          keys.add(node.initializer.text);
        if (
          ts.isVariableDeclaration(node) &&
          /_(?:LABEL|TITLE)$/.test(node.name.getText(tree)) &&
          node.initializer &&
          ts.isStringLiteral(node.initializer)
        )
          keys.add(node.initializer.text);
        // A table of fixed sentences kept out of the components (`*_LABELS`, `*_SENTENCES`, `*_REFUSALS`): each string
        // property is shown as it is, translated where the screen displays it.
        if (ts.isVariableDeclaration(node) && /_(?:LABELS|SENTENCES|REFUSALS)$/.test(node.name.getText(tree)) && node.initializer) {
          let table = node.initializer;
          while (ts.isAsExpression(table) || ts.isSatisfiesExpression(table) || ts.isParenthesizedExpression(table)) table = table.expression;
          if (ts.isObjectLiteralExpression(table))
            for (const entry of table.properties)
              if (ts.isPropertyAssignment(entry) && ts.isStringLiteralLike(entry.initializer)) keys.add(entry.initializer.text);
        }
        ts.forEachChild(node, visit);
      };
      visit(tree);
    }
  }
  return [...keys].filter((key) => !isFixedReference(key)).sort();
}

/** The messages a catalog does not translate: absent, blank, or holding an unresolved « ⁇ ». */
function missingKeys(dict, messages) {
  return messages.filter(
    (key) => typeof dict[key] !== "string" || !dict[key].trim() || (dict[key].includes("⁇") && !key.includes("⁇")),
  );
}

const placeholders = (text) => (text.match(/\{\w+\}/gu) ?? []).sort().join(" ");
const catalogPath = (root, locale) => path.join(root, CATALOGUE_DIRECTORY, locale + ".json");
const readCatalog = (root, locale) => JSON.parse(fs.readFileSync(catalogPath(root, locale), "utf8"));
// The catalogs are sorted by UTF-16 code unit, as Array#sort does, two-space indented, newline-terminated.
const writeCatalog = (root, locale, dict) =>
  fs.writeFileSync(
    catalogPath(root, locale),
    JSON.stringify(Object.fromEntries(Object.entries(dict).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))), null, 2) + "\n",
  );

/** Every untranslated message with each locale's current text, "" where a translation is due. */
function missingTemplate(root = process.cwd()) {
  const messages = uiMessages(root);
  const catalogs = Object.fromEntries(LOCALES.map((locale) => [locale, readCatalog(root, locale)]));
  const due = new Set(LOCALES.flatMap((locale) => missingKeys(catalogs[locale], messages)));
  return Object.fromEntries(
    [...due].sort().map((key) => [
      key,
      Object.fromEntries(LOCALES.map((locale) => [locale, missingKeys(catalogs[locale], [key]).length ? "" : catalogs[locale][key]])),
    ]),
  );
}

/** Writes `{ "<French key>": { "<locale>": "<translation>" } }` into the catalogs; never replaces a translation. */
function addTranslations(translations, root = process.cwd()) {
  const messages = new Set(uiMessages(root));
  const catalogs = Object.fromEntries(LOCALES.map((locale) => [locale, readCatalog(root, locale)]));
  const errors = [];
  let added = 0;
  for (const [key, byLocale] of Object.entries(translations)) {
    if (!messages.has(key)) {
      errors.push(JSON.stringify(key) + " n’est pas un texte d’interface actuel.");
      continue;
    }
    for (const [locale, value] of Object.entries(byLocale ?? {})) {
      const dict = catalogs[locale];
      if (!dict) errors.push(locale + " n’est pas une langue du catalogue.");
      else if (typeof value !== "string" || !value.trim() || (value.includes("⁇") && !key.includes("⁇")))
        errors.push(locale + " : traduction vide pour " + JSON.stringify(key) + ".");
      else if (placeholders(value) !== placeholders(key))
        errors.push(locale + " : " + JSON.stringify(value) + " doit garder les champs " + (placeholders(key) || "(aucun)") + ".");
      else if (!missingKeys(dict, [key]).length && dict[key] !== value)
        errors.push(locale + " : " + JSON.stringify(key) + " est déjà traduit ; corrigez cette ligne directement.");
      else if (dict[key] !== value) {
        dict[key] = value;
        added += 1;
      }
    }
  }
  if (errors.length) throw Error(errors.join("\n"));
  for (const locale of LOCALES) writeCatalog(root, locale, catalogs[locale]);
  return added;
}

/** Throws, naming each locale's missing keys and what to do, when a catalog lacks a translation. */
function checkCatalogs(root = process.cwd()) {
  const messages = uiMessages(root);
  const lines = LOCALES.map((locale) => [locale, missingKeys(readCatalog(root, locale), messages)])
    .filter(([, missing]) => missing.length)
    .map(([locale, missing]) => locale + " : " + missing.length + " textes à traduire, dont " + JSON.stringify(missing.slice(0, 5)));
  if (lines.length) throw Error(MISSING_HELP + "\n" + lines.join("\n"));
  return messages.length;
}

module.exports = { uiMessages, uiSourceFiles, missingKeys, missingTemplate, addTranslations, checkCatalogs, MISSING_HELP };
if (require.main === module) {
  const [command, file] = process.argv.slice(2);
  if (command === "--list") process.stdout.write(JSON.stringify(uiMessages()) + "\n");
  else if (command === "--missing") {
    const template = JSON.stringify(missingTemplate(), null, 2) + "\n";
    if (!file) process.stdout.write(template);
    else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, template);
      console.log(Object.keys(JSON.parse(template)).length + " textes à traduire dans " + file + ".");
    }
  }
  else if (command === "--add") {
    if (!file) throw Error("Usage : node scripts/i18n/catalogue.cjs --add <fichier.json>");
    const added = addTranslations(JSON.parse(fs.readFileSync(file, "utf8")));
    console.log(added + " traductions ajoutées.");
    console.log("Catalogues vérifiés pour " + checkCatalogs() + " libellés et " + (LOCALES.length + 1) + " langues.");
  } else console.log("Catalogues vérifiés pour " + checkCatalogs() + " libellés et " + (LOCALES.length + 1) + " langues.");
}
