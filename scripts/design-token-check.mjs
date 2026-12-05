// The design system has one scale per kind of value (src/styles/tokens.css). These checks refuse a value
// outside it: a spacing, radius, size, colour, shadow or stacking written by hand instead of a token.

const SPACING_STEPS = new Set(["0", "1", "2", "4", "6", "8", "12", "px"]);
const PALETTE = "red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|gray|zinc|neutral|stone|slate";
const COLOR_UTILITY = "bg|text|border(?:-[trblxyse])?|ring|ring-offset|outline|fill|stroke|from|via|to|divide|decoration|accent|caret|placeholder|shadow";
// The warm slate scale is a token (tokens.css redefines it); the other Tailwind hues are not.
const RAW_HUE = PALETTE.replace("|slate", "");

const CLASS_RULES = [
  {
    pattern: /(?<![\w\-[/.])-?(?:p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-x|space-y)-(\d+(?:\.5)?|\[[^\]\s]+\])(?![\w\-[/.%])/gu,
    allowed: (match) => SPACING_STEPS.has(match[1]) || /^\[(?:.*\bvar\(|inherit\]|.*\benv\()/u.test(match[1]),
    advice: "spacing is 0, 1, 2, 4, 6, 8 or 12 (4, 8, 16, 24, 32, 48 px)",
  },
  {
    pattern: /(?<![\w\-[/.])rounded(?:-(?:t|b|l|r|s|e|tl|tr|bl|br|ss|se|es|ee))?-(xs|sm|md|lg|xl|2xl|3xl|4xl|button(?:-sm|-lg)?|\[[^\]\s]+\])(?![\w\-[/.])/gu,
    allowed: (match) => match[1] === "[inherit]",
    advice: "radius is rounded-tag, rounded-control, rounded-card or rounded-full",
  },
  {
    pattern: /(?<![\w\-[/.])(?:text-\[\d[^\]]*\]|text-(?:5|6|7|8|9)xl|tracking-\[[^\]]+\]|tracking-tighter|leading-\[[^\]]+\]|leading-\d+|leading-loose|font-\[\d+\])(?![\w\-[/.])/gu,
    allowed: () => false,
    advice: "type uses the named sizes, weights, tracking and leading of tokens.css",
  },
  {
    pattern: new RegExp(`(?<![\\w\\-[/.])(?:${COLOR_UTILITY})-(?:(?:${RAW_HUE})-\\d+|white|black)(?:/\\d+)?(?![\\w\\-[.])`, "gu"),
    allowed: () => false,
    advice: "colours are tokens: surface, foreground, primary, status, on-dark, paper…",
  },
  {
    pattern: /(?<![\w\-[/.])(?:[a-z-]+)-\[[^\]\s]*(?:#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\()[^\]\s]*\]/gu,
    allowed: () => false,
    advice: "colours and shadows are tokens, not literals in a class",
  },
  {
    pattern: /(?<![\w\-[/.])z-\[(\d+)\]/gu,
    allowed: (match) => Number(match[1]) < 30,
    advice: "stacking uses the --z-* scale: z-(--z-dialog)…",
  },
  {
    pattern: /["'`](#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})["'`]/gu,
    allowed: () => false,
    advice: "a colour literal: read it from a token (CSS var or src/lib/design-tokens.ts)",
  },
];

/** The source with its comments blanked (lines kept), reading strings and template literals as strings. */
export function blankComments(source) {
  let out = "";
  let quote = null;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quote) {
      out += char;
      if (char === "\\") { out += source[i + 1] ?? ""; i++; } else if (char === quote) quote = null;
      continue;
    }
    if (char === "\"" || char === "'" || char === "`") { quote = char; out += char; continue; }
    if (char === "/" && source[i + 1] === "/") {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? source.length : end;
      out += " ".repeat(stop - i);
      i = stop - 1;
      continue;
    }
    if (char === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += source.slice(i, stop).replace(/[^\n]/gu, " ");
      i = stop - 1;
      continue;
    }
    out += char;
  }
  return out;
}

/** Class names and literals of a TS/TSX source that fall outside the token scales. */
export function offScaleClassValues(source) {
  const found = [];
  const code = blankComments(source);
  for (const rule of CLASS_RULES) {
    for (const match of code.matchAll(rule.pattern)) {
      if (!rule.allowed(match)) found.push({ line: code.slice(0, match.index).split("\n").length, value: match[0], advice: rule.advice });
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

const LENGTH = /(?<![\w.-])-?\d*\.?\d+(?:px|rem|em)\b/u;
const COLOR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|(?<![\w-])(?:white|black)(?![\w-])/u;

/**
 * Declarations of a stylesheet outside the token scales. `postcss` parses it; `skip(node)` returns true for
 * a rule kept on its own theme (business documents).
 */
export function offScaleDeclarations(root, skip = () => false) {
  const found = [];
  root.walkDecls((decl) => {
    if (decl.prop.startsWith("--") || skip(decl)) return;
    const { prop, value } = decl;
    const line = decl.source?.start?.line ?? 0;
    if (/^(?:padding|margin)(?:-[a-z-]+)?$|^(?:row-|column-)?gap$|radius$|^font-size$|^letter-spacing$/u.test(prop) &&
        LENGTH.test(value.replace(/var\([^)]*\)/gu, ""))) {
      found.push({ line, value: `${prop}: ${value}`, advice: "use a --space-*, --radius-*, --font-size-* or --tracking-* token" });
    }
    if (prop === "line-height" && /^\d*\.?\d+(?:px|rem)?$/u.test(value.trim())) {
      found.push({ line, value: `${prop}: ${value}`, advice: "use a --line-height-* token" });
    }
    // A mask paints nothing: its black stops only carry opacity.
    if (!/^(?:-webkit-)?mask/u.test(prop) && COLOR.test(value.replace(/var\([^)]*\)/gu, ""))) {
      found.push({ line, value: `${prop}: ${value}`, advice: "use a colour token" });
    }
    // Below 30 a z-index orders siblings inside one component; from the sticky layer up it is a page layer.
    if (prop === "z-index" && Number(value.trim()) >= 30) {
      found.push({ line, value: `${prop}: ${value}`, advice: "use a --z-* token" });
    }
  });
  return found;
}

/** What to say about one file, held to its count in config/lint-baselines.json (which only goes down). */
export function designTokenProblems(file, found, allowed = 0) {
  if (found.length < allowed) {
    const action = found.length === 0 ? "Remove its entry." : `Lower its entry to ${found.length}.`;
    return [`${file}: ${found.length} values outside the design tokens, fewer than the ${allowed} of config/lint-baselines.json. ${action}`];
  }
  if (found.length === allowed) return [];
  return found.map(({ line, value, advice }) => `${file}:${line}: ${value} is outside the design tokens: ${advice}.`);
}
