import path from "node:path";

export function localSqlTransport() {
  let api: URL, db: URL;
  try {
    api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
    db = new URL(process.env.E2E_ARMY_LOCAL_DB_URL ?? "missing:");
  } catch {
    throw new Error("Generated proposals require valid explicit local transport URLs; values withheld.");
  }
  const executable = process.env.E2E_ARMY_LOCAL_PSQL ?? "";
  const distribution = process.env.E2E_ARMY_LOCAL_PSQL_WSL_DISTRIBUTION;
  const loopback = (host: string) => ["localhost", "127.0.0.1", "[::1]"].includes(host);
  if (api.protocol !== "http:" || !loopback(api.hostname) || api.hostname !== process.env.E2E_ALLOWED_SUPABASE_HOST ||
    api.username || api.password || api.pathname !== "/" || api.search || api.hash ||
    !["postgres:", "postgresql:"].includes(db.protocol) || !loopback(db.hostname) || !db.port || db.port === api.port ||
    db.pathname !== "/postgres" || decodeURIComponent(db.username) !== "postgres" || !db.password || db.search || db.hash ||
    !/^psql(?:\.exe)?$/.test(path.posix.basename(executable.replaceAll("\\", "/"))) ||
    !(distribution ? path.posix.isAbsolute(executable) : path.isAbsolute(executable)) ||
    (distribution && (process.platform !== "win32" || !/^[a-zA-Z0-9._-]+$/.test(distribution)))) {
    throw new Error("Generated proposals require explicit consistent local API/PostgreSQL origins and an absolute native psql path.");
  }
  const environment: NodeJS.ProcessEnv = {
    NODE_ENV: "test", PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT,
    TEMP: process.env.TEMP, TMP: process.env.TMP, LANG: "C.UTF-8",
    PGHOST: db.hostname === "[::1]" ? "::1" : db.hostname, PGPORT: db.port,
    PGUSER: "postgres", PGDATABASE: "postgres", PGPASSWORD: decodeURIComponent(db.password),
    PGCONNECT_TIMEOUT: "5", PGSSLMODE: "disable",
    PGOPTIONS: "-c statement_timeout=30000 -c lock_timeout=2000 -c idle_in_transaction_session_timeout=30000",
  };
  const args = ["-X", "--no-password", "-qAt", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=sqlstate"];
  if (distribution) {
    environment.WSLENV = Object.keys(environment).filter(key => key.startsWith("PG")).map(key => `${key}/u`).join(":");
    return { executable: "wsl.exe", args: ["--distribution", distribution, "--exec", executable, ...args], environment };
  }
  return { executable, args, environment };
}
