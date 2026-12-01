import { build } from "esbuild";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DRIVE_READ_SCOPE, type DriveFile } from "@/lib/affaires/google-drive/contracts";

type Worker = typeof import("../../../src/lib/affaires/intake-analysis-server")
  & Pick<typeof import("../../../src/lib/affaires/google-drive/connections"),
    "readDriveAuthorizationGeneration" | "saveDriveConnection" | "disconnectDriveConnection">
  & typeof import("../../../src/lib/affaires/google-drive/content")
  & Pick<typeof import("../../../src/lib/affaires/google-drive/secrets"), "driveConfiguration">;

export async function localDriveIntakeWorker(runPrefix: string) {
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  if (!/^[A-Za-z0-9_-]+$/.test(runPrefix) || backend.protocol !== "http:"
    || !["localhost", "127.0.0.1", "[::1]"].includes(backend.hostname)
    || backend.hostname !== process.env.E2E_ALLOWED_SUPABASE_HOST) {
    throw new Error("The Drive analysis fixture requires the owned loopback backend.");
  }

  // Load the real worker in the test process. No test route or provider host is added to the application.
  const directory = path.resolve(".e2e/army/critical/artifacts/drive-analysis", runPrefix);
  await mkdir(directory, { recursive: true });
  const outfile = path.join(directory, "analysis.cjs");
  await build({
    stdin: { contents: [
      'export { processAffaireIntakeAnalysisLaunch } from "./src/lib/affaires/intake-analysis-server";',
      'export { readDriveAuthorizationGeneration, saveDriveConnection, disconnectDriveConnection } from "./src/lib/affaires/google-drive/connections";',
      'export { readLinkedDriveDocument } from "./src/lib/affaires/google-drive/content";',
      'export { driveConfiguration } from "./src/lib/affaires/google-drive/secrets";',
    ].join("\n"), resolveDir: process.cwd(), sourcefile: "owned-drive-analysis.ts" },
    outfile, bundle: true, platform: "node", format: "cjs", packages: "external",
    alias: { "server-only": path.resolve("node_modules/server-only/empty.js"), "@": path.resolve("src") },
  });
  const worker = await import(pathToFileURL(outfile).href) as Worker;
  const refreshToken = "fixture-drive-refresh";
  const accessToken = "fixture-drive-access";
  let revoked = false;
  const downloads: string[] = [];

  async function simulateGoogle<Result>(
    files: ReadonlyMap<string, DriveFile>,
    bytesForFile: (file: DriveFile) => Uint8Array,
    action: (worker: Worker, refreshToken: string) => Promise<Result>,
  ) {
    const environment = {
      MERGEONE_GOOGLE_DRIVE_ENABLED: "true",
      MERGEONE_GOOGLE_DRIVE_CLIENT_ID: "fixture-drive-client",
      MERGEONE_GOOGLE_DRIVE_CLIENT_SECRET: "fixture-drive-secret",
      MERGEONE_GOOGLE_DRIVE_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64"),
      MERGEONE_INTAKE_DECISIONS: "0",
    };
    const previous = Object.entries(environment).map(([name]) => [name, process.env[name]] as const);
    const originalFetch = globalThis.fetch;
    Object.assign(process.env, environment);
    globalThis.fetch = async (input, options) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin === backend.origin) return originalFetch(input, options);
      if (url.origin === "https://oauth2.googleapis.com") {
        const form = new URLSearchParams(String(options?.body));
        if (url.pathname === "/revoke" && form.get("token") === refreshToken) {
          revoked = true;
          return new Response(null, { status: 200 });
        }
        if (url.pathname === "/token" && form.get("grant_type") === "refresh_token" && form.get("refresh_token") === refreshToken) {
          if (revoked) return Response.json({ error: "invalid_grant" }, { status: 400 });
          return Response.json({ access_token: accessToken, scope: DRIVE_READ_SCOPE, expires_in: 3600, token_type: "Bearer" });
        }
      }
      if (url.origin === "https://www.googleapis.com" && url.pathname.startsWith("/drive/v3/files/")) {
        if (revoked || new Headers(options?.headers).get("authorization") !== `Bearer ${accessToken}`) {
          return new Response(null, { status: 401 });
        }
        const file = files.get(url.pathname.slice("/drive/v3/files/".length));
        if (!file) return new Response(null, { status: 404 });
        if (url.searchParams.get("alt") !== "media") return Response.json(file);
        downloads.push(file.id);
        return new Response(new Uint8Array(bytesForFile(file)), { headers: { "content-type": file.mimeType } });
      }
      throw new Error("Unexpected outbound request in the owned Drive analysis fixture.");
    };
    try {
      return await action(worker, refreshToken);
    } finally {
      globalThis.fetch = originalFetch;
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  }

  return { simulateGoogle, downloads, revoked: () => revoked };
}
