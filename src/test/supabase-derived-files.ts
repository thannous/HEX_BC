import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import ts from "typescript";

import { type FunctionFiles, FUNCTIONS_DIRECTORY, mergeFunctionFiles, readFunctionFiles } from "./database-functions";
import { databaseTypesBody, renderDatabaseTypes, TYPE_FILE, verifiedDatabaseTypesBody, writeDatabaseFiles } from "./database-types";
import { requireGitSuccess, runSupabaseMigrationGitGuard } from "./supabase-migration-git-guard";
import {
  computeSupabaseMigrationHashes,
  MANIFEST_PATH,
  readMigrationManifest,
  serializeMigrationManifest,
} from "./supabase-migrations";

// The manifest, the generated types and one file per SQL function are derived from the migrations. The receipt of the
// types is a digest of every migration and function file: two branches that each add a migration therefore always
// conflict on it and on the manifest. The schema of the merge is the two schemas put together, so the types can be
// merged as text, without a database, when each side carries the types of its own migrations and nothing copied from an
// entry the other side changed. A function file comes from the side that changed it, when the other leaves the function
// alone (mergeFunctionFiles). Whenever the merged schema is not established, this module refuses and names
// `npm run supabase:types`.
// Only the rls-matrix check, which compares the merged files with a migrated database, sees the rest: a statement on
// every function of a schema (grant, revoke) beside a function of the other side, a function a migration names only in
// pieces, the nine functions whose body Postgres rebuilds from the tables it reads, and the same change of a table made
// by both sides, which fails when the migrations run.

const MIGRATIONS = "supabase/migrations";
const CONFIG = "supabase/config.toml";
const REGENERATE = "run npm run supabase:types";

export interface SupabaseDerivedFiles {
  /** Commits whose files were put together, or null when the working tree was already valid. */
  merged: { ours: string; theirs: string } | null;
  manifest: string;
  typesBody: string;
  types: string;
  functions: FunctionFiles;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function runGit(root: string, args: string[], input?: Buffer) {
  const result = spawnSync("git", args, { cwd: root, input, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  return { status: result.status ?? 1, stdout: result.stdout ?? Buffer.alloc(0), stderr: String(result.stderr ?? "") };
}

function git(root: string, args: string[], description: string) {
  const { status, stdout, stderr } = runGit(root, args);
  return requireGitSuccess({ status, stdout: stdout.toString("utf8"), stderr }, description);
}

const presentMigrations = (root: string) => fs.readdirSync(path.join(root, MIGRATIONS)).filter((name) => name.endsWith(".sql")).sort();
const committedMigrations = (root: string, commit: string) =>
  git(root, ["ls-tree", "--name-only", "-z", commit, `${MIGRATIONS}/`], `Cannot list the migrations of ${commit}`)
    .split("\0").filter((name) => name.endsWith(".sql")).map((file) => path.basename(file)).sort();

/** The merge to settle: the one in progress, else the last one, when the migrations are still those it put together. */
function mergeSides(root: string) {
  const inProgress = runGit(root, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]);
  if (inProgress.status === 0) {
    return {
      inProgress: true,
      ours: git(root, ["rev-parse", "HEAD"], "Cannot read HEAD").trim(),
      theirs: inProgress.stdout.toString("utf8").trim(),
    };
  }
  const parents = git(root, ["rev-list", "--merges", "--first-parent", "--parents", "-1", "HEAD"], "Cannot find the last merge")
    .trim().split(" ");
  if (parents.length !== 3) return null;
  const [, ours, theirs] = parents;
  const together = new Set([ours, theirs].flatMap((commit) => committedMigrations(root, commit)));
  return presentMigrations(root).join() === [...together].sort().join() ? { inProgress: false, ours, theirs } : null;
}

/** The files the derived ones depend on, as committed, in a directory the ordinary checks can read. */
function extractCommit(root: string, commit: string, target: string) {
  fs.mkdirSync(target);
  const archive = runGit(root, ["archive", "--format=tar", commit, "--", "supabase", TYPE_FILE]);
  requireGitSuccess({ ...archive, stdout: "" }, `Cannot read the migrations of ${commit}`);
  const extracted = spawnSync("tar", ["-xf", "-", "-C", target], { input: archive.stdout, windowsHide: true });
  if (extracted.status !== 0) throw new Error(`Cannot extract ${commit}: ${String(extracted.stderr ?? extracted.error)}`);
}

function verifiedSide(directory: string, label: string) {
  try {
    return verifiedDatabaseTypesBody(directory);
  } catch (error) {
    const reason = messageOf(error);
    throw new Error(`the generated files of ${label} cannot be merged as they are: ${reason}${reason.includes(REGENERATE) ? "" : `; ${REGENERATE}`}`);
  }
}

function commonAncestor(root: string, sides: { ours: string; theirs: string }) {
  const bases = git(root, ["merge-base", "--all", sides.ours, sides.theirs], "Cannot find the common ancestor").trim().split("\n");
  if (bases.length !== 1) throw new Error(`the two sides have ${bases.length} common ancestors; ${REGENERATE}`);
  return bases[0];
}

/**
 * Types generated while a shared migration was edited or deleted keep that change once the migration is restored, and
 * nothing in the merge shows it. A restamp only renames files of its own branch, which the common ancestor does not have.
 */
function assertSharedMigrationsKept(root: string, base: string, commit: string, label: string) {
  const changed = git(root, ["diff", "--no-renames", "--name-only", "--diff-filter=MD", "-z", base, commit, "--", MIGRATIONS],
    `Cannot compare the migrations of ${label}`).split("\0").filter(Boolean).map((file) => path.basename(file));
  if (changed.length > 0) {
    throw new Error(`${label} changed or deleted migrations both sides had: ${changed.slice(0, 5).join(", ")}` +
      `${changed.length > 5 ? ` and ${changed.length - 5} more` : ""}; restore them if they are deployed, then ${REGENERATE}`);
  }
}

const typeOf = (node: ts.Node | undefined, name: string) => node && ts.isTypeLiteralNode(node)
  ? node.members.filter(ts.isPropertySignature).find((member) => (member.name as ts.StringLiteral).text === name)?.type : undefined;
const columnsOf = (node: ts.Node | undefined) => node && ts.isTypeLiteralNode(node)
  ? node.members.map((member) => member.getText().replace(/[;,]$/, "").replace(/\s+/g, " ")).sort().join("\n") : null;

function publicSchema(body: string) {
  const source = ts.createSourceFile(TYPE_FILE, body, ts.ScriptTarget.Latest, true);
  const database = source.statements.filter(ts.isTypeAliasDeclaration).find((statement) => statement.name.text === "Database");
  return typeOf(database?.type, "public");
}

/**
 * The generator copies a table into other entries, where the side that did not change it keeps the former text: the
 * columns of a function that returns its rows, and the relations between tables and views.
 */
function assertCopiesFollow(base: string, ours: string, theirs: string, merged: string) {
  const views = (body: string) => typeOf(publicSchema(body), "Views")?.getText();
  const relations = (body: string) => {
    const tables = typeOf(publicSchema(body), "Tables");
    return tables && ts.isTypeLiteralNode(tables)
      ? tables.members.filter(ts.isPropertySignature).map((table) => typeOf(table.type, "Relationships")?.getText() ?? "").filter((text) => text !== "[]").join("\n") : "";
  };
  for (const [one, other] of [[ours, theirs], [theirs, ours]]) {
    if (views(one) !== views(base) && relations(other) !== relations(base)) {
      throw new Error(`one side changes a view and the other a relation between tables; ${REGENERATE}`);
    }
  }

  const schema = publicSchema(merged);
  const stale: string[] = [];
  let compared = 0;
  const visit = (node: ts.Node) => {
    const table = typeOf(typeOf(node, "SetofOptions"), "to");
    if (table) {
      compared += 1;
      const name = (table as ts.LiteralTypeNode).literal.getText().slice(1, -1);
      const returned = typeOf(node, "Returns");
      const row = typeOf(typeOf(typeOf(schema, "Tables"), name) ?? typeOf(typeOf(schema, "Views"), name), "Row");
      if (columnsOf(returned && ts.isArrayTypeNode(returned) ? returned.elementType : returned) !== columnsOf(row)) stale.push(name);
    }
    ts.forEachChild(node, visit);
  };
  if (schema) visit(schema);
  if (compared !== (merged.match(/\bSetofOptions\b/g) ?? []).length) {
    throw new Error(`the generated types are written in a way this command does not know; ${REGENERATE}`);
  }
  if (stale.length > 0) {
    throw new Error(`one side changes the columns of ${[...new Set(stale)].join(", ")}, which a function of the other side returns; ${REGENERATE}`);
  }
}

function mergeTypesBodies(root: string, directory: string, ancestor: string, ours: string, theirs: string) {
  const base = databaseTypesBody(git(root, ["show", `${ancestor}:${TYPE_FILE}`], "Cannot read the types of the common ancestor"));
  const files = Object.entries({ ours, base, theirs }).map(([name, body]) => {
    const file = path.join(directory, `${name}.ts`);
    fs.writeFileSync(file, body);
    return file;
  });
  const merged = runGit(root, ["merge-file", "-p", "--quiet", ...files]);
  if (merged.status !== 0) throw new Error(`both sides change the same generated types; ${REGENERATE}`);
  const body = merged.stdout.toString("utf8");
  assertCopiesFollow(base, ours, theirs, body);
  return body;
}

function assertOnlyMergedInputs(root: string, ours: string, theirs: string) {
  const [current, left, right] = [root, ours, theirs].map((directory) => computeSupabaseMigrationHashes(directory));
  // Stacked branches: each side generated its types from its own version of the file, and the text merge keeps both.
  const different = Object.keys(left).filter((name) => name in right && left[name] !== right[name]);
  if (different.length > 0) throw new Error(`both sides added these migrations with different contents: ${different.join(", ")}; ${REGENERATE}`);
  // What main deployed stays as it is; for a file of the branch alone, the branch decides.
  const expected = { ...left, ...right };
  const names = [...new Set([...Object.keys(current), ...Object.keys(expected)])].sort();
  const changed = names.filter((name) => current[name] !== expected[name]);
  if (changed.length > 0) {
    throw new Error(`the generated types of neither side know these migrations as they are now: ${changed.slice(0, 5).join(", ")}` +
      `${changed.length > 5 ? ` and ${changed.length - 5} more` : ""}; ` +
      `restore them if they are deployed, otherwise record them (npm run supabase:manifest:add) and ${REGENERATE}`);
  }
  const config = (directory: string) => fs.readFileSync(path.join(directory, CONFIG), "utf8").replace(/\r\n/g, "\n");
  if (config(root) !== config(ours) && config(root) !== config(theirs)) {
    throw new Error(`${CONFIG} is that of neither side; ${REGENERATE}`);
  }
  return {
    ours: Object.keys(left).filter((name) => !(name in right)),
    theirs: Object.keys(right).filter((name) => !(name in left)),
  };
}

/** A migration restamped before it was merged stays under its former name in a branch stacked on it. */
export function mergedUnderAnotherName(root: string, ours: string[], theirs: string[]) {
  // A restamp also rewrites the timestamps a migration mentions.
  const contents = (name: string) => fs.readFileSync(path.join(root, MIGRATIONS, name), "utf8").replace(/\r\n/g, "\n").replace(/\d{14}/g, "");
  const present = (name: string) => fs.existsSync(path.join(root, MIGRATIONS, name));
  const merged = new Map(theirs.filter(present).map((name) => [contents(name), name]));
  return ours.filter(present).flatMap((name) => {
    const other = merged.get(contents(name));
    return other ? [{ name, other }] : [];
  });
}

/**
 * Computes the derived files without writing anything; throws when only a database can tell them.
 * `overtaken`: the merged migrations that a restamp is about to move those of this branch past. The files as they are say
 * nothing of another order, so the two sides are compared again: the result holds in any order (mergeFunctionFiles) when
 * these migrations all came with that merge.
 */
export function planSupabaseDerivedFiles(root = process.cwd(), overtaken: readonly string[] = []): SupabaseDerivedFiles {
  const unmerged = git(root, ["diff", "--name-only", "--diff-filter=U", "-z", "--", MIGRATIONS, CONFIG], "Cannot read the conflicts")
    .split("\0").filter(Boolean);
  if (unmerged.length > 0) throw new Error(`resolve these conflicts first: ${unmerged.join(", ")}`);

  if (overtaken.length === 0) {
    try {
      const typesBody = verifiedDatabaseTypesBody(root);
      return {
        merged: null,
        manifest: fs.readFileSync(path.join(root, MANIFEST_PATH), "utf8"),
        typesBody,
        types: fs.readFileSync(path.join(root, TYPE_FILE), "utf8"),
        functions: readFunctionFiles(root),
      };
    } catch {
      // Conflict markers, or a receipt that is not the one of these migrations: the merge below settles it or refuses.
    }
  }

  const sides = mergeSides(root);
  if (!sides) {
    throw new Error(overtaken.length === 0 ? `the generated types are not those of the migrations and no merge explains it; ${REGENERATE}`
      : `running after ${overtaken.slice(0, 5).join(", ")} may change a function; ${REGENERATE}`);
  }
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "supabase-derived-files-"));
  try {
    const ancestor = commonAncestor(root, sides);
    assertSharedMigrationsKept(root, ancestor, sides.ours, "this branch");
    assertSharedMigrationsKept(root, ancestor, sides.theirs, "the merged branch");
    const [base, ours, theirs, result] = ["base", "ours", "theirs", "result"].map((name) => path.join(temporary, name));
    extractCommit(root, ancestor, base);
    extractCommit(root, sides.ours, ours);
    extractCommit(root, sides.theirs, theirs);
    const added = assertOnlyMergedInputs(root, ours, theirs);
    const [twice] = mergedUnderAnotherName(root, added.ours, added.theirs);
    if (twice) throw new Error(`${twice.name} is already merged as ${twice.other} and would run twice; delete it, then ${REGENERATE}`);
    const earlier = overtaken.filter((name) => !added.theirs.includes(name));
    if (earlier.length > 0) {
      throw new Error(`running after ${earlier.slice(0, 5).join(", ")}, which the last merge did not bring, may change a function; ${REGENERATE}`);
    }
    const typesBody = mergeTypesBodies(root, temporary, ancestor, verifiedSide(ours, "this branch"), verifiedSide(theirs, "the merged branch"));
    const sqlOf = (names: string[]) => names.map((name) => fs.readFileSync(path.join(root, MIGRATIONS, name), "utf8"));
    const { files: functions, conflicts } = mergeFunctionFiles(readFunctionFiles(base), readFunctionFiles(ours), readFunctionFiles(theirs),
      { ours: sqlOf(added.ours), theirs: sqlOf(added.theirs) });
    if (conflicts.length > 0) {
      throw new Error(`both sides change the same functions: ${conflicts.slice(0, 5).join(", ")}` +
        `${conflicts.length > 5 ? ` and ${conflicts.length - 5} more` : ""}; ${REGENERATE}`);
    }

    // The receipt is computed on a copy, so that a refusal leaves the working tree as it was.
    const manifest = serializeMigrationManifest({ ...readMigrationManifest(ours), ...readMigrationManifest(theirs) });
    fs.mkdirSync(path.join(result, "supabase"), { recursive: true });
    fs.cpSync(path.join(root, MIGRATIONS), path.join(result, MIGRATIONS), { recursive: true });
    for (const file of [CONFIG, "supabase/seed.sql"]) {
      if (fs.existsSync(path.join(root, file))) fs.copyFileSync(path.join(root, file), path.join(result, file));
    }
    fs.writeFileSync(path.join(result, MANIFEST_PATH), manifest);
    return { merged: { ours: sides.ours, theirs: sides.theirs }, manifest, typesBody, types: renderDatabaseTypes(typesBody, result, functions), functions };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

/** The commands that lead from a refusal to files read from a database, whatever left the working tree as it is. */
function regenerationSteps(root: string) {
  const sides = mergeSides(root);
  // Without a merge (rebase, cherry-pick, stash, squash), the migrations come on top of HEAD.
  const under = !sides ? "HEAD" : sides.inProgress ? "MERGE_HEAD" : sides.theirs.slice(0, 12);
  const present = presentMigrations(root), merged = committedMigrations(root, under);
  const added = present.filter((name) => !merged.includes(name));
  const twice = mergedUnderAnotherName(root, added, merged).map(({ name }) => name);
  const steps = twice.map((name) => `git rm -f ${MIGRATIONS}/${name}`);
  let recorded: Record<string, string> | null = null;
  try {
    if (twice.length === 0) recorded = readMigrationManifest(root);
  } catch {
    // The conflict markers of the merge, on which manifest:add would stop.
  }
  if (!recorded) steps.push(`git checkout ${under} -- ${MANIFEST_PATH} ${TYPE_FILE} ${FUNCTIONS_DIRECTORY}`);
  if (!recorded || present.some((name) => !(name in recorded))) steps.push("npm run supabase:manifest:add");
  const newest = merged.at(-1) ?? "";
  const overtaken = added.filter((name) => !twice.includes(name) && name.slice(0, 14) <= newest.slice(0, 14));
  if (overtaken.length > 0) {
    if (!sides || sides.inProgress) steps.push("settle any other conflict (git add), then commit the merge or continue the rebase");
    steps.push(`npm run supabase:migrations:restamp -- ${overtaken.map((name) => `${MIGRATIONS}/${name}`).join(" ")}`);
  }
  return [...steps, "npm run supabase:types", "read the changes of supabase/current against the merged branch: a lost line shows as deleted"];
}

export function writeSupabaseDerivedFiles(files: SupabaseDerivedFiles, root = process.cwd()) {
  if (!files.merged) return;
  fs.writeFileSync(path.join(root, MANIFEST_PATH), files.manifest, "utf8");
  writeDatabaseFiles(files, root);
}

/** `npm run supabase:migrations:sync`. */
export function runSupabaseMigrationSyncCli(
  root = process.cwd(),
  { log = console.log, error = console.error }: { log?: (line: string) => void; error?: (line: string) => void } = {},
): number {
  let files: SupabaseDerivedFiles;
  try {
    files = planSupabaseDerivedFiles(root);
  } catch (caught) {
    error(`Sync refused, nothing changed: ${messageOf(caught)}`);
    if (messageOf(caught).includes(REGENERATE)) error(["In this order:", ...regenerationSteps(root)].join("\n  "));
    return 1;
  }
  if (!files.merged) {
    log("The migration manifest, the generated types and the function files already match the migrations.");
    return 0;
  }
  writeSupabaseDerivedFiles(files, root);
  // A merge in progress keeps these files marked as conflicts until they are staged.
  if (runGit(root, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]).status === 0) {
    git(root, ["add", "--all", "--", MANIFEST_PATH, TYPE_FILE, FUNCTIONS_DIRECTORY], "Cannot stage the derived files");
  }
  log(`${MANIFEST_PATH}, ${TYPE_FILE} and ${FUNCTIONS_DIRECTORY} hold both sides of the merge.`);
  try {
    // "push": the additions of this branch compared with the merged one, before or after the merge commit.
    runSupabaseMigrationGitGuard(["--base", files.merged.theirs, "--mode", "push"], { environment: {}, rootDirectory: root });
    log("The migrations of this branch are newer than those merged. Commit the merge.");
  } catch (caught) {
    log(`Commit the merge, then settle this with npm run supabase:migrations:restamp (delete instead a migration already merged under another name):\n${messageOf(caught)}`);
  }
  return 0;
}
