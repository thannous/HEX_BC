import { describe, expect, it } from "vitest";

import vitestInclude from "../../config/vitest-include.json";
import {
  brokenMarkdownLinks, declaresCascadeLayer, headingAnchors, importsIntoLayer, lfBytes, ownValueDeclarations,
  staleBaselineEntries, structuralPgtapAssertions, structuralPgtapProblems, textBudgetProblems, unrunTestFiles,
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
      "/* select has_index('public', 'estimates', 'estimates_pkey');",
      "   select has_pk('public', 'estimates'); */",
      "SELECT HAS_COLUMN('public', 'estimates', 'id');",
    ].join("\n");
    expect(structuralPgtapAssertions(sql)).toEqual([
      { line: 1, assertion: "has_table" },
      { line: 4, assertion: "col_type_is" },
      { line: 8, assertion: "has_column" },
    ]);
  });

  it("holds a SQL test file to the count of assertions that predate the rule", () => {
    const file = "supabase/tests/probe.sql";
    const sql = "select has_table('public', 'a');\nselect has_table('public', 'b');";
    expect(structuralPgtapProblems(file, sql, 2)).toEqual([]);
    expect(structuralPgtapProblems(file, `${sql}\nselect has_table('public', 'c');`, 2)).toEqual([
      expect.stringContaining(`${file}:1: has_table`),
      expect.stringContaining(`${file}:2: has_table`),
      expect.stringContaining(`${file}:3: has_table`),
      expect.stringContaining("an entry never grows"),
    ]);
    expect(structuralPgtapProblems(file, "select has_table('public', 'a');", 2)).toEqual([expect.stringContaining("Lower its entry to 1.")]);
    expect(structuralPgtapProblems(file, "select 1;", 2)).toEqual([expect.stringContaining("Remove its entry.")]);
    expect(structuralPgtapProblems(file, "select has_table('public', 'a');")).toEqual([expect.stringContaining(`${file}:1: has_table`)]);
  });

  it("reports the baseline entries whose file is gone", () => {
    const baselines = { "mergeone/no-fixed-delay": { "e2e/kept.e2e.ts": 2, "e2e/deleted.e2e.ts": 1 }, "conventions/structural-pgtap": {} };
    expect(staleBaselineEntries(baselines, ["e2e/kept.e2e.ts", "src/a.ts"])).toEqual(["mergeone/no-fixed-delay: e2e/deleted.e2e.ts"]);
  });

  it("sees a cascade layer in the frozen stylesheet or on its import, and ignores the word in a comment", () => {
    expect(declaresCascadeLayer("/* never wrap this file in an @layer */\n.cell { color: red; }")).toBe(false);
    expect(declaresCascadeLayer("@layer legacy {\n  .cell { color: red; }\n}")).toBe(true);
    const entry = '@import "../styles/tokens.css" layer(theme);\n@import "../styles/estimate-frozen.css";';
    expect(importsIntoLayer(entry, "estimate-frozen.css")).toBe(false);
    expect(importsIntoLayer(entry.replace('frozen.css";', 'frozen.css" layer(legacy);'), "estimate-frozen.css")).toBe(true);
  });

  it("reports a bridge property that carries its own value instead of aliasing a token", () => {
    const css = ":root {\n  --card: var(--surface);\n  /* --ghost: #000; */\n  --ring: #ff6600;\n  --radius: 0.625rem;\n}\n.dark { --card: red }";
    expect(ownValueDeclarations(css, ["--radius"])).toEqual(["--ring: #ff6600", "--card: red"]);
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
      "[by reference][kept] and [another][removed], with a footnote[^1]",
      "",
      "[kept]: guide.md",
      "[removed]: retired.md",
      "[^1]: note.md is the name of nothing here",
    ].join("\n");
    expect(brokenMarkdownLinks("docs/index.md", text, (file: string) => files[file] ?? null)).toEqual([
      "docs/index.md:2: guide.md#choisir — no such heading in docs/guide.md",
      "docs/index.md:2: ../docs/old.md — no such file",
      "docs/index.md:5: #ailleurs — no such heading in docs/index.md",
      "docs/index.md:9: retired.md — no such file",
    ]);
  });

  it("holds each document to its budget, refuses a document without one and lets a document be deleted", () => {
    const budgets = { maxBytes: { "AGENTS.md": 4000, "docs/kept.md": 900, "docs/removed.md": 500 }, unbudgeted: ["CHANGELOG.md"] };
    const sizes = { "AGENTS.md": 4001, "docs/kept.md": 900, "docs/report-fix-123.md": 10, "CHANGELOG.md": 500_000 };
    expect(textBudgetProblems(budgets, sizes).map((problem: string) => problem.split(":")[0])).toEqual([
      "AGENTS.md", "docs/report-fix-123.md",
    ]);
  });

  it("measures a document as committed, whatever line endings the checkout wrote", () => {
    expect(lfBytes("# Titre\r\n\r\nété\r\n")).toBe(lfBytes("# Titre\n\nété\n"));
    expect(lfBytes("# Titre\n\nété\n")).toBe(15);
  });

  it("reports a test file that the include patterns of Vitest leave out", () => {
    const files = [
      "src/lib/a.test.ts", "src/components/b.test.tsx", "e2e/army/local/c.e2e.ts",
      "scripts/tool.test.mjs", "e2e/d.spec.ts", "src/lib/e.spec.ts", "src/lib/f.test.js",
    ];
    expect(unrunTestFiles(files, vitestInclude)).toEqual(["scripts/tool.test.mjs", "e2e/d.spec.ts", "src/lib/e.spec.ts", "src/lib/f.test.js"]);
  });
});
