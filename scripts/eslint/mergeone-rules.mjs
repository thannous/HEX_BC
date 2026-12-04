// Repository conventions that used to be prose in AGENTS.md. Each rule says what to do instead,
// so the instruction reaches the author at the line that needs it.
// Files that predate a rule are listed in config/lint-baselines.json; that list only shrinks.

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
const SLEEP_HELPERS = new Set(["sleep", "pause", "delay"]);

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

/** A delay that sits in a loop of its own function is the interval of a poll, which waits on a condition. */
function isPollInterval(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (LOOPS.has(current.type)) return true;
    if (FUNCTIONS.has(current.type)) return false;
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
      if (!isPollInterval(node)) context.report({ node, messageId: "delay" });
    };
    return {
      NewExpression(node) {
        if (isPromisedDelay(node)) report(node);
      },
      CallExpression(node) {
        const { callee } = node;
        if (callee.type === "MemberExpression" && !callee.computed && callee.property.name === "waitForTimeout") {
          report(node);
        } else if (
          callee.type === "Identifier" && SLEEP_HELPERS.has(callee.name) &&
          node.parent.type === "AwaitExpression" && isPositiveNumber(node.arguments[0])
        ) {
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

export const mergeoneRules = {
  "no-snapshot-assertion": noSnapshotAssertion,
  "no-fixed-delay": noFixedDelay,
  "no-legacy-class": noLegacyClass,
  "no-raw-primitive": noRawPrimitive,
};

const mergeonePlugin = { meta: { name: "mergeone" }, rules: mergeoneRules };

export default mergeonePlugin;
