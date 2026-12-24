// Reads the Supabase queries of a program and names the columns the schema does not have.
//
// supabase-js reports a wrong column in the type of the rows only: a list whose rows go to `unknown`, to a zod schema or
// to a normalizer compiles whatever it names. `in`, `is`, `order`, `not`, `filter`, `match` and `onConflict` take any text
// for a column. The compiler knows the answer all the same, so the queries are read through it: constants, templates,
// aliases and embedded relations need nothing special in the code.
//
// Not read, so a wrong name there passes:
//   - the conditions of `or("...")`, the `referencedTable` of `or` and `limit`, and the keys inside a JSON path;
//   - filters and orders of a helper that types its query by hand (LaneFilter, EmbedRequest, TQuery...), and calls written
//     `query["order"](...)`;
//   - in a list read as text (the two forms below, or a cast): whether the two relations are linked, by one key only, and
//     whether a `!hint` names it. Its relations and its columns are read;
//   - the rows given to `insert` and `update`: the compiler checks them, and the lint refuses the casts that hide them;
//   - `match` on an object that spreads a record beside its own keys, and options changed after they are written;
//   - `is(relation, null)` and `order("relation(column)")` that name an aliased relation by its table: PostgREST wants the
//     alias there;
//   - code outside `src`, and tests.
// Any other name chosen at run time is reported as unreadable, which an exception can answer. A `let` query is read as it
// is first written: give another variable to a select that embeds more.
//
// Every list is read here too, down to the columns of each embedded relation. A result cast to another type hides the
// compiler's answer, and two forms have none:
//   - a list with several possible texts, or put together from readable parts;
//   - a text given to a `SelectList<"table">` (a parameter, a property, `satisfies`), wherever the select is made.
import ts from "typescript";

const COLUMN_METHODS = new Set(["eq", "neq", "gt", "gte", "lt", "lte", "like", "likeAllOf", "likeAnyOf", "ilike", "ilikeAllOf",
  "ilikeAnyOf", "regexMatch", "regexIMatch", "is", "isDistinct", "in", "notIn", "contains", "containedBy", "rangeGt", "rangeGte",
  "rangeLt", "rangeLte", "rangeAdjacent", "overlaps", "textSearch", "not", "filter", "order", "match"]);
const BUILDER = /^Postgrest\w*Builder$/u;
const LIBRARY = /[\\/]postgrest-js[\\/]/u;
/** Stands for the columns of a `SelectList<"table">` inside a text: `\u0000table`. */
const LIST = "\u0000";
const UNREADABLE = Symbol("unreadable");
const UNTYPED = Symbol("untyped");

/**
 * @param {ts.Program} program
 * @param {string[]} files The files whose queries are read.
 * @param {string} databaseFile The module that exports `Database`.
 */
export function readDatabaseQueries(program, files, databaseFile) {
  const checker = program.getTypeChecker();
  const findings = [];
  let queries = 0;

  const propertyType = (type, name) => {
    const property = type && checker.getPropertyOfType(type, name);
    return property ? checker.getTypeOfSymbol(property) : undefined;
  };
  const database = checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(databaseFile)))
    .find(({ name }) => name === "Database");
  const schema = propertyType(checker.getDeclaredTypeOfSymbol(database), "public");
  const rowOf = (table) => ["Tables", "Views"].map((kind) => propertyType(propertyType(propertyType(schema, kind), table), "Row")).find(Boolean);
  const has = (row, column) => Boolean(checker.getPropertyOfType(row, column));
  /** A function that returns the rows of a table is read with the lists of that table. */
  const holds = (row, table) => checker.getPropertiesOfType(rowOf(table)).every(({ name }) => has(row, name));

  const columnsKey = (row) => checker.getPropertiesOfType(row).map(({ name }) => name).sort().join();
  let foreignKeys;
  /**
   * The table a relation names: its own name, or a foreign key, by its column or its constraint. The generated types list
   * the views that show a key's table too: PostgREST never embeds one by a key.
   */
  const relationNamed = (row, name) => {
    if (rowOf(name)) return name;
    const tables = propertyType(schema, "Tables");
    foreignKeys ??= new Map(checker.getPropertiesOfType(tables).flatMap(({ name: table }) =>
      checker.getTypeArguments(propertyType(propertyType(tables, table), "Relationships")).flatMap((relationship) => {
        const target = propertyType(relationship, "referencedRelation").value;
        if (!has(tables, target)) return [];
        const constraint = propertyType(relationship, "foreignKeyName").value;
        const columns = checker.getTypeArguments(propertyType(relationship, "columns"));
        return [[`${columnsKey(rowOf(table))} ${constraint}`, target], [`${columnsKey(rowOf(target))} ${constraint}`, table],
          ...columns.length === 1 ? [[`${columnsKey(rowOf(table))} ${columns[0].value}`, target]] : []];
      })));
    return foreignKeys.get(`${columnsKey(row)} ${name}`);
  };

  /** The builders of a receiver: the row of their table, and what is selected so far. */
  const buildersOf = (node) => variants(baseOf(checker.getTypeAtLocation(node))).flatMap((type) => {
    // `.not(column, "is", null)` answers a narrowed builder and the one it is called on, together.
    if (type.isIntersection()) type = type.types.findLast((part) => BUILDER.test(part.symbol?.name ?? "")) ?? type;
    const name = type.symbol?.name ?? "";
    if (!BUILDER.test(name)) return [];
    const [, , third, result] = checker.getTypeArguments(type);
    const row = name === "PostgrestQueryBuilder" ? propertyType(third, "Row") : third;
    // A client without `<Database>`, or a hand-written one, has rows of any shape.
    return row && !(row.flags & ts.TypeFlags.Any) && !checker.getIndexInfoOfType(row, ts.IndexKind.String) ? [{ row, result }] : [UNTYPED];
  });

  const baseOf = (type) => checker.getBaseConstraintOfType(type) ?? type;

  /** The declaration behind a name, through imports. */
  const declarationOf = (node) => {
    let symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol?.declarations?.[0];
  };
  /** The table of a declaration typed `SelectList<"table">`, or `Columns` where `Columns extends SelectList<"table">`. */
  const listTable = (type) => {
    if (!type || !ts.isTypeReferenceNode(type)) return null;
    if (type.typeName.getText() === "SelectList") return literalText(type.typeArguments[0]);
    const target = declarationOf(type.typeName);
    return target && ts.isTypeParameterDeclaration(target) ? listTable(target.constraint) : null;
  };
  const literalText = (type) => ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal) ? type.literal.text : null;

  /** Every text an expression can hold, or null when one of its parts is known at run time only. */
  const textsOf = (node) => {
    node = unwrap(node);
    if (ts.isAsExpression(node)) return textsOf(node.expression);
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
      const declaration = declarationOf(node);
      const table = listTable(declaration?.type);
      if (table) return [LIST + table];
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) {
        return textsOf(declaration.initializer);
      }
    }
    if (ts.isConditionalExpression(node)) return either([textsOf(node.whenTrue), textsOf(node.whenFalse)]);
    if (ts.isTemplateExpression(node)) {
      return joined([[node.head.text], ...node.templateSpans.flatMap((span) => [textsOf(span.expression), [span.literal.text]])], "");
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return joined([textsOf(node.left), textsOf(node.right)], "");
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee) && callee.text === "columnsOf" && node.typeArguments) return [LIST + literalText(node.typeArguments[0])];
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === "join" && ts.isArrayLiteralExpression(unwrap(callee.expression))
        && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        const separator = node.arguments[0].text;
        return joined(unwrap(callee.expression).elements.map((element) => ts.isSpreadElement(element) ? spreadText(element.expression, separator) : textsOf(element))
          .filter((texts) => texts?.length !== 0), separator);
      }
    }
    const types = variants(baseOf(checker.getTypeAtLocation(node)));
    if (types.every((type) => type.isStringLiteral())) return types.map(({ value }) => value);
    const returned = ts.isCallExpression(node) && ts.isIdentifier(node.expression) ? returnedBy(declarationOf(node.expression)) : null;
    return returned ? textsOf(returned) : null;
  };

  /** The text of `...(condition ? [a] : [])` and `...items.map((item) => text)` with every item it can add; [] for none. */
  const spreadText = (node, separator) => {
    node = unwrap(node);
    const together = (parts) => parts.includes(null) ? null : parts.flat().length ? [parts.flat().join(separator)] : [];
    if (ts.isConditionalExpression(node)) return together([spreadText(node.whenTrue, separator), spreadText(node.whenFalse, separator)]);
    if (ts.isArrayLiteralExpression(node)) return together(node.elements.map((element) => ts.isSpreadElement(element) ? null : textsOf(element)));
    if (!ts.isCallExpression(node)) return null;
    if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "map") {
      const text = returnedBy(node.arguments[0]);
      return text ? together([textsOf(text)]) : null;
    }
    const returned = returnedBy(ts.isIdentifier(node.expression) ? declarationOf(node.expression) : null);
    return returned ? spreadText(returned, separator) : null;
  };
  /** What a function returns, when that is all it does. */
  const returnedBy = (node) => {
    if (node && ts.isVariableDeclaration(node)) node = node.initializer;
    if (!node || !ts.isFunctionLike(node) || !node.body) return null;
    if (!ts.isBlock(node.body)) return node.body;
    const [statement] = node.body.statements;
    return node.body.statements.length === 1 && ts.isReturnStatement(statement) ? statement.expression ?? null : null;
  };

  /**
   * Reads a select list down to its embedded relations. `embeds` gets the row of each one, by the paths a filter can give
   * it: a relation keeps its name beside its alias.
   */
  const readList = (text, row, report, embeds = new Map(), paths = [""], on = "") => {
    for (const item of split(text)) {
      if (item.startsWith(LIST)) {
        if (!holds(row, item.slice(1))) report(`a list of '${item.slice(1)}' is given to another table`);
        continue;
      }
      const [, alias, name, inner] = /^(?:\.\.\.)?(?:([\w-]+)\s*:(?!:)\s*)?([\w*]+)(?:!\w+)*\s*(?:\((.*)\))?/su.exec(item) ?? [];
      if (name === undefined) report(`'${item}' cannot be read`, true);
      else if (inner === undefined) {
        if (name !== "*" && name !== "count" && !has(row, name)) report(`column '${name}' does not exist${on}`);
      } else {
        const table = relationNamed(row, name);
        if (!table) {
          report(`relation '${name}' does not exist${on}`);
          continue;
        }
        const names = paths.flatMap((path) => [path + (alias ?? name), path + name]);
        for (const path of names) embeds.set(path, rowOf(table));
        readList(inner, rowOf(table), report, embeds, names.map((path) => `${path}.`), ` on '${table}'`);
      }
    }
    return embeds;
  };

  /** The message of a supabase-js type error (`{ error: true } & "message"`) anywhere in a selected result. */
  const errorIn = (type, seen = new Set()) => {
    if (!type || seen.has(type)) return null;
    seen.add(type);
    if (type.flags & (ts.TypeFlags.Conditional | ts.TypeFlags.IndexedAccess | ts.TypeFlags.TypeParameter)) return UNREADABLE;
    if (type.isIntersection() && has(type, "error")) {
      const message = type.types.find((part) => part.isStringLiteral());
      if (message) return message.value;
    }
    if (type.isUnion()) return first(type.types, (part) => errorIn(part, seen));
    if (!(type.flags & ts.TypeFlags.Object) || type.aliasSymbol?.name === "Json") return null;
    if (checker.isArrayType(type) || checker.isTupleType(type)) return first(checker.getTypeArguments(type), (part) => errorIn(part, seen));
    return first(checker.getPropertiesOfType(type), (property) => errorIn(checker.getTypeOfSymbol(property), seen));
  };

  const inspectSelect = (call, report) => {
    const [list] = call.arguments;
    let source = unwrap(list);
    const declaration = ts.isIdentifier(source) ? declarationOf(source) : null;
    if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) source = unwrap(declaration.initializer);
    // A cast changes the text the compiler reads, never the text sent.
    const cast = ts.isAsExpression(source) && source.type.getText() !== "const";
    if (!cast && checker.getTypeAtLocation(list).isStringLiteral()) {
      const message = first(buildersOf(call), ({ result }) => errorIn(result));
      if (message !== null) return report(message === UNREADABLE ? "the rows of the list have no known type" : message, message === UNREADABLE);
    }
    const texts = textsOf(list);
    if (!texts) return report("the list is put together at run time", true);
    for (const { row } of buildersOf(call.expression.expression)) for (const text of texts) readList(text, row, report);
  };

  /**
   * The relations embedded by the select a filter is chained to, or that its variable holds. `whole` is false when that
   * select is not found, or takes a `SelectList` that may embed others.
   */
  const embedsOf = (receiver) => {
    const embeds = new Map();
    const unknown = { embeds, whole: false };
    let link = unwrap(receiver);
    for (;;) {
      if (ts.isIdentifier(link)) {
        const target = declarationOf(link);
        if (!target || !ts.isVariableDeclaration(target) || !target.initializer) return unknown;
        link = unwrap(target.initializer);
      } else if (ts.isCallExpression(link) && ts.isPropertyAccessExpression(link.expression)) {
        if (link.expression.name.text === "select") break;
        link = unwrap(link.expression.expression);
      } else return unknown;
    }
    const texts = link.arguments[0] ? textsOf(link.arguments[0]) : [];
    if (!texts) return unknown;
    for (const { row } of buildersOf(link.expression.expression)) for (const text of texts) readList(text, row, () => {}, embeds);
    return { embeds, whole: !texts.some((text) => text.includes(LIST)) };
  };

  /** The texts of an option, written in place or in a constant: null when they are not known, undefined without it. */
  const optionTexts = (options, ...names) => {
    if (!options) return undefined;
    let source = unwrap(options);
    const declaration = ts.isIdentifier(source) ? declarationOf(source) : null;
    if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) source = unwrap(declaration.initializer);
    if (ts.isAsExpression(source)) source = source.expression;
    const written = ts.isObjectLiteralExpression(source) && source.properties.find((property) => names.includes(property.name?.getText()));
    if (written) return textsOf(written.initializer ?? written.name);
    return variants(checker.getTypeAtLocation(options)).some((type) => names.some((name) => has(type, name))
      || checker.getIndexInfoOfType(type, ts.IndexKind.String)) ? null : undefined;
  };

  const inspectUpsert = (call, report) => {
    const texts = optionTexts(call.arguments[1], "onConflict");
    if (texts === undefined) return;
    if (!texts) return report("the columns of onConflict are chosen at run time", true);
    for (const { row } of buildersOf(call.expression.expression)) for (const text of texts) readList(text, row, report);
  };

  const inspectColumn = (call, report) => {
    const [column, options] = call.arguments;
    const receiver = call.expression.expression;
    const method = call.expression.name.text;
    const names = method === "match" ? keysOf(checker.getTypeAtLocation(column)) : textsOf(column);
    if (!names) return report("the column is chosen at run time", true);
    const relations = method === "order" ? optionTexts(options, "referencedTable", "foreignTable") : undefined;
    if (relations === null) return report("the relation is chosen at run time", true);
    const { embeds, whole } = embedsOf(receiver);
    for (let text of names) for (const relation of relations ?? [""]) {
      // `order("relation(column)")` sorts the rows by a column of what they embed.
      if (method === "order") text = text.replace(/^([\w-]+)\((.+)\)$/u, "$1.$2");
      const path = [...relation.split("."), ...text.split("->")[0].split(".")].filter(Boolean);
      const name = path.pop();
      if (path.length === 0) {
        for (const { row } of buildersOf(receiver)) {
          // A relation is filtered by its own name too: `.is("proof", null)` keeps the rows without one.
          if (!has(row, name) && !embeds.has(name)) report(`column '${name}' does not exist`, !whole && /^(?:is|not)$/u.test(method));
        }
        continue;
      }
      const embedded = embeds.get(path.join(".")) ?? (!whole && path.length === 1 ? rowOf(path[0]) : undefined);
      if (!embedded) report(`relation '${path.join(".")}' is not selected in sight`, !whole);
      else if (!has(embedded, name)) report(`column '${name}' does not exist on '${path.join(".")}'`);
    }
  };

  /** The keys of an object, or null when some are known at run time only. */
  const keysOf = (type) => either(variants(baseOf(type)).map((part) => !(part.flags & ts.TypeFlags.Object) || checker.getIndexInfosOfType(part).length
    ? null : checker.getPropertiesOfType(part).map(({ name }) => name)));

  /** What the code declares as `SelectList<"table">`, by name: the only calls and properties worth resolving. */
  const slots = new Map();
  const collect = (node) => {
    const table = (ts.isParameter(node) || ts.isPropertySignature(node)) && listTable(node.type);
    if (table) {
      const owner = ts.isParameter(node) ? node.parent.name ?? node.parent.parent?.name : node.name;
      if (owner) slots.set(owner.getText(), [...slots.get(owner.getText()) ?? [], { node, table }]);
    }
    ts.forEachChild(node, collect);
  };
  const slotOf = (name, declaration) => slots.get(name)?.find(({ node }) => node === declaration);
  const inspectGiven = (value, table, report) => {
    if (value.kind === ts.SyntaxKind.UndefinedKeyword || ts.isIdentifier(value) && value.text === "undefined") return;
    const texts = textsOf(value);
    if (!texts) return report("the list is put together at run time", true);
    for (const text of texts) readList(text, rowOf(table), report);
  };

  const inspect = (node, report) => {
    const value = ts.isSatisfiesExpression(node) ? node.expression : ts.isVariableDeclaration(node) ? node.initializer : null;
    if (value) {
      const table = listTable(node.type);
      if (table) inspectGiven(value, table, report(node, "SelectList", value));
      return;
    }
    if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && slots.has(node.name.getText()) && ts.isObjectLiteralExpression(node.parent)) {
      const type = checker.getContextualType(node.parent);
      const declaration = type && checker.getPropertyOfType(checker.getNonNullableType(type), node.name.getText())?.declarations?.[0];
      const slot = declaration && slotOf(node.name.getText(), declaration);
      const given = node.initializer ?? node.name;
      if (slot) inspectGiven(given, slot.table, report(node, node.name.getText(), given));
      return;
    }
    if (!ts.isCallExpression(node)) return;
    const called = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText();
    if (slots.has(called)) {
      checker.getResolvedSignature(node)?.declaration?.parameters?.forEach((parameter, index) => {
        const slot = slotOf(called, parameter);
        if (slot && node.arguments[index]) inspectGiven(node.arguments[index], slot.table, report(node, called, node.arguments[index]));
      });
    }
    if (!ts.isPropertyAccessExpression(node.expression)) return;
    const method = node.expression.name.text;
    const read = method === "select" ? inspectSelect : method === "upsert" ? inspectUpsert : COLUMN_METHODS.has(method) ? inspectColumn : null;
    if (!read || !node.arguments.length) return;
    const builders = buildersOf(node.expression.expression);
    const reportHere = report(node.expression.name, method, node.arguments[0]);
    if (!builders.length) {
      // Nothing of supabase-js is passed over because its type is written in a form that this file does not know.
      const declaration = checker.getResolvedSignature(node)?.declaration;
      if (declaration && LIBRARY.test(declaration.getSourceFile().fileName)) reportHere("the query cannot be read", true);
      return;
    }
    queries += 1;
    if (builders.includes(UNTYPED)) reportHere("the client is not typed with the schema");
    else read(node, reportHere);
  };

  const sources = files.map((file) => [file, program.getSourceFile(file)]);
  for (const [, source] of sources) if (source.text.includes("SelectList<")) collect(source);
  for (const [file, source] of sources) {
    const visit = (node) => {
      const reported = new Set();
      inspect(node, (at, method, argument) => (message, unreadable = false) => {
        if (reported.has(message)) return;
        reported.add(message);
        findings.push({ file, line: source.getLineAndCharacterOfPosition(at.getStart(source)).line + 1, owner: ownerOf(at), method,
          argument: argument.getText(source).replaceAll(/\s+/gu, " ").slice(0, 100), message, unreadable });
      });
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { queries, findings };
}

/** The outermost named function or constant around a node. */
function ownerOf(node) {
  let owner = "";
  for (let parent = node.parent; parent; parent = parent.parent) {
    if ((ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent) || ts.isMethodDeclaration(parent)) && parent.name) owner = parent.name.getText();
  }
  return owner;
}
function unwrap(node) {
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
}
function variants(type) {
  return type.isUnion() ? type.types : [type];
}
function either(parts) {
  return parts.includes(null) ? null : [...new Set(parts.flat())];
}
function joined(parts, separator) {
  if (parts.includes(null)) return null;
  return parts.reduce((texts, part) => texts.flatMap((text) => part.map((next) => text === null ? next : text + separator + next)), [null]);
}
/** The items of a list, embedded lists whole. */
function split(text) {
  const items = [""];
  let depth = 0;
  for (const character of text) {
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
    if (character === "," && depth === 0) items.push("");
    else items[items.length - 1] += character;
  }
  return items.map((item) => item.trim()).filter(Boolean);
}
function first(items, read) {
  for (const item of items) {
    const found = read(item);
    if (found !== null) return found;
  }
  return null;
}
