// Repository conventions that used to be prose in AGENTS.md. Each rule says what to do instead,
// so the instruction reaches the author at the line that needs it.
// A file that predates a rule is listed in config/lint-baselines.json with the number of places that
// break it. That number only goes down.
import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SNAPSHOT_MATCHERS = new Set([
  "toMatchSnapshot",
  "toMatchInlineSnapshot",
  "toMatchFileSnapshot",
  "toThrowErrorMatchingSnapshot",
  "toThrowErrorMatchingInlineSnapshot",
  "toMatchAriaSnapshot",
  "toHaveScreenshot",
]);

const LOOPS = new Set(["WhileStatement", "DoWhileStatement", "ForStatement", "ForInStatement", "ForOfStatement"]);
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const EARLY_EXITS = new Set(["BreakStatement", "ReturnStatement", "ThrowStatement"]);
const SLEEP_HELPERS = new Set(["sleep", "pause", "delay"]);
const PROMISE_TIMERS = new Set(["node:timers/promises", "timers/promises"]);

const LEGACY_CLASSES = new Set([
  "btn", "btn-danger", "btn-ghost", "btn-lg", "btn-primary", "btn-secondary", "btn-sm",
  "form-input", "form-input--sm", "form-label", "form-select",
]);

const PRIMITIVE_REPLACEMENTS = {
  button: "Button or IconButton",
  input: "Input",
  select: "NativeSelect or Combobox",
  textarea: "Textarea",
};
const TEXT_INPUT_TYPES = new Set(["text", "number", "email", "password", "search", "tel", "url"]);

const isPositiveNumber = (node) => node?.type === "Literal" && typeof node.value === "number" && node.value > 0;

function leavesEarly(node, visitorKeys) {
  if (FUNCTIONS.has(node.type)) return false;
  if (EARLY_EXITS.has(node.type)) return true;
  return (visitorKeys[node.type] ?? []).some((key) =>
    [node[key]].flat().some((child) => child && typeof child.type === "string" && leavesEarly(child, visitorKeys)));
}

/** `i < 5`, `i < items.length`: a loop test that only counts its turns. */
function onlyCounts(test) {
  const plain = (node) => node.type === "Identifier" || node.type === "Literal" || node.type === "MemberExpression";
  return test.type === "BinaryExpression" && plain(test.left) && plain(test.right);
}

/**
 * A delay is the interval of a poll when the loop of its own function stops on a condition: its test
 * asks something else than a count, or its body can leave early. A loop that always runs its full count
 * only multiplies the delay.
 */
function isPollInterval(node, visitorKeys) {
  for (let current = node.parent; current; current = current.parent) {
    if (FUNCTIONS.has(current.type)) return false;
    if (!LOOPS.has(current.type)) continue;
    // `for…of` and `for…in` have no test; `for (;;)` has a null one.
    return Boolean(current.test && !onlyCounts(current.test)) || leavesEarly(current.body, visitorKeys);
  }
  return false;
}

function isSetTimeout(callee) {
  if (callee.type === "Identifier") return callee.name === "setTimeout";
  return callee.type === "MemberExpression" && !callee.computed && callee.property.name === "setTimeout";
}

/** `new Promise((resolve) => setTimeout(resolve, 500))`, with or without braces. */
function isPromisedDelay(node) {
  if (node.callee.type !== "Identifier" || node.callee.name !== "Promise") return false;
  const [executor] = node.arguments;
  if (!executor || !FUNCTIONS.has(executor.type)) return false;
  const body = executor.body.type === "BlockStatement" && executor.body.body.length === 1 &&
    executor.body.body[0].type === "ExpressionStatement"
    ? executor.body.body[0].expression
    : executor.body;
  if (body.type !== "CallExpression" || !isSetTimeout(body.callee)) return false;
  const [callback, delay] = body.arguments;
  // The timer's callback is the resolver itself: nothing else happens when the delay elapses.
  return callback?.type === "Identifier" && isPositiveNumber(delay);
}

const noSnapshotAssertion = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      snapshot:
        "No snapshot: a snapshot is accepted when it changes, so it cannot turn red for the behaviour it names. Assert the value the reader cares about.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type === "MemberExpression" && !callee.computed && SNAPSHOT_MATCHERS.has(callee.property.name)) {
          context.report({ node: callee.property, messageId: "snapshot" });
        }
      },
    };
  },
};

const layoutMetric = /^(?:width|height|left|right|top|bottom|(?:client|offset|scroll)(?:Width|Height|Left|Top)|fontSize)$/u;
const comparison = /^to(?:Be|Equal|StrictEqual|BeCloseTo|Be(?:Less|Greater)Than(?:OrEqual)?)$/u;

function literalLayout(property, expected, css = false) {
  if (!property || !expected) return false;
  if (expected.type === "UnaryExpression" && expected.operator === "-") expected = expected.argument;
  if (expected.type !== "Literal") return false;
  if (typeof expected.value === "number") return expected.value !== 0 && layoutMetric.test(property);
  if (typeof expected.value !== "string") return false;
  if (/color$/iu.test(property)) return /^(?:#|(?:rgb|hsl|lab|lch|oklab|oklch)a?\()/iu.test(expected.value) ||
    (css && /^[a-z]+$/iu.test(expected.value) && !/^(?:inherit|transparent|currentColor)$/iu.test(expected.value));
  return (css || layoutMetric.test(property)) && /(?:^|\s)-?[\d.]+(?:px|rem|em)\b/iu.test(expected.value);
}

function layoutAssertion(actual, expected) {
  if (!actual) return false;
  switch (actual.type) {
    case "AwaitExpression": return layoutAssertion(actual.argument, expected);
    case "ArrowFunctionExpression": return layoutAssertion(actual.body, expected);
    case "ChainExpression": case "TSNonNullExpression": return layoutAssertion(actual.expression, expected);
    case "CallExpression": return actual.callee.property?.name === "evaluate" && layoutAssertion(actual.arguments[0], expected);
    case "BinaryExpression":
      return /^(?:[<>]=?|[!=]==?)$/u.test(actual.operator) &&
        (layoutAssertion(actual.left, actual.right) || layoutAssertion(actual.right, actual.left));
    case "MemberExpression": return literalLayout(actual.computed ? actual.property.value : actual.property.name, expected);
    default: return false;
  }
}

const noLiteralLayoutAssertion = {
  meta: {
    type: "problem",
    schema: [],
    messages: { layout: "Assert visibility, fit or relative position. Read a breakpoint from the page with readWidthThreshold." },
  },
  create(context) {
    return {
      CallExpression({ callee, arguments: [expected, cssValue] }) {
        if (callee.type !== "MemberExpression" || callee.computed) return;
        const matcher = callee.property.name;
        if (matcher !== "toHaveCSS" && !comparison.test(matcher)) return;
        const call = callee.object.property?.name === "not" ? callee.object.object : callee.object;
        if (call.type !== "CallExpression" || !(call.callee.name === "expect" ||
          (call.callee.object?.name === "expect" && call.callee.property?.name === "poll"))) return;
        if (matcher === "toHaveCSS" ? literalLayout(expected?.value, cssValue, true) : layoutAssertion(call.arguments[0], expected)) {
          context.report({ node: callee.property, messageId: "layout" });
        }
      },
    };
  },
};

const noFixedDelay = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      delay:
        "Wait on a condition (expect.poll, vi.waitFor, a locator assertion), never on a fixed delay. In the estimate editor, flush with Ctrl+S instead of waiting for the automatic save. When the delay itself is the subject, disable this line and give the reason.",
    },
  },
  create(context) {
    const report = (node) => {
      if (!isPollInterval(node, context.sourceCode.visitorKeys)) context.report({ node, messageId: "delay" });
    };
    // `setTimeout` of node:timers/promises is a sleep: local names it was imported under, and namespaces.
    const promiseTimers = new Set();
    const timerNamespaces = new Set();
    return {
      ImportDeclaration(node) {
        if (!PROMISE_TIMERS.has(node.source.value)) return;
        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier") timerNamespaces.add(specifier.local.name);
          else if (specifier.imported.name === "setTimeout") promiseTimers.add(specifier.local.name);
        }
      },
      NewExpression(node) {
        if (isPromisedDelay(node)) report(node);
      },
      CallExpression(node) {
        const { callee } = node;
        const member = callee.type === "MemberExpression" && !callee.computed ? callee.property.name : null;
        if (member === "waitForTimeout") {
          report(node);
        } else if (!isPositiveNumber(node.arguments[0])) {
          return;
        } else if (callee.type === "Identifier" && promiseTimers.has(callee.name)) {
          report(node);
        } else if (member === "setTimeout" && callee.object.type === "Identifier" && timerNamespaces.has(callee.object.name)) {
          report(node);
        } else if (callee.type === "Identifier" && SLEEP_HELPERS.has(callee.name) && node.parent.type === "AwaitExpression") {
          report(node);
        }
      },
    };
  },
};

const noLegacyClass = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      legacy:
        "'{{name}}' is a legacy class. Use the components of @/components/ui (Button, Input, Label, NativeSelect) and their variants.",
    },
  },
  create(context) {
    const check = (node, text) => {
      for (const name of String(text).split(/\s+/u)) {
        if (LEGACY_CLASSES.has(name)) context.report({ node, messageId: "legacy", data: { name } });
      }
    };
    return {
      "JSXAttribute[name.name='className'] Literal"(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      "JSXAttribute[name.name='className'] TemplateElement"(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
};

const noRawPrimitive = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      primitive:
        "Use {{replacement}} from @/components/ui instead of a raw <{{name}}>. When no component of @/components/ui matches, disable this line and say why.",
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier") return;
        const name = node.name.name;
        const replacement = PRIMITIVE_REPLACEMENTS[name];
        if (!replacement) return;
        if (name === "input") {
          const type = node.attributes.find(
            (attribute) => attribute.type === "JSXAttribute" && attribute.name.name === "type",
          );
          // Checkboxes, radios, file pickers, ranges and hidden fields have no counterpart in @/components/ui.
          if (type && !(type.value?.type === "Literal" && TEXT_INPUT_TYPES.has(type.value.value))) return;
        }
        context.report({ node: node.name, messageId: "primitive", data: { name, replacement } });
      },
    };
  },
};

const BASELINE_OPTION = [{
  type: "object",
  properties: { baseline: { type: "object", additionalProperties: { type: "integer", minimum: 1 } } },
  additionalProperties: false,
}];

/**
 * Lets a rule take `{ baseline: { "<file>": <count> } }`. A listed file is silent at exactly its count.
 * One more reports every place, so the new one cannot hide behind the old ones; one fewer asks to lower
 * the entry, so the count cannot be spent again later.
 */
function withBaseline(rule) {
  return {
    meta: {
      ...rule.meta,
      schema: BASELINE_OPTION,
      messages: {
        ...rule.meta.messages,
        grown:
          "{{found}} places break {{rule}} here and {{allowed}} predate it (config/lint-baselines.json). Fix the new ones: an entry never grows.",
        shrunk:
          "{{found}} places break {{rule}} here, fewer than the {{allowed}} of config/lint-baselines.json. {{action}}",
      },
    },
    create(context) {
      const file = path.relative(context.cwd, context.filename).split(path.sep).join("/");
      const allowed = context.options[0]?.baseline?.[file] ?? 0;
      const found = [];
      const listeners = rule.create(Object.create(context, { report: { value: (problem) => found.push(problem) } }));
      return {
        ...listeners,
        "Program:exit"(node) {
          listeners["Program:exit"]?.(node);
          const data = { found: String(found.length), allowed: String(allowed), rule: context.id };
          if (found.length > allowed) {
            for (const problem of found) context.report(problem);
            if (allowed > 0) context.report({ node, loc: { line: 1, column: 0 }, messageId: "grown", data });
          } else if (found.length < allowed) {
            const action = found.length === 0 ? "Remove its entry." : `Lower its entry to ${found.length}.`;
            context.report({ node, loc: { line: 1, column: 0 }, messageId: "shrunk", data: { ...data, action } });
          }
        },
      };
    },
  };
}

const noPlanServerImport = {
  meta: {
    type: "problem",
    schema: [],
    messages: { server: "Pass data into the estimate plan. Load server dependencies in the caller, or import only their types." },
  },
  create(context) {
    function check(node) {
      if (node.importKind === "type" || node.exportKind === "type") return;
      if (node.specifiers?.length && node.specifiers.every((s) => s.importKind === "type" || s.exportKind === "type")) return;
      const source = node.source ?? node.arguments?.[0];
      if (typeof source?.value !== "string") return;
      const name = source.value.replace(/\.[cm]?[jt]sx?$/u, "");
      if (/(?:^|[/-])server(?:-context|-only)?$/u.test(name) || /(?:^|\/)supabase\/service-role$/u.test(name)) {
        context.report({ node: source, messageId: "server" });
      }
    }
    return {
      ImportDeclaration: check, ExportNamedDeclaration: check, ExportAllDeclaration: check, ImportExpression: check,
      "CallExpression[callee.name='require']": check,
    };
  },
};

/** The path's own file, whether it is written with its extension or not; null when it cannot be read. */
function openModule(base) {
  for (const extension of ["", ".ts", ".tsx"]) {
    if (!extension && !/\.[cm]?tsx?$/u.test(base)) continue;
    try {
      return openSync(base + extension, "r");
    } catch { /* The next extension. */ }
  }
  return null;
}

// One answer per module for the whole run: hundreds of screens import the same few dozen.
const serverActionModules = new Map();

/** A server action module: a file of an `_actions` folder, or one that opens with the "use server" directive. */
function isServerActionModule(source, context) {
  if (/\/_actions\//u.test(source)) return true;
  const base = source.startsWith("@/")
    ? path.join(context.cwd, "src", source.slice(2))
    : source.startsWith(".") ? path.resolve(path.dirname(context.filename), source) : null;
  if (!base) return false;
  if (!serverActionModules.has(base)) {
    const file = openModule(base);
    const head = Buffer.alloc(512);
    // A directive comes before any import, after comments at most.
    const text = file === null ? "" : head.toString("utf8", 0, readSync(file, head, 0, head.length, 0));
    if (file !== null) closeSync(file);
    serverActionModules.set(base, /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use server["']/u.test(text));
  }
  return serverActionModules.get(base);
}

/** Whether this code calls one of these functions, outside an inner `try` that catches for itself. */
function callsAny(node, names, visitorKeys) {
  if (node.type === "CallExpression" && node.callee.type === "Identifier" && names.has(node.callee.name)) return true;
  return (visitorKeys[node.type] ?? []).some((key) => {
    if (node.type === "TryStatement" && key === "block" && node.handler) return false;
    return [node[key]].flat().some((child) => child && typeof child.type === "string" && callsAny(child, names, visitorKeys));
  });
}

/** Whether this read is only reached for a class of ours (`error instanceof TakeoffActionError`), which no server throws here. */
function isNarrowedToOwnClass(member, name) {
  const narrows = (test) => test.type === "LogicalExpression" && test.operator === "&&"
    ? narrows(test.left) || narrows(test.right)
    : test.type === "BinaryExpression" && test.operator === "instanceof" && test.left.name === name && test.right.name !== "Error";
  for (let node = member; node.parent && !FUNCTIONS.has(node.type); node = node.parent) {
    const { parent } = node;
    if ((parent.type === "ConditionalExpression" || parent.type === "IfStatement") && parent.consequent === node && narrows(parent.test)) return true;
    if (parent.type === "LogicalExpression" && parent.operator === "&&" && parent.right === node && narrows(parent.left)) return true;
  }
  return false;
}

/**
 * In production React replaces the text of an error a server action throws. A `catch` around the call of an
 * imported action therefore never reads `.message` itself: actionErrorMessage tells the server's error from
 * a refusal's own text. A `catch` that guards no such call, around a fetch for instance, is left alone, and so
 * is a text read from a class of ours. Not seen: an action received as a prop or called through a function of
 * the file, and an error handed whole to another function.
 */
const noServerActionErrorText = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      text:
        "In production React replaces the text of an error a server action throws (« Minified React error #441 »). Show actionErrorMessage(error, \"…\") from @/lib/http/action-refusal, and return an expected refusal from the action with answerRefusal.",
    },
  },
  create(context) {
    const { sourceCode } = context;
    const imports = [];
    const handlers = [];
    const reads = (owner) => sourceCode.getDeclaredVariables(owner).flatMap((variable) =>
      variable.references.flatMap(({ identifier }) => {
        let value = identifier;
        while (value.parent.type === "TSAsExpression" || value.parent.type === "TSNonNullExpression") value = value.parent;
        const member = value.parent;
        return member.type === "MemberExpression" && member.object === value && !member.computed &&
          member.property.name === "message" && !isNarrowedToOwnClass(member, identifier.name) ? [member.property] : [];
      }));
    const handle = (owner, guarded) => {
      const found = reads(owner);
      if (found.length) handlers.push({ guarded, found });
    };
    return {
      ImportDeclaration(node) {
        if (node.importKind !== "type") imports.push(node);
      },
      TryStatement(node) {
        if (node.handler) handle(node.handler, node.block);
      },
      "CallExpression[callee.type='MemberExpression']"({ callee, arguments: [first, second] }) {
        const handler = callee.property.name === "catch" ? first : callee.property.name === "then" ? second : null;
        if (handler && FUNCTIONS.has(handler.type)) handle(handler, callee.object);
      },
      "Program:exit"() {
        // The imported modules are only read for a file whose `catch` shows a text: a few hundred of them.
        if (!handlers.length) return;
        const actions = new Set(imports.filter((node) => isServerActionModule(node.source.value, context)).flatMap((node) =>
          node.specifiers.filter((specifier) => specifier.importKind !== "type").map((specifier) => specifier.local.name)));
        if (!actions.size) return;
        for (const { guarded, found } of handlers) {
          if (callsAny(guarded, actions, sourceCode.visitorKeys)) for (const node of found) context.report({ node, messageId: "text" });
        }
      },
    };
  },
};

/** The variable a name stands for where it is read, or null when the file does not declare it. */
const variableNamed = (scope, name) => {
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(name);
    if (variable) return variable;
  }
  return null;
};

const QUERY_METHODS = new Set([
  "rpc", "schema", "upsert", "eq", "neq", "like", "likeAllOf", "likeAnyOf", "ilike", "ilikeAllOf", "ilikeAnyOf", "regexMatch",
  "regexIMatch", "isDistinct", "notIn", "containedBy", "overlaps", "rangeGt", "rangeGte", "rangeLt", "rangeLte", "rangeAdjacent",
  "textSearch",
]);
/** Names that arrays, strings, schemas and elements have too: a query only when the chain starts at a client. */
const SHARED_QUERY_METHODS = new Set([
  "select", "gt", "gte", "lt", "lte", "is", "in", "contains", "match", "not", "or", "filter", "order", "limit", "range",
]);
/** A variable or a property that its name calls a query: a filter helper receives one as a parameter. */
const QUERY_NAME = /(?:query|request|builder|client|supabase)$/iu;
/** The two that write a row are always queries, except on a hash. */
const ROW_WRITES = new Set(["insert", "update"]);
const HASH = /^(?:\w+\.)*\w*(?:hash|hmac)\b/iu;

/** What a function of this file returns: `const table = () => client.from("products")`. */
const returnedBy = (definition) => {
  const fn = definition?.type === "FunctionName" ? definition.node : definition?.type === "Variable" ? definition.node.init : null;
  if (!fn || !FUNCTIONS.has(fn.type)) return null;
  return fn.body.type === "BlockStatement" ? fn.body.body.findLast(({ type }) => type === "ReturnStatement")?.argument : fn.body;
};

/**
 * `as never` and `as any` accept every table, column, payload or argument: the generated types of the database no longer
 * see the query, and a migration that renames a column leaves TypeScript green. A function given to the call is not part
 * of its argument: `.filter((row) => ...)` of an array holds code of its own.
 */
const noUncheckedQueryArgument = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      cast:
        "Do not cast an argument of a database call to `{{type}}`: it hides a table, a column or a value the schema does not have. Use the generated types. A select list: selectColumns (src/lib/supabase). A null that a function accepts, or a column that a trigger fills: NullableArguments and FilledOnInsert in src/types/database.ts, once the SQL says so.",
    },
  },
  create(context) {
    const { visitorKeys } = context.sourceCode;
    const inspect = (node) => {
      if (FUNCTIONS.has(node.type)) return;
      if (node.type === "TSAsExpression" || node.type === "TSTypeAssertion") {
        let annotation = node.typeAnnotation;
        while (annotation.type === "TSArrayType" || annotation.type === "TSTypeOperator") annotation = annotation.elementType ?? annotation.typeAnnotation;
        const type = { TSNeverKeyword: "never", TSAnyKeyword: "any" }[annotation?.type];
        if (type) context.report({ node: node.typeAnnotation, messageId: "cast", data: { type } });
      }
      // A call inside an argument or a receiver is inspected on its own visit.
      if (node.type === "CallExpression" && isQueryCall(node)) return;
      for (const key of visitorKeys[node.type] ?? []) {
        if (key === "typeAnnotation") continue;
        for (const child of [node[key]].flat()) if (child && typeof child.type === "string") inspect(child);
      }
    };
    /** `client.from(...)`, but `Array.from(...)`, `Buffer.from(...)` and the like belong to a class. */
    const isFrom = (callee) => callee.property.name === "from" && !(callee.object.type === "Identifier" && /^[A-Z]/u.test(callee.object.name));
    const startsAtClient = (node, seen = new Set()) => {
      if (!node || seen.has(node)) return false;
      seen.add(node);
      if (["AwaitExpression", "TSAsExpression", "TSNonNullExpression", "ChainExpression"].includes(node.type)) {
        return startsAtClient(node.argument ?? node.expression, seen);
      }
      if (node.type === "Identifier") {
        const [definition] = variableNamed(context.sourceCode.getScope(node), node.name)?.defs ?? [];
        return QUERY_NAME.test(node.name)
          || definition?.type === "Variable" && definition.node.id.type === "Identifier" && startsAtClient(definition.node.init, seen);
      }
      if (node.type === "MemberExpression") return !node.computed && QUERY_NAME.test(node.property.name);
      if (node.type !== "CallExpression") return false;
      if (node.callee.type === "Identifier") {
        const [definition] = variableNamed(context.sourceCode.getScope(node), node.callee.name)?.defs ?? [];
        return startsAtClient(returnedBy(definition), seen);
      }
      if (node.callee.type !== "MemberExpression") return false;
      return isFrom(node.callee) || node.callee.property.name === "rpc" || startsAtClient(node.callee.object, seen);
    };
    const isQueryCall = ({ callee }) => {
      if (callee.type !== "MemberExpression" || callee.computed) return false;
      const { name } = callee.property;
      if (ROW_WRITES.has(name)) return !HASH.test(context.sourceCode.getText(callee.object));
      return QUERY_METHODS.has(name) || isFrom(callee) || SHARED_QUERY_METHODS.has(name) && startsAtClient(callee.object);
    };
    return {
      CallExpression(node) {
        if (!isQueryCall(node)) return;
        inspect(node.callee.object);
        node.arguments.forEach(inspect);
      },
    };
  },
};

/** Without `<Database>`, the tables, the columns and the rows of a client are of any shape. */
const noUntypedDatabaseClient = {
  meta: {
    type: "problem",
    schema: [],
    messages: { bare: "Write `SupabaseClient<Database>` (@/types/database): without the schema, a client accepts every table and every column." },
  },
  create(context) {
    return {
      TSTypeReference(node) {
        if (node.typeArguments || node.typeName.type !== "Identifier") return;
        const [definition] = variableNamed(context.sourceCode.getScope(node), node.typeName.name)?.defs ?? [];
        if (definition?.type === "ImportBinding" && definition.parent.source.value === "@supabase/supabase-js"
          && definition.node.imported?.name === "SupabaseClient") context.report({ node, messageId: "bare" });
      },
    };
  },
};

export const mergeoneRules = {
  "no-untyped-database-client": noUntypedDatabaseClient,
  "no-unchecked-query-argument": noUncheckedQueryArgument,
  "no-server-action-error-text": noServerActionErrorText,
  "no-raw-disclosure": withBaseline({
    meta: { type: "problem", schema: [], messages: { disclosure: "Use Disclosure from @/components/ui/disclosure for collapsible content." } },
    create(context) {
      return {
        "JSXOpeningElement[name.name='details']"(node) {
          context.report({ node: node.name, messageId: "disclosure" });
        },
      };
    },
  }),
  "no-plan-server-import": noPlanServerImport,
  "no-literal-layout-assertion": noLiteralLayoutAssertion,
  "no-snapshot-assertion": withBaseline(noSnapshotAssertion),
  "no-fixed-delay": withBaseline(noFixedDelay),
  "no-legacy-class": withBaseline(noLegacyClass),
  "no-raw-primitive": withBaseline(noRawPrimitive),
};

// ESLint keys its cache on a plugin's name and version, not on its code. The version is a digest of this
// file, so a rule that changes relints the files a warm cache would have skipped.
const version = createHash("sha256").update(readFileSync(fileURLToPath(import.meta.url))).digest("hex").slice(0, 16);

const mergeonePlugin = { meta: { name: "mergeone", version }, rules: mergeoneRules };

export default mergeonePlugin;
