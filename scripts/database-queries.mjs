// Reads the Supabase queries of a program and names the columns the schema does not have.
//
// supabase-js reports a wrong column in the type of the rows only: a list whose rows go to `unknown`, to a zod schema or
// to a normalizer compiles whatever it names. `in`, `is`, `order`, `not`, `filter`, `match` and `onConflict` take any text
// for a column. The compiler knows the answer all the same, so the queries are read through it: constants, templates, aliases and embedded
// relations need nothing special in the code.
//
// Not read: the conditions of `or("...")`, and the keys inside a JSON path.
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
  /** The row a foreign key column of this row points to: PostgREST embeds a relation by that column too. */
  const rowBehind = (row, column) => {
    foreignKeys ??= new Map(checker.getPropertiesOfType(propertyType(schema, "Tables")).flatMap(({ name }) => {
      const relationships = propertyType(propertyType(propertyType(schema, "Tables"), name), "Relationships");
      return checker.getTypeArguments(relationships).flatMap((relationship) => {
        const columns = checker.getTypeArguments(propertyType(relationship, "columns"));
        return columns.length === 1 ? [[`${columnsKey(rowOf(name))} ${columns[0].value}`, propertyType(relationship, "referencedRelation").value]] : [];
      });
    }));
    const table = foreignKeys.get(`${columnsKey(row)} ${column}`);
    return table && rowOf(table);
  };

  /** The builders of a receiver: the row of their table, and what is selected so far. */
  const buildersOf = (node) => variants(checker.getTypeAtLocation(node)).flatMap((type) => {
    const name = type.symbol?.name ?? "";
    if (!BUILDER.test(name)) return [];
    const [, , third, result] = checker.getTypeArguments(type);
    const row = name === "PostgrestQueryBuilder" ? propertyType(third, "Row") : third;
    // A client without `<Database>`, or a hand-written one, has rows of any shape.
    return row && !(row.flags & ts.TypeFlags.Any) && !checker.getIndexInfoOfType(row, ts.IndexKind.String) ? [{ row, result }] : [UNTYPED];
  });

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
    const type = checker.getTypeAtLocation(node);
    const types = variants(checker.getBaseConstraintOfType(type) ?? type);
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

  /** Reads a select list down to its embedded relations. `embeds` gets the row of each one, by the path a filter gives it. */
  const readList = (text, row, report, embeds = new Map(), path = "") => {
    for (const item of split(text)) {
      if (item.startsWith(LIST)) {
        if (!holds(row, item.slice(1))) report(`a list of '${item.slice(1)}' is given to another table`);
        continue;
      }
      const [, alias, name, inner] = /^(?:\.\.\.)?(?:([\w-]+)\s*:(?!:)\s*)?([\w*]+)(?:!\w+)*\s*(?:\((.*)\))?/su.exec(item) ?? [];
      if (name === undefined) report(`'${item}' cannot be read`, true);
      else if (inner === undefined) {
        if (name !== "*" && name !== "count" && !has(row, name)) report(`column '${name}' does not exist`);
      } else {
        const embedded = rowOf(name) ?? rowBehind(row, name);
        if (!embedded) {
          report(`relation '${name}' does not exist`);
          continue;
        }
        embeds.set(path + (alias ?? name), embedded);
        readList(inner, embedded, report, embeds, `${path}${alias ?? name}.`);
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

  /** The relations embedded by the select a filter is chained to, or that its variable holds; null when it is not found. */
  const embedsOf = (receiver) => {
    let link = unwrap(receiver);
    for (;;) {
      if (ts.isIdentifier(link)) {
        const target = declarationOf(link);
        if (!target || !ts.isVariableDeclaration(target) || !target.initializer) return null;
        link = unwrap(target.initializer);
      } else if (ts.isCallExpression(link) && ts.isPropertyAccessExpression(link.expression)) {
        if (link.expression.name.text === "select") break;
        link = unwrap(link.expression.expression);
      } else return null;
    }
    const texts = link.arguments[0] ? textsOf(link.arguments[0]) : [];
    if (!texts) return null;
    const embeds = new Map();
    for (const { row } of buildersOf(link.expression.expression)) for (const text of texts) readList(text, row, () => {}, embeds);
    return embeds;
  };

  const optionOf = (options, pattern) => options && ts.isObjectLiteralExpression(options)
    ? options.properties.find((property) => ts.isPropertyAssignment(property) && pattern.test(property.name.getText())) : null;

  const inspectUpsert = (call, report) => {
    const conflict = optionOf(call.arguments[1], /^onConflict$/u);
    if (!conflict) return;
    const texts = textsOf(conflict.initializer);
    if (!texts) return report("the columns of onConflict are chosen at run time", true);
    for (const { row } of buildersOf(call.expression.expression)) for (const text of texts) readList(text, row, report);
  };

  const inspectColumn = (call, report) => {
    const [column, options] = call.arguments;
    const receiver = call.expression.expression;
    const names = call.expression.name.text === "match"
      ? checker.getPropertiesOfType(checker.getTypeAtLocation(column)).map(({ name }) => name) : textsOf(column);
    if (!names) return report("the column is chosen at run time", true);
    const referenced = optionOf(options, /^(?:referencedTable|foreignTable)$/u);
    const relations = referenced ? textsOf(referenced.initializer) : [""];
    if (!relations) return report("the relation is chosen at run time", true);
    for (const text of names) for (const relation of relations) {
      const path = [...relation.split("."), ...text.split("->")[0].split(".")].filter(Boolean);
      const name = path.pop();
      if (path.length === 0) {
        for (const { row, result } of buildersOf(receiver)) {
          // A relation is filtered by its own name too: `.is("proof", null)` keeps the rows without one.
          if (!has(row, name) && !(result && embedsOf(receiver)?.has(name))) report(`column '${name}' does not exist`);
        }
        continue;
      }
      const embeds = embedsOf(receiver);
      const embedded = embeds?.get(path.join(".")) ?? (path.length === 1 ? rowOf(path[0]) : undefined);
      if (!embedded) report(`relation '${path.join(".")}' is not selected in sight`, !embeds);
      else if (!has(embedded, name)) report(`column '${name}' does not exist on '${path.join(".")}'`);
    }
  };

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
    const builders = read ? buildersOf(node.expression.expression) : [];
    if (!builders.length || !node.arguments.length) return;
    queries += 1;
    const reportHere = report(node.expression.name, method, node.arguments[0]);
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
