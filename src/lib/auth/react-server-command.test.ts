import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

// The owned takeoff command (scripts/tester-army/takeoff-request-command.mjs) loads the tenant
// boundary in plain Node under the react-server condition, then reads the member inside a request
// store of its own. Vitest resolves modules differently, so only a child process shows that shape.
const COMMAND = String.raw`
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createServerClient } from "@supabase/ssr";
import { register } from "tsx/cjs/api";

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 3600;
const sub = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const accessToken = encode({ alg: "HS256", typ: "JWT" }) + "." + encode({ sub, session_id: "fictional-session", exp }) + ".c3ludGhldGlj";
const session = { access_token: accessToken, refresh_token: "fictional", token_type: "bearer", expires_in: 3600, expires_at: exp, user: { id: sub } };
const cookieStore = { getAll: () => [{ name: "sb-army-auth-token", value: "base64-" + encode(session) }] };

const calls = [];
globalThis.fetch = async (input) => {
  const url = new URL(String(input));
  calls.push(url.pathname);
  if (url.pathname === "/auth/v1/user") return Response.json({ id: sub, aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" });
  if (url.pathname === "/rest/v1/tenant_memberships") return Response.json([{ id: "m", tenant_id: "22222222-2222-4222-8222-222222222222", user_id: sub, role: "admin", is_default: true, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", tenants: { is_active: true, name: "Fictional" } }]);
  throw new Error("Unexpected endpoint " + url.pathname);
};

const parent = pathToFileURL(process.cwd() + "/scripts/tester-army/command.mjs").href;
const require = createRequire(parent);
globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { workAsyncStorage } = require("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = require("next/dist/server/app-render/work-unit-async-storage.external.js");
const runtime = register({ namespace: "react-server-command-test" });
const { getAuthenticatedContext } = runtime.require("../../src/lib/auth/tenant-context.ts", parent);
runtime.require("../../src/lib/estimates/approval-summary-server.ts", parent);
const context = await workAsyncStorage.run({ route: "/command", afterContext: { after() {} } }, () =>
  workUnitAsyncStorage.run({ type: "request", phase: "render", cookies: cookieStore, headers: new Headers({ host: "localhost" }) },
    () => getAuthenticatedContext()));
process.stdout.write(JSON.stringify({ userId: context.userId, tenantId: context.tenantId, authCalls: calls.filter((path) => path === "/auth/v1/user").length }));
`;

describe("the tenant boundary in a react-server command", () => {
  it("loads in plain Node under the react-server condition and asks Auth outside the proxy", async () => {
    const { stdout } = await promisify(execFile)(process.execPath,
      ["--conditions=react-server", "--import", "tsx", "--input-type=module", "-e", COMMAND], {
        env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: "http://army.invalid", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fictional-anon-key" },
      });
    expect(JSON.parse(stdout)).toEqual({
      userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", tenantId: "22222222-2222-4222-8222-222222222222", authCalls: 1,
    });
  }, 60_000);
});
