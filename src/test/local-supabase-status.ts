/** Where a local stack listens, as `supabase status --env` reports it, and the checks that keep it local. */
export interface LocalSupabaseStatus {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
  databaseUrl?: string;
}

function unquoteEnvironmentValue(value: string) {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return JSON.parse(trimmed) as string;
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseLocalSupabaseStatus(output: string): LocalSupabaseStatus {
  const values = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match) {
      values.set(match[1], unquoteEnvironmentValue(match[2]));
    }
  }

  // `supabase status --env` names of the native runtime stack.
  const url = values.get("API_URL")?.trim();
  const anonKey = values.get("ANON_KEY")?.trim();
  const serviceRoleKey = values.get("SERVICE_ROLE_KEY")?.trim();
  if (!url || !anonKey || !serviceRoleKey) {
    throw new Error("Local Supabase status did not return all required values");
  }

  assertLoopbackSupabaseUrl(url);
  assertLocalApiKeyRole(anonKey, "anon", "sb_publishable_");
  assertLocalApiKeyRole(serviceRoleKey, "service_role", "sb_secret_");
  const databaseUrl = values.get("DB_URL")?.trim();
  if (databaseUrl) {
    try {
      const database = new URL(databaseUrl);
      if (!["postgres:", "postgresql:"].includes(database.protocol) ||
        database.hostname !== new URL(url).hostname || !database.port ||
        database.username !== "postgres" || !database.password ||
        database.pathname !== "/postgres" || database.search || database.hash) {
        throw new Error("invalid database route");
      }
    } catch {
      throw new Error("Local PostgreSQL status must target the owned loopback backend without routing parameters");
    }
  }
  return { url, anonKey, serviceRoleKey, ...(databaseUrl ? { databaseUrl } : {}) };
}

function assertLocalApiKeyRole(
  apiKey: string,
  expectedRole: "anon" | "service_role",
  opaquePrefix: string
) {
  if (apiKey.startsWith(opaquePrefix)) {
    return;
  }

  const parts = apiKey.split(".");
  if (parts.length !== 3) {
    throw new Error(`Local Supabase ${expectedRole} key has an unknown format`);
  }
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8")
    ) as { role?: string };
    if (payload.role !== expectedRole) {
      throw new Error("role mismatch");
    }
  } catch {
    throw new Error(`Local Supabase key does not carry role ${expectedRole}`);
  }
}

export function assertLoopbackSupabaseUrl(value: string) {
  const url = new URL(value);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new Error("Local RLS tests refuse a non-loopback Supabase URL");
  }
}
