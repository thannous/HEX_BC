import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  inspectSupabaseMigrations,
  MAX_FUTURE_MIGRATION_TIMESTAMP_SKEW_MS,
  parseUtcMigrationTimestamp,
} from "@/test/supabase-migrations";

const SHA1_PATTERN = /^[0-9a-f]{40}$/i;
const ZERO_SHA = "0".repeat(40);
const MIGRATIONS_DIRECTORY = "supabase/migrations";
const MANIFEST_PATH = "supabase/migrations.manifest.json";

export type MigrationDiffMode = "local" | "pull_request" | "push";

export interface GitChangeRecord {
  status: string;
  path: string;
  previousPath?: string;
}

export interface GitCommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export interface MigrationGitGuardDependencies {
  environment?: Record<string, string | undefined>;
  executeGit?: (args: string[]) => GitCommandResult;
  rootDirectory?: string;
}

interface MigrationGitGuardOptions {
  base?: string;
  mode?: MigrationDiffMode;
}

function normalizeGitPath(filePath: string) {
  return filePath.replace(/\\/g, "/");
}

function runGit(rootDirectory: string, args: string[]): GitCommandResult {
  const result = spawnSync("git", args, {
    cwd: rootDirectory,
    encoding: "utf8",
    shell: false,
    windowsHide: true,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

export function requireGitSuccess(result: GitCommandResult, description: string) {
  if (result.status !== 0) {
    const details = result.stderr.trim() || result.stdout.trim() || "unknown Git error";
    throw new Error(`${description}: ${details}`);
  }
  return result.stdout;
}

function assertCommitSha(value: string, label: string) {
  const sha = value.trim();
  if (!SHA1_PATTERN.test(sha) || sha === ZERO_SHA) {
    throw new Error(`${label} must be a non-zero 40-character Git commit SHA`);
  }
  return sha.toLowerCase();
}

function parseOptions(argv: string[]): MigrationGitGuardOptions {
  const options: MigrationGitGuardOptions = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--base") {
      const value = argv[index + 1];
      if (!value) {
        throw new Error("--base requires a commit SHA");
      }
      options.base = value;
      index += 1;
    } else if (argument === "--mode") {
      const value = argv[index + 1];
      if (!value || !["local", "pull_request", "push"].includes(value)) {
        throw new Error("--mode must be local, pull_request or push");
      }
      options.mode = value as MigrationDiffMode;
      index += 1;
    } else {
      throw new Error(`Unknown migration Git guard option: ${argument}`);
    }
  }
  return options;
}

export function parseGitNameStatus(output: string): GitChangeRecord[] {
  if (!output) {
    return [];
  }
  const tokens = output.split("\0");
  if (tokens.at(-1) === "") {
    tokens.pop();
  }

  const records: GitChangeRecord[] = [];
  for (let index = 0; index < tokens.length; ) {
    const status = tokens[index++];
    if (!/^(?:[ACDMRTUXB]|[RC]\d{1,3})$/.test(status)) {
      throw new Error(`Unrecognized Git name-status record: ${status || "<empty>"}`);
    }

    if (/^[RC]\d{1,3}$/.test(status)) {
      const previousPath = tokens[index++];
      const filePath = tokens[index++];
      if (!previousPath || !filePath) {
        throw new Error(`Incomplete Git rename/copy record: ${status}`);
      }
      records.push({
        status,
        previousPath: normalizeGitPath(previousPath),
        path: normalizeGitPath(filePath),
      });
      continue;
    }

    const filePath = tokens[index++];
    if (!filePath) {
      throw new Error(`Incomplete Git name-status record: ${status}`);
    }
    records.push({ status, path: normalizeGitPath(filePath) });
  }
  return records;
}

function maximumBaseTimestamp(baseMigrationPaths: string[]) {
  return baseMigrationPaths
    .map(normalizeGitPath)
    .filter((filePath) => filePath.startsWith(`${MIGRATIONS_DIRECTORY}/`))
    .map((filePath) => path.posix.basename(filePath).match(/^(\d{14})_/)?.[1])
    .filter((timestamp): timestamp is string => Boolean(timestamp))
    .sort()
    .at(-1);
}

export function validateSupabaseMigrationGitChanges(input: {
  baseMigrationPaths: string[];
  now?: Date;
  records: GitChangeRecord[];
  rootDirectory?: string;
}) {
  const rootDirectory = input.rootDirectory ?? process.cwd();
  const errors: string[] = [];
  const baseMaximumTimestamp = maximumBaseTimestamp(input.baseMigrationPaths);
  const maximumAllowedTimestamp =
    (input.now ?? new Date()).getTime() +
    MAX_FUTURE_MIGRATION_TIMESTAMP_SKEW_MS;

  for (const record of input.records) {
    const filePath = normalizeGitPath(record.path);
    const statusCode = record.status[0];

    if (filePath === MANIFEST_PATH) {
      if (!new Set(["A", "M"]).has(statusCode)) {
        errors.push(`migration manifest may only be added or modified: ${record.status}`);
      }
      continue;
    }

    if (!filePath.startsWith(`${MIGRATIONS_DIRECTORY}/`)) {
      errors.push(`unexpected migration guard path: ${filePath}`);
      continue;
    }
    if (statusCode !== "A") {
      errors.push(`deployed migration is immutable (${record.status}): ${filePath}`);
      continue;
    }

    const relativePath = filePath.slice(`${MIGRATIONS_DIRECTORY}/`.length);
    if (!relativePath || relativePath.includes("/") || relativePath.includes("\\")) {
      errors.push(`new migration must be a direct file: ${filePath}`);
      continue;
    }
    const match = relativePath.match(/^(\d{14})_[a-z0-9][a-z0-9_]*\.sql$/);
    const migrationDate = match ? parseUtcMigrationTimestamp(match[1]) : null;
    if (!match || !migrationDate) {
      errors.push(`new migration name is not a valid UTC timestamp: ${filePath}`);
      continue;
    }
    if (migrationDate.getTime() > maximumAllowedTimestamp) {
      errors.push(`new migration timestamp is too far in the future: ${filePath}`);
    }
    if (baseMaximumTimestamp && match[1] <= baseMaximumTimestamp) {
      errors.push(
        `new migration timestamp ${match[1]} must be newer than base ${baseMaximumTimestamp}`
      );
    }

    const absolutePath = path.join(rootDirectory, ...filePath.split("/"));
    if (!fs.existsSync(absolutePath)) {
      errors.push(`added migration is missing from the working tree: ${filePath}`);
      continue;
    }
    const metadata = fs.lstatSync(absolutePath);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      errors.push(`new migration must be a regular file, not a link: ${filePath}`);
    }
  }

  return errors;
}

function resolveBaseSha(
  options: MigrationGitGuardOptions,
  environment: Record<string, string | undefined>,
  executeGit: (args: string[]) => GitCommandResult
) {
  const configured = options.base ?? environment.MIGRATION_BASE_SHA;
  if (configured) {
    return assertCommitSha(configured, "Migration base");
  }

  for (const reference of ["@{upstream}", "origin/main"]) {
    const result = executeGit(["rev-parse", "--verify", `${reference}^{commit}`]);
    if (result.status === 0 && result.stdout.trim()) {
      return assertCommitSha(result.stdout, `Resolved ${reference}`);
    }
  }
  throw new Error(
    "Cannot resolve a migration base; pass --base or set MIGRATION_BASE_SHA"
  );
}

type ExecuteGit = (args: string[]) => GitCommandResult;

function changesFrom(base: string, executeGit: ExecuteGit, untracked: string[]) {
  const diffOutput = requireGitSuccess(
    executeGit([
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--name-status",
      "-z",
      "--find-renames",
      base,
      "--",
      MIGRATIONS_DIRECTORY,
      MANIFEST_PATH,
    ]),
    "Cannot inspect migration changes"
  );
  const records = parseGitNameStatus(diffOutput);
  const trackedChanges = new Set(records.map((record) => record.path));
  for (const file of untracked) {
    if (!trackedChanges.has(file)) records.push({ status: "A", path: file });
  }
  return records;
}

function validateAgainst(base: string, records: GitChangeRecord[], rootDirectory: string, executeGit: ExecuteGit) {
  const baseMigrationPaths = requireGitSuccess(
    executeGit([
      "ls-tree",
      "-r",
      "--name-only",
      "-z",
      base,
      "--",
      MIGRATIONS_DIRECTORY,
    ]),
    `Cannot inspect base migrations at ${base}`
  )
    .split("\0")
    .filter(Boolean);

  return validateSupabaseMigrationGitChanges({
    baseMigrationPaths,
    records,
    rootDirectory,
  });
}

/** Only a main revision actually incorporated by this topic can supply published migrations. */
function integratedFeatureBase(
  mode: MigrationDiffMode, options: MigrationGitGuardOptions, environment: Record<string, string | undefined>,
  published: string, executeGit: ExecuteGit,
) {
  let main: string | undefined;
  if (mode === "push" && environment.MIGRATION_INTEGRATED_MAIN_SHA) {
    // The hook resolves this from the pushed tip and the receiving remote, even when HEAD is a different branch.
    main = assertCommitSha(environment.MIGRATION_INTEGRATED_MAIN_SHA, "Integrated main");
  } else if (mode === "local" && !options.base && !environment.MIGRATION_BASE_SHA) {
    const branch = executeGit(["symbolic-ref", "--quiet", "HEAD"]);
    if (branch.status !== 0) return null;
    const remote = executeGit(["for-each-ref", "--format=%(upstream:remotename)", branch.stdout.trim()]);
    if (!remote.stdout.trim() || remote.stdout.trim() === ".") return null;
    const merged = executeGit(["merge-base", "HEAD", `refs/remotes/${remote.stdout.trim()}/main`]);
    if (merged.status === 0) main = assertCommitSha(merged.stdout, "Integrated main");
  }
  if (!main || main === published) return null;
  const ancestor = executeGit(["merge-base", "--is-ancestor", main, published]);
  if (ancestor.status === 1) return main;
  requireGitSuccess(ancestor, "Cannot inspect published migration history");
  return null;
}

export function runSupabaseMigrationGitGuard(
  argv = process.argv.slice(2),
  dependencies: MigrationGitGuardDependencies = {}
) {
  const rootDirectory = dependencies.rootDirectory ?? process.cwd();
  const environment = dependencies.environment ?? process.env;
  const executeGit =
    dependencies.executeGit ?? ((args: string[]) => runGit(rootDirectory, args));
  const options = parseOptions(argv);
  const modeValue = options.mode ?? environment.MIGRATION_DIFF_MODE ?? "local";
  if (!["local", "pull_request", "push"].includes(modeValue)) {
    throw new Error(`Unsupported migration diff mode: ${modeValue}`);
  }
  const mode = modeValue as MigrationDiffMode;
  const targetBase = resolveBaseSha(options, environment, executeGit);

  requireGitSuccess(
    executeGit(["cat-file", "-e", `${targetBase}^{commit}`]),
    `Migration base commit is unavailable (${targetBase})`
  );

  const integratedMain = integratedFeatureBase(mode, options, environment, targetBase, executeGit);
  const diffBase = mode === "push" || integratedMain
    ? targetBase
    : assertCommitSha(
        requireGitSuccess(executeGit(["merge-base", targetBase, "HEAD"]), `Cannot compute migration merge-base from ${targetBase}`),
        "Migration diff base",
      );

  const untrackedOutput = requireGitSuccess(
    executeGit([
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      MIGRATIONS_DIRECTORY,
      MANIFEST_PATH,
    ]),
    "Cannot inspect untracked migrations"
  );
  const untracked = untrackedOutput.split("\0").filter(Boolean).map(normalizeGitPath);
  const records = changesFrom(diffBase, executeGit, untracked);

  let publishedChanges = records;
  const errors: string[] = [];
  if (integratedMain) {
    const fromMain = changesFrom(integratedMain, executeGit, untracked);
    errors.push(...validateAgainst(integratedMain, fromMain, rootDirectory, executeGit));
    // An addition to the remote topic can be an unchanged file inherited from main.
    // Every edit or deletion on either history remains subject to its immutability check.
    const changedFromMain = new Set(fromMain.map((record) => record.path));
    publishedChanges = records.filter((record) => record.status !== "A" || changedFromMain.has(record.path));
  }
  errors.push(...validateAgainst(targetBase, publishedChanges, rootDirectory, executeGit));
  if (errors.length > 0) {
    throw new Error(`Supabase migration Git guard failed:\n- ${errors.join("\n- ")}`);
  }

  const migrationErrors = inspectSupabaseMigrations(rootDirectory).errors;
  if (migrationErrors.length > 0) {
    throw new Error(
      `Supabase migration validation failed:\n- ${migrationErrors.join("\n- ")}`
    );
  }

  return {
    base: targetBase,
    changedPaths: records.length,
    diffBase,
    mode,
  };
}
