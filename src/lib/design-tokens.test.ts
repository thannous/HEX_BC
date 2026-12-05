import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { DESIGN_TOKENS, withAlpha } from "@/lib/design-tokens";

const TOKENS_CSS = readFileSync(path.join(process.cwd(), "src/styles/tokens.css"), "utf8");

/** The custom properties of the first `:root` block: the light theme, before any `.dark` or density override. */
function rootDeclarations(css: string): Map<string, string> {
  const start = css.indexOf(":root {");
  if (start < 0) throw new Error("tokens.css has no :root block");
  const end = css.indexOf("\n}", start);
  const body = css.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, "");
  const declarations = new Map<string, string>();
  for (const match of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    declarations.set(match[1], match[2].trim());
  }
  return declarations;
}

function resolve(declarations: Map<string, string>, name: string, seen: string[] = []): string {
  if (seen.includes(name)) throw new Error(`Cycle in tokens.css: ${[...seen, name].join(" -> ")}`);
  const value = declarations.get(name);
  if (value === undefined) throw new Error(`tokens.css does not declare ${name}`);
  const alias = /^var\((--[a-z0-9-]+)\)$/.exec(value);
  return alias ? resolve(declarations, alias[1], [...seen, name]) : value.toLowerCase();
}

/** `brandCanvas` is `--brand-canvas`, `slate500` is `--slate-500`. */
function cssName(key: string): string {
  return `--${key.replace(/([a-z])([A-Z0-9])/g, "$1-$2").toLowerCase()}`;
}

describe("DESIGN_TOKENS", () => {
  const declarations = rootDeclarations(TOKENS_CSS);

  it.each(Object.entries(DESIGN_TOKENS))("%s equals its token in tokens.css", (key, value) => {
    expect(resolve(declarations, cssName(key))).toBe(value);
  });

  it("maps camelCase keys to the token names", () => {
    expect(cssName("brandCanvas")).toBe("--brand-canvas");
    expect(cssName("slate500")).toBe("--slate-500");
    expect(cssName("onDark")).toBe("--on-dark");
  });
});

describe("withAlpha", () => {
  it("appends the alpha channel of a hex colour", () => {
    expect(withAlpha(DESIGN_TOKENS.brandBlue, 0.1)).toBe("#1e3a5f1a");
    expect(withAlpha("#000000", 1)).toBe("#000000ff");
    expect(withAlpha("#000000", 0)).toBe("#00000000");
  });
});
