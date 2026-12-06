import type { Browser } from "@e2e-dev/web/engine";

// A layout threshold read where the browser applies it: the width condition of a stylesheet rule. Media and
// container queries cannot use `var()`, so the rule itself is the source of truth a journey follows.
export type WidthRule =
  // A style rule whose selector includes (or, with `exact`, is one of) `selector`, optionally only where it declares
  // `declaration`; its condition is the `@media` or `@container` rule that wraps it or is nested in it. An empty
  // selector with a declaration finds a rule by what it sets (a CSS module's class names are not stable).
  | { selector: string; exact?: boolean; declaration?: [property: string, value: string] }
  // A `@container` rule by its container name.
  | { containerName: string };

// Runs in the page, so it stays self-contained. Returns the root font size and each matching rule's condition.
function widthConditions(query: WidthRule) {
  const conditions = new Set<string>();
  const matches = (rule: CSSRule) => {
    if ("containerName" in query) return false;
    if (!(rule instanceof CSSStyleRule)) return false;
    const selectors = rule.selectorText.split(",").map((part) => part.trim());
    const selected = query.exact ? selectors.includes(query.selector) : rule.selectorText.includes(query.selector);
    return selected && (!query.declaration || rule.style.getPropertyValue(query.declaration[0]) === query.declaration[1]);
  };
  const visit = (rules: CSSRuleList, media: string | null, matched: boolean) => {
    for (const rule of rules) {
      if ("containerName" in query && rule instanceof CSSContainerRule && rule.containerName === query.containerName) {
        conditions.add(rule.containerQuery);
      }
      const ownMatched = matched || matches(rule);
      const ownMedia = rule instanceof CSSMediaRule ? rule.conditionText
        : rule instanceof CSSContainerRule ? rule.containerQuery : media;
      if (ownMatched && ownMedia) conditions.add(ownMedia);
      if ("cssRules" in rule) visit((rule as CSSGroupingRule).cssRules, ownMedia, ownMatched);
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      visit(sheet.cssRules, null, false);
    } catch { /* a cross-origin sheet has no rules to read */ }
  }
  return { rootPx: parseFloat(getComputedStyle(document.documentElement).fontSize), conditions: [...conditions] };
}

// `min`: the first width where the rule applies; `max`: the last one. A minifier may write
// (min-width: 64rem) as (width >= 64rem), and (max-width: 767px) as (width <= 767px) or (width < 768px).
export function widthBound(condition: string, rootPx: number, bound: "min" | "max") {
  const pattern = bound === "min"
    ? /(min-width:|width\s*>=|width\s*>)\s*([\d.]+)(rem|px)/
    : /(max-width:|width\s*<=|width\s*<)\s*([\d.]+)(rem|px)/;
  // A range written from its bound, as (64rem <= width < 80rem): the same bound read the other way round.
  const reversed = condition.match(bound === "min" ? /([\d.]+)(rem|px)\s*(<=|<)\s*width/ : /([\d.]+)(rem|px)\s*(>=|>)\s*width/);
  const match = condition.match(pattern)
    ?? (reversed ? [reversed[0], bound === "min" ? `width ${reversed[3] === "<" ? ">" : ">="}` : `width ${reversed[3] === ">" ? "<" : "<="}`, reversed[1], reversed[2]] : null);
  if (!match) return null;
  const px = Number(match[2]) * (match[3] === "rem" ? rootPx : 1);
  if (match[1].endsWith(">")) return px + 1;
  if (match[1].endsWith("<")) return px - 1;
  return px;
}

// The rule's single width threshold, in px. Fails when no rule, or rules with different thresholds, match.
export async function readWidthThreshold(browser: Pick<Browser, "evaluate">, query: WidthRule, bound: "min" | "max") {
  const { rootPx, conditions } = await browser.evaluate(widthConditions, query);
  const thresholds = [...new Set(conditions.map((condition) => widthBound(condition, rootPx, bound)).filter((px) => px !== null))];
  if (thresholds.length !== 1) {
    throw new Error(`Expected one ${bound}-width threshold for ${JSON.stringify(query)}, found ${JSON.stringify(conditions)}`);
  }
  return thresholds[0]!;
}
