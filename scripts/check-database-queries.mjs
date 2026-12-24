import path from "node:path";
import { pathToFileURL } from "node:url";

import ts from "typescript";

import { readDatabaseQueries } from "./database-queries.mjs";

/**
 * Lists put together in a way the check cannot read. Each one names its file, its function and why nothing is lost.
 * A column that does not exist has no exception.
 */
const UNREAD = [
  {
    file: "src/lib/estimates/server-context.ts",
    owner: "getVersionAccessOrThrow",
    reason: "Joins the lists of its callers without repeating a column. Each is a SelectList, read where it is written.",
  },
];

/** The application files of the TypeScript project, and a program that reads them. */
export function applicationProgram(root) {
  const config = ts.getParsedCommandLineOfConfigFile(path.join(root, "tsconfig.json"), { noEmit: true, incremental: false },
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: ({ messageText }) => { throw new Error(ts.flattenDiagnosticMessageText(messageText, "\n")); } });
  const source = path.join(root, "src") + path.sep;
  const files = config.fileNames.filter((file) => path.normalize(file).startsWith(source)
    && !/\.d\.ts$|\.(?:test|spec|bench|typecheck)\.tsx?$|\.test-utils\.tsx?$/u.test(file) && !file.includes("/src/test/"));
  const declarations = config.fileNames.filter((file) => file.endsWith(".d.ts") && path.normalize(file).startsWith(source));
  return { files, program: ts.createProgram([...files, ...declarations], config.options) };
}

export function databaseQueryProblems(root, unread = UNREAD) {
  const { files, program } = applicationProgram(root);
  const { queries, findings } = readDatabaseQueries(program, files, path.join(root, "src/types/database.ts"));
  const used = new Set();
  const problems = findings.flatMap(({ file, line, owner, method, argument, message, unreadable }) => {
    const name = path.relative(root, file).split(path.sep).join("/");
    const exception = unreadable && unread.find((entry) => entry.file === name && entry.owner === owner);
    if (exception) {
      used.add(exception);
      return [];
    }
    return [`${name}:${line} ${method}(${argument}): ${message}`];
  });
  for (const entry of unread) if (!used.has(entry)) problems.push(`${entry.file}: ${entry.owner} is read now. Remove its exception from scripts/check-database-queries.mjs.`);
  return { queries, problems };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { queries, problems } = databaseQueryProblems(process.cwd());
  if (problems.length) {
    console.error([
      `Database queries failed (${problems.length}):`, ...problems, "",
      "A column must exist in src/types/database.ts. A list must be readable here: text, constants, templates,",
      "`selectColumns(...)`, or a parameter or property typed `SelectList<\"table\">` (src/lib/supabase/select-columns.ts).",
    ].join("\n"));
    process.exitCode = 1;
  } else {
    console.log(`Database queries passed (${queries} lists, filters and orders read against the schema).`);
  }
}
