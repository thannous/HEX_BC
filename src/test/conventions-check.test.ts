import fs from "node:fs";

import { describe, expect, it } from "vitest";

import lintBaselines from "../../config/lint-baselines.json";
import {
  brokenMarkdownLinks, declaresCascadeLayer, headingAnchors, importsIntoLayer, ownValueDeclarations,
  structuralPgtapAssertions, textBudgetProblems, unrunTestFiles,
} from "../../scripts/check-conventions.mjs";

// scripts/check-conventions.mjs replaces prose rules about SQL tests, stylesheets and documentation.
describe("repository conventions check", () => {
  it("reports pgTAP assertions on the shape of the schema, not those on behaviour or in comments", () => {
    const sql = [
      "select has_table('public', 'estimates', 'exists');",
      "-- select has_column('public', 'estimates', 'id');",
      "select lives_ok($$ insert into estimates default values $$);",
      "select col_type_is ('public', 'estimates', 'total_cents', 'bigint');",
      "select is(app.estimate_total(1), 1200::bigint);",
    ].join("\n");
    expect(structuralPgtapAssertions(sql)).toEqual([
      { line: 1, assertion: "has_table" },
      { line: 4, assertion: "col_type_is" },
    ]);
  });

  it("keeps in the SQL baseline only test files that still assert the shape of the schema", () => {
    const compliant = lintBaselines["conventions/structural-pgtap"].filter(
      (file) => structuralPgtapAssertions(fs.readFileSync(file, "utf8")).length === 0,
    );
    expect(compliant).toEqual([]);
  });

  it("sees a cascade layer in the frozen stylesheet or on its import, and ignores the word in a comment", () => {
    expect(declaresCascadeLayer("/* never wrap this file in an @layer */\n.cell { color: red; }")).toBe(false);
    expect(declaresCascadeLayer("@layer legacy {\n  .cell { color: red; }\n}")).toBe(true);
    const entry = '@import "../styles/tokens.css" layer(theme);\n@import "../styles/estimate-frozen.css";';
    expect(importsIntoLayer(entry, "estimate-frozen.css")).toBe(false);
    expect(importsIntoLayer(entry.replace('frozen.css";', 'frozen.css" layer(legacy);'), "estimate-frozen.css")).toBe(true);
  });

  it("reports a bridge property that carries its own value instead of aliasing a token", () => {
    const css = ":root {\n  --card: var(--surface);\n  /* --ghost: #000; */\n  --ring: #ff6600;\n  --radius: 0.625rem;\n}";
    expect(ownValueDeclarations(css, ["--radius"])).toEqual(["--ring: #ff6600"]);
  });

  it("computes the anchors GitHub gives to headings, accents and duplicates included", () => {
    const anchors = headingAnchors("# Démarrer\n\n## Choisir le contrôle\n\n```md\n## Dans un bloc\n```\n\n## Choisir le contrôle\n\n### `npm run` & co.\n");
    expect([...anchors]).toEqual(["démarrer", "choisir-le-contrôle", "choisir-le-contrôle-1", "npm-run--co"]);
  });

  it("reports the links of a document that lead to a missing file or heading", () => {
    const files: Record<string, string> = {
      "docs/guide.md": "# Guide\n\n## Lire une preuve\n",
      "src/lib": "",
    };
    const text = [
      "[ok](guide.md#lire-une-preuve) [code](../src/lib) [web](https://example.test/x.md) `[sample](nowhere.md)`",
      "[moved](guide.md#choisir) and [gone](../docs/old.md)",
      "",
      "## Ici",
      "[self](#ici) [lost](#ailleurs)",
    ].join("\n");
    expect(brokenMarkdownLinks("docs/index.md", text, (file: string) => files[file] ?? null)).toEqual([
      "docs/index.md:2: guide.md#choisir — no such heading in docs/guide.md",
      "docs/index.md:2: ../docs/old.md — no such file",
      "docs/index.md:5: #ailleurs — no such heading in docs/index.md",
    ]);
  });

  it("holds each document to its budget, refuses a document without one and a budget without document", () => {
    const budgets = { maxBytes: { "AGENTS.md": 4000, "docs/kept.md": 900, "docs/removed.md": 500 }, unbudgeted: ["CHANGELOG.md"] };
    const sizes = { "AGENTS.md": 4001, "docs/kept.md": 900, "docs/report-fix-123.md": 10, "CHANGELOG.md": 500_000 };
    expect(textBudgetProblems(budgets, sizes).map((problem: string) => problem.split(":")[0])).toEqual([
      "AGENTS.md", "docs/report-fix-123.md", "docs/removed.md",
    ]);
  });

  it("reports a test file that Vitest would never collect", () => {
    expect(unrunTestFiles(["src/lib/a.test.ts", "scripts/tool.test.mjs", "e2e/army/local/b.e2e.ts", "e2e/c.spec.ts"]))
      .toEqual(["scripts/tool.test.mjs", "e2e/c.spec.ts"]);
  });
});
