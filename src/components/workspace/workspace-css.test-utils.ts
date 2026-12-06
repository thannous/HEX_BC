import { readFileSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";

import styles from "./workspace.module.css";

/**
 * Brings into the test page the frame's own rules whose selector names one of `classes` (workspace.module.css, its
 * class names as the module hashes them), so that what a person sees comes from the stylesheet the app ships: jsdom
 * applies their display and pointer-events. Rules inside @media and @container blocks stay out (jsdom has no layout).
 * Returns the removal.
 */
export function applyWorkspaceRules(classes: string[]): () => void {
  const sheet = postcss.parse(readFileSync(join(process.cwd(), "src/components/workspace/workspace.module.css"), "utf8"));
  const named = new RegExp(`\\.(${classes.join("|")})(?![\\w-])`);
  const rules: string[] = [];
  sheet.each((node) => {
    if (node.type !== "rule" || !named.test(node.selector)) return;
    const selector = node.selector.replace(/\.([a-zA-Z][\w-]*)/g, (whole, name: string) => {
      const hashed = (styles as Record<string, string | undefined>)[name];
      return hashed ? `.${hashed}` : whole;
    });
    rules.push(`${selector} { ${node.nodes.map((declaration) => declaration.toString()).join("; ")} }`);
  });
  const element = document.createElement("style");
  element.textContent = rules.join("\n");
  document.head.append(element);
  return () => element.remove();
}
