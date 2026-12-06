import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import postcss from "postcss";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

// A face loaded by next/font gives a class that declares its CSS variable on the element that carries it: the mock's
// class names that variable, so the test reads which element declares which face.
vi.mock("next/font/google", () => {
  const face = ({ variable }: { variable: string }) => ({ className: "", style: {}, variable: `declares:${variable}` });
  return { Geist: face, Geist_Mono: face, Lora: face };
});
vi.mock("next/script", () => ({ default: () => null }));
vi.mock("@/app/providers", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));

import RootLayout from "./layout";

/** The variables the `:root` rules of tokens.css read without declaring them anywhere in it: the page brings them. */
function variablesReadAtRootFromThePage(): string[] {
  const css = postcss.parse(readFileSync(fileURLToPath(new URL("../styles/tokens.css", import.meta.url)), "utf8"));
  const declared = new Set<string>();
  css.walkDecls((decl) => { if (decl.prop.startsWith("--")) declared.add(decl.prop); });
  const read = new Set<string>();
  css.walkRules((rule) => {
    if (!rule.selectors.includes(":root")) return;
    rule.walkDecls((decl) => {
      for (const [, name] of decl.value.matchAll(/var\(\s*(--[\w-]+)/gu)) if (!declared.has(name)) read.add(name);
    });
  });
  return [...read].sort();
}

describe("the root layout", () => {
  // Read at :root, a variable declared only on <body> leaves the token invalid there, and every element inherits the
  // invalid token: the app's faces fall back to the system's (2026-12-05).
  it("declares on <html> every variable the :root tokens read from the page, so the app's faces apply", () => {
    const needed = variablesReadAtRootFromThePage();
    expect(needed.length).toBeGreaterThan(0);

    const html = RootLayout({ children: null }) as ReactElement<{ className?: string }>;
    expect(html.type).toBe("html");
    const declaredOnRoot = (html.props.className ?? "").split(/\s+/u)
      .filter((name) => name.startsWith("declares:")).map((name) => name.slice("declares:".length));
    expect(declaredOnRoot).toEqual(expect.arrayContaining(needed));
  });
});
