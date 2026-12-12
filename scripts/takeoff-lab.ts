import { spawnSync, execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { report, scenario, type Report } from "../e2e/army/takeoff/metre-gestes/checks";
import { compareRuns, renderReport } from "../e2e/army/takeoff/metre-gestes/report";

const usage = `Laboratoire des gestes du métreur · jeu fictif local
npm run takeoff:lab -- [--app-port 3001] [--record | --replay scenario.json] [--compare resultat.json]
npm run takeoff:lab -- --loop [--record | --replay scenario.json] [--compare resultat.json]

Par défaut, lance le parcours complet sur une pile TesterArmy jetable.
--record    Ouvre Chromium et guide le placement de cinq sommets et d’un texte fictif.
--replay    Rejoue les positions enregistrées et le mode de reprise du scénario.
--compare   Compare les étapes du nouvel essai à un résultat antérieur.
--loop      Utilise une boucle locale déjà ouverte.`;

function read(file: string, limit: number) {
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > limit) throw new Error("Fichier du laboratoire invalide ou trop volumineux.");
  return JSON.parse(readFileSync(file, "utf8")) as unknown;
}

function copyPictures(run: Report, directory: string) {
  const source = realpathSync(".e2e/army/critical/results");
  for (const step of run.checkpoints) {
    const file = realpathSync(step.screenshot);
    if (!file.startsWith(source + path.sep) || path.extname(file) !== ".png")
      throw new Error("Capture extérieure à cet essai.");
    step.screenshot = step.id + ".png";
    copyFileSync(file, path.join(directory, step.screenshot));
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean" },
      record: { type: "boolean" },
      loop: { type: "boolean" },
      "app-port": { type: "string" },
      replay: { type: "string" },
      compare: { type: "string" },
    },
  });
  if (values.help) {
    console.log(usage);
    return 0;
  }
  const port = values["app-port"] ?? "3001";
  if (
    !/^\d{1,5}$/.test(port) ||
    Number(port) < 1024 ||
    Number(port) > 65535 ||
    (values.record && values.replay !== undefined) ||
    (values.loop && values["app-port"] !== undefined)
  )
    throw new Error(usage);
  const option = values.record
    ? "record"
    : values.replay !== undefined
      ? JSON.stringify(scenario.parse(read(values.replay, 16384)))
      : undefined;
  if (option && (process.env.CI || process.env.GITHUB_ACTIONS))
    throw new Error("L’enregistrement et le rejeu personnalisé sont réservés au poste de développement.");
  const baseline = values.compare !== undefined ? report.parse(read(values.compare, 1024 * 1024)) : null;
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const dirty = !!execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim();
  const business = ".e2e/army/critical/artifacts/business";
  const evidence = () => (existsSync(business) ? readdirSync(business).filter((f) => f.endsWith("-METLAB01.json")) : []);
  const before = new Set(evidence());
  const file = "e2e/army/takeoff/metre-gestes.e2e.ts";
  const args = values.loop
    ? ["scripts/tester-army/dev-loop.ts", "run", "--files", file]
    : ["scripts/run-tester-army-ci.ts", "full", "--app-port", port, "--files", file];
  const env = { ...process.env };
  delete env.ARMY_METRE_LAB;
  if (option) env.ARMY_METRE_LAB = option;
  const start = Date.now();
  console.log(
    values.loop
      ? "Boucle locale · essai sur plan fictif"
      : `TesterArmy · http://localhost:${port}/login · environnement jetable`,
  );
  if (values.record)
    console.log(
      "Sur la feuille étalonnée, placez cinq sommets espacés puis touchez le plan pour annoter. Le reste est automatique.",
    );
  const child = spawnSync(process.execPath, ["--import", "tsx", ...args], { env, stdio: "inherit" });
  if (child.error) throw child.error;
  const files = evidence().filter((f) => !before.has(f));
  if (files.length !== 1) throw new Error("Aucun relevé unique pour cette exécution. Consulter le journal TesterArmy.");
  const artifact = read(path.join(business, files[0]), 1024 * 1024) as { data: unknown };
  const run = report.parse(artifact.data);
  const root = ".e2e/army/labo-metre";
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(path.join(root, new Date().toISOString().replaceAll(":", "-") + "-"));
  copyPictures(run, directory);
  const differences = baseline ? compareRuns(baseline, run) : [];
  const valid =
    child.status === 0 &&
    run.completed &&
    run.checkpoints.length > 0 &&
    run.checkpoints.every((step) => step.checks.every((c) => c.ok)) &&
    !differences.length;
  const meta = {
    revision,
    dirty,
    seconds: Math.round((Date.now() - start) / 100) / 10,
    mode: values.record ? "guidé" : option ? "rejeu" : "référence",
    loop: !!values.loop,
    status: valid ? "validé" : "échec",
    exit: child.status,
  };
  const write = (name: string, body: unknown) =>
    writeFileSync(path.join(directory, name), JSON.stringify(body, null, 2) + "\n");
  if (run.scenario) write("scenario.json", run.scenario);
  write("resultat.json", { ...run, meta, differences });
  writeFileSync(path.join(directory, "index.html"), renderReport(run, meta, differences, !!baseline));
  console.log("Rapport · " + path.resolve(directory, "index.html"));
  if (run.scenario) console.log("Scénario · " + path.resolve(directory, "scenario.json"));
  if (!valid) console.error("Échec · " + (differences[0] ?? run.step));
  return valid ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(
    error instanceof Error && error.name !== "ZodError" && !(error instanceof SyntaxError)
      ? error.message
      : "Fichier de scénario ou de comparaison invalide. Consultez --help.",
  );
  process.exitCode = 1;
}
