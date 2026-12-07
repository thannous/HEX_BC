/* eslint-disable @typescript-eslint/no-require-imports -- also invoked directly by the build toolchain */
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { inspect, isFixedReference } = require("./ui-copy.cjs");

function uiMessages(root = process.cwd()) {
  const keys = new Set(["Langue de l’interface", "Impossible de charger la langue.", "Remise de l’offre", "Projection 3D des ouvrages mesurés", "Ouvrir le menu principal",
    "Géométrie, source ou échelle à vérifier.", "La quantité retenue diffère de la géométrie mesurée.",
    "L’échelle physique du nouvel indice reste à vérifier.", "Tracé hors du nouveau cadre.",
    "Modification sur le tracé ou dans la zone.", "mur", "cloison", "retombée", "comptoir",
    "panneau de chambre froide", "à revoir", "plafond", "gaine", "Plans", "BPU / DQE", "Annexes", "Emails / courriers", "À classer",
    ...Object.values(require(path.join(root, "src/lib/takeoff/trade-quantity-labels.json")))]);
  for (const dir of ["src/app", "src/components", "src/lib/navigation", "src/lib/affaires"]) {
    const base = path.join(root, dir);
    for (const entry of fs.readdirSync(base, { recursive: true }).sort()) {
      if (!/\.tsx?$/u.test(entry) || /\.test\.|__tests__|fixtures/u.test(entry)) continue;
      const file = path.join(base, entry),
        source = fs.readFileSync(file, "utf8");
      if (dir === "src/lib/affaires" && entry !== "sections.ts") continue;
      if (entry.endsWith(".tsx")) for (const item of inspect(source, file).messages) keys.add(item);
      if (dir.startsWith("src/lib/")) {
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
          ts.forEachChild(node, visit);
        };
        visit(tree);
      }
    }
  }
  return [...keys].filter((key) => !isFixedReference(key)).sort();
}
module.exports = { uiMessages };
if (require.main === module) {
  const messages = uiMessages();
  if (process.argv[2] === "--list") process.stdout.write(JSON.stringify(messages) + "\n");
  else {
    const directory = path.resolve("public/locales/ui");
    const languages = [
      "de",
      "en",
      "es",
      "hi",
      "it",
      "ja",
      "ko",
      "ms",
      "nl",
      "pl",
      "pt-BR",
      "ru",
      "ta",
      "vi",
      "zh-Hans",
    ];
    for (const lang of languages) {
      const dict = JSON.parse(fs.readFileSync(path.join(directory, lang + ".json"), "utf8"));
      const missing = messages.filter((k) => typeof dict[k] !== "string" || !dict[k].trim());
      if (missing.length)
        throw Error(
          lang + " : " + missing.length + " libellés absents, dont " + JSON.stringify(missing.slice(0, 5)),
        );
    }
    console.log(
      "Catalogues vérifiés pour " + messages.length + " libellés et " + (languages.length + 1) + " langues.",
    );
  }
}
