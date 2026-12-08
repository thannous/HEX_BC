/* eslint-disable @typescript-eslint/no-require-imports -- Next loads this compiler as CommonJS */
const ts = require("typescript");
const { decodeHTMLStrict: decode } = require("entities");

const attributes = new Set(["aria-label", "aria-description", "title", "alt", "placeholder"]);
const shared = new Set(["Input", "Textarea", "NativeSelect", "Button"]);
const skip = new Set(["textarea", "code", "pre", "script", "Script", "style", "title", "svg", "math"]);
// Template variables, physical key labels and product references must remain usable in every language.
function isFixedReference(value) {
  return /^(?:[^\s,;@]+@[^\s,;@]+\.[^\s,;@]+)(?:\s*[,;]\s*[^\s,;@]+@[^\s,;@]+\.[^\s,;@]+)*$/u.test(value) ||
    /^https?:\/\/\S+$/iu.test(value) ||
    /^\{[\p{L}_][\p{L}\p{M}\p{N}_]*\}$/u.test(value) ||
    /^(?:[A-Z]|F(?:[1-9]|1\d|2[0-4]))$/u.test(value) ||
    /^[A-Z][A-Z0-9_-]*\d[A-Z0-9_-]*(?:;[^;\r\n]+){2,}$/u.test(value) ||
    /^(?:MergeOne|Dalux|GstarCAD|AutoCAD|Google Drive|ChatGPT|OpenAI|DPGF|CCTP|BPU \/ DQE|SIRET|CNIL|BBD2|IQR)$/u.test(value);
}
const copy = (value) => /\p{L}/u.test(value) && value.length < 1900 && !isFixedReference(value.trim());
const clean = (value) => value.replace(/\s+/gu, " ").trim();
const displayProps = {
  PageHeader: ["title", "description", "eyebrow"],
  PageSection: ["title", "description"],
  EmptyState: ["title", "description"],
  EmptyTableRow: ["title", "description"],
  LoadingState: ["label"],
  StatCard: ["label", "value", "hint"],
  // The affaire pages' frame (AffairePageHead): a page's title and its line under the head.
  AffairePageHead: ["title", "facts"],
};
// JSX collapses indentation between lines but retains an intentional space on a single line.
function jsxText(text) {
  const lines = text.replace(/\r/gu, "").split("\n");
  return decode(
    lines
      .map((line, i) => {
        let part = line.replace(/\t/gu, " ");
        if (i > 0) part = part.trimStart();
        if (i + 1 < lines.length) part = part.trimEnd();
        return part;
      })
      .filter(Boolean)
      .join(" "),
  );
}

function inspect(source, filename) {
  if (
    /[/\\](?:i18n|node_modules)[/\\]|\.test\.tsx?$/u.test(filename) ||
    /from ["']@react-(?:pdf|email)\//u.test(source)
  )
    return { code: source, messages: [] };
  const file = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    filename.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const edits = [],
    messages = new Set();
  const replace = (start, end, text) => edits.push({ start, end, text });
  const moduleConstants = new Map();
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const))
      continue;
    for (const entry of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(entry.name) &&
        /^[A-Z][A-Z_0-9]+$/u.test(entry.name.text) &&
        entry.initializer &&
        ts.isStringLiteral(entry.initializer)
      ) {
        moduleConstants.set(entry.name.text, entry.initializer.text);
      }
    }
  }
  const literal = (s) => JSON.stringify(s).replace(/</gu, "\\u003c");
  function content(value) {
    const text = clean(value);
    if (!copy(text)) return null;
    messages.add(text);
    const start = value.match(/^\s*/u)[0],
      end = value.match(/\s*$/u)[0];
    const spacing =
      (start ? " before={" + literal(start) + "}" : "") + (end ? " after={" + literal(end) + "}" : "");
    return "<M1UiText value={" + literal(value.trim()) + "}" + spacing + "/>";
  }
  function branch(node) {
    if (ts.isStringLiteralLike(node)) {
      const replacement = content(node.text);
      if (replacement) replace(node.getStart(file), node.end, replacement);
    } else if (ts.isConditionalExpression(node)) {
      branch(node.whenTrue);
      branch(node.whenFalse);
    } else if (ts.isParenthesizedExpression(node)) branch(node.expression);
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
      branch(node.right);
  }
  function staticStrings(expr) {
    if (!expr) return [];
    if (ts.isStringLiteralLike(expr)) return [expr];
    if (ts.isConditionalExpression(expr)) {
      const left = staticStrings(expr.whenTrue),
        right = staticStrings(expr.whenFalse);
      return left.length && right.length ? [...left, ...right] : [];
    }
    return [];
  }
  const client = file.statements.some(
    (s) =>
      ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression) && s.expression.text === "use client",
  );
  let usesServerControl = false;
  const serverControls = new Map();
  if (!client && !/[/\\]components[/\\]ui[/\\]/u.test(filename)) {
    for (const entry of file.statements) {
      if (
        !ts.isImportDeclaration(entry) ||
        !ts.isStringLiteral(entry.moduleSpecifier) ||
        !/^@\/components\/ui\/(?:input|button|native-select|textarea)$/u.test(entry.moduleSpecifier.text)
      )
        continue;
      const names = entry.importClause?.namedBindings;
      if (names && ts.isNamedImports(names))
        for (const spec of names.elements) {
          const original = (spec.propertyName ?? spec.name).text;
          if (shared.has(original)) serverControls.set(spec.name.text, original);
        }
    }
  }
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ["uiString", "uiText"].includes(node.expression.text) &&
      ts.isStringLiteral(node.arguments[0] ?? node)
    )
      messages.add(clean(node.arguments[0].text));
    if (
      client &&
      (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
      ts.isIdentifier(node.expression) &&
      /^(?:set(?:Error|Message|Feedback)|Error)$/u.test(node.expression.text)
    ) {
      for (const value of staticStrings(node.arguments?.[0])) {
        if (!copy(value.text)) continue;
        messages.add(clean(value.text));
        replace(value.getStart(file), value.end, "m1UiString(" + literal(value.text) + ")");
      }
    }
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node,
        tag = opening.tagName.getText(file);
      if (skip.has(tag)) return;
      const props = opening.attributes.properties;
      if (tag === "UiText") {
        const prop = props.find((field) => ts.isJsxAttribute(field) && field.name.getText(file) === "value");
        if (prop?.initializer)
          for (const value of staticStrings(ts.isJsxExpression(prop.initializer) ? prop.initializer.expression : prop.initializer))
            messages.add(clean(value.text));
        return;
      }
      const display = Object.hasOwn(displayProps, tag) && displayProps[tag];
      if (display) {
        for (const prop of props) {
          if (!ts.isJsxAttribute(prop) || !display.includes(prop.name.getText(file)) || !prop.initializer)
            continue;
          const value = prop.initializer;
          const fixed = ts.isStringLiteral(value)
            ? decode(value.text)
            : ts.isJsxExpression(value) && value.expression && ts.isIdentifier(value.expression)
              ? moduleConstants.get(value.expression.text)
              : undefined;
          const sectionTitle = tag === "PageSection" && prop.name.getText(file) === "title";
          if (fixed !== undefined) {
            const translated = content(fixed);
            if (!translated) continue;
            // PageSection derives its stable fragment ID from the source title.
            if (sectionTitle) replace(value.end, value.end, " headingContent={" + translated + "}");
            else replace(value.getStart(file), value.end, "{" + translated + "}");
          } else if (!sectionTitle && ts.isJsxExpression(value) && value.expression) branch(value.expression);
        }
      }
      const fields = props.filter(
        (p) =>
          ts.isJsxAttribute(p) &&
          !display &&
          attributes.has(p.name.getText(file)) &&
          p.initializer &&
          staticStrings(ts.isJsxExpression(p.initializer) ? p.initializer.expression : p.initializer).some(
            (v) => copy(v.text),
          ),
      );
      const intrinsic = /^[a-z][a-z0-9-]*$/u.test(tag);
      const control = serverControls.get(tag);
      if (fields.length && (intrinsic || (client && shared.has(tag)) || control)) {
        const host = control ? "M1UiFormControl" : "M1UiHost";
        if (control) usesServerControl = true;
        fields.forEach((p) =>
          staticStrings(ts.isJsxExpression(p.initializer) ? p.initializer.expression : p.initializer).forEach(
            (v) => messages.add(clean(ts.isJsxExpression(p.initializer) ? v.text : decode(v.text))),
          ),
        );
        replace(
          opening.tagName.getStart(file),
          opening.tagName.end,
          host +
            " tag=" +
            (control ? literal(control) : intrinsic ? literal(tag) : "{" + tag + "}") +
            " fields={" +
            JSON.stringify(fields.map((p) => p.name.getText(file))) +
            "}",
        );
        if (ts.isJsxElement(node))
          replace(node.closingElement.tagName.getStart(file), node.closingElement.tagName.end, host);
      }
      if (tag === "option" && !props.some((p) => ts.isJsxAttribute(p) && p.name.getText(file) === "value"))
        return;
    }
    if (ts.isJsxText(node)) {
      const raw = node.getFullText(file),
        replacement = content(jsxText(raw));
      if (replacement) replace(node.pos, node.end, replacement);
      return;
    }
    if (
      ts.isJsxExpression(node) &&
      node.expression &&
      (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))
    )
      branch(node.expression);
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (!edits.length) return { code: source, messages: [...messages] };
  let at = 0;
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    at = statement.end;
  }
  replace(
    at,
    at,
    '\nimport { UiText as M1UiText, UiHost as M1UiHost, uiString as m1UiString } from "@/components/i18n/ui-copy";\n' +
      (usesServerControl
        ? 'import { UiFormControl as M1UiFormControl } from "@/components/i18n/ui-form-control";\n'
        : ""),
  );
  let code = source;
  for (const edit of edits.sort((a, b) => b.start - a.start))
    code = code.slice(0, edit.start) + edit.text + code.slice(edit.end);
  return { code, messages: [...messages] };
}
module.exports = function uiCopyLoader(source) {
  this.addDependency?.(__filename);
  return inspect(source, this.resourcePath).code;
};
module.exports.inspect = inspect;
module.exports.isFixedReference = isFixedReference;
