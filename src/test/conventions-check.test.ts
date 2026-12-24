import postcss from "postcss";
import { describe, expect, it } from "vitest";

import vitestInclude from "../../config/vitest-include.json";
import {
  brokenMarkdownLinks, declaresCascadeLayer, headingAnchors, importsIntoLayer, isAgentText, lfBytes, ownValueDeclarations,
  replaysStorageMigration, staleBaselineEntries, staleRepositoryTests, structuralPgtapAssertions, structuralPgtapProblems, textBudgetProblems, unrunTestFiles,
} from "../../scripts/check-conventions.mjs";

// scripts/check-conventions.mjs replaces prose rules about SQL tests, stylesheets and documentation.
describe("repository conventions check", () => {
  it("refuses a partial replay of the storage migration in the tenant isolation test", () => {
    const sql = "drop policy a on storage.objects;\ndrop policy b on storage.objects;";
    const test = `begin;\n${sql}\nrollback;\n`;
    expect(replaysStorageMigration("-- Source\n" + sql, test.replaceAll("\n", "\r\n"))).toBe(true);
    expect(replaysStorageMigration(sql, test.replace("policy b", "policy c"))).toBe(false);
    expect(replaysStorageMigration(sql, "")).toBe(false);
  });

  it("counts alternate instruction formats without charging code or fixture data", () => {
    const instructions = [
      ".cursorrules", "web/.cursor/rules/controls.mdc", ".cursor/rules/layout", "docs/spec.mdx",
      "server/.claude/rules/services.txt", "llms-full.txt", ".agents/skills/db/SKILL.md",
      ".github/instructions/domain.instructions.md", ".codex/rules/default.rules", "AGENTS.override.md",
    ];
    expect([...instructions, "skills-lock.json", "src/lib/rules.ts", "public/dict.txt", "docs/fixture.json",
      ".agents/skills/db/scripts/run.py"].filter(isAgentText)).toEqual(instructions);
  });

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

  it("reports a repository test that was renamed without its entry", () => {
    const tests = { always: ["src/a.test.ts"], whenChanged: { "supabase/": ["src/b.test.ts", "src/gone.test.ts"] }, unaffected: { "src/moved.test.ts": "why" } };
    expect(staleRepositoryTests(tests, ["src/a.test.ts", "src/b.test.ts"])).toEqual(["src/gone.test.ts", "src/moved.test.ts"]);
  });
});

describe("design token check", () => {
  it("refuses classes outside the spacing, radius, type, colour and stacking scales", async () => {
    const { offScaleClassValues } = await import("../../scripts/design-token-check.mjs");
    const source = [
      'const a = "flex gap-3 p-4 px-2.5 -mt-1 rounded-lg rounded-card text-[11px] leading-5 font-[650]";',
      'const b = "bg-red-500 text-white bg-slate-100 text-on-dark z-[100] z-[2] shadow-[0_1px_2px_rgba(0,0,0,0.1)]";',
      'const c = { color: "#1e3a5f" }; // gap-3 in a comment is prose',
      'const d = "pb-[max(var(--space-4),env(safe-area-inset-bottom))] gap-[inherit] mx-auto m-px";',
    ].join("\n");
    expect(offScaleClassValues(source).map(({ line, value }) => `${line} ${value}`)).toEqual([
      "1 gap-3", "1 px-2.5", "1 rounded-lg", "1 text-[11px]", "1 leading-5", "1 font-[650]",
      "2 bg-red-500", "2 text-white", "2 shadow-[0_1px_2px_rgba(0,0,0,0.1)]", "2 z-[100]",
      "3 \"#1e3a5f\"",
    ]);
  });

  it("refuses literal lengths, colours and page layers in stylesheets, tokens and masks apart", async () => {
    const { offScaleDeclarations } = await import("../../scripts/design-token-check.mjs");
    const css = [
      ".a { padding: 12px var(--space-4); border-radius: var(--radius-card); color: var(--foreground); }",
      ".b { font-size: 13px; line-height: 1.5; background: rgba(0, 0, 0, 0.1); border-color: white; }",
      ".c { z-index: 3; mask-image: linear-gradient(#000, transparent); gap: calc(-1 * var(--space-2)); }",
      ".d { z-index: 60; --local: 12px; }",
    ].join("\n");
    expect(offScaleDeclarations(postcss.parse(css)).map(({ line, value }) => `${line} ${value}`)).toEqual([
      "1 padding: 12px var(--space-4)", "2 font-size: 13px", "2 line-height: 1.5", "2 background: rgba(0, 0, 0, 0.1)",
      "2 border-color: white", "4 z-index: 60",
    ]);
  });
});

describe("design token check comments", () => {
  it("blanks comments but keeps strings that contain comment markers", async () => {
    const { offScaleClassValues } = await import("../../scripts/design-token-check.mjs");
    const source = [
      '<input accept="image/*" className="gap-3" /> {/* p-5 in JSX comment */}',
      'const url = "https://example.test//path"; const b = "rounded-lg"; // gap-5 prose',
      "const t = `a // b ${\"px-3\"}`;",
    ].join("\n");
    expect(offScaleClassValues(source).map(({ line, value }) => `${line} ${value}`)).toEqual(["1 gap-3", "2 rounded-lg", "3 px-3"]);
  });
});
