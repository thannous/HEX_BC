import { execFileSync } from "node:child_process";

type Engine1VersionRow = { id: string; project_id: string; version_number: number } & Record<string, string | number>;

/**
 * Versions on engine 1, as a database restore leaves them. The application's roles can no longer create one
 * (ESTIMATE_ENGINE_READ_ONLY): only the owner of the database can, so run this as postgres. Every row has the same columns.
 */
export function engine1VersionsSql(rows: readonly Engine1VersionRow[]) {
  const columns = Object.keys(rows[0]);
  if (columns.some((column) => !/^[a-z_]+$/.test(column))) throw new Error("Unexpected estimate version column.");
  if (rows.some((row) => Object.keys(row).join() !== columns.join())) throw new Error("Estimate version fixtures differ in columns.");
  const names = columns.map((column) => `"${column}"`).join(", ");
  const payload = JSON.stringify(rows).replaceAll("'", "''");
  return `set standard_conforming_strings = on;
insert into public.estimate_versions (calc_engine_version, ${names})
select 1, ${names} from jsonb_populate_recordset(null::public.estimate_versions, '${payload}'::jsonb);`;
}

/** The same, on the disposable stack of `db:ci:local`. */
export function insertEngine1Versions(rows: readonly Engine1VersionRow[]) {
  const { E2E_ARMY_LOCAL_PSQL: psql, E2E_ARMY_LOCAL_DB_URL: database } = process.env;
  if (!psql || !database || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(database).hostname)) {
    throw new Error("Engine 1 fixtures need the owner of a disposable local database.");
  }
  // The address carries the password: a failure must not print the command.
  try {
    execFileSync(psql, ["-X", "-v", "ON_ERROR_STOP=1", "-qAt", "-d", database],
      { input: engine1VersionsSql(rows), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  } catch (error) {
    throw new Error(`Engine 1 fixture refused: ${String((error as { stderr?: string }).stderr ?? "").trim()}`);
  }
}
