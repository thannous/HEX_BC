import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { pathToFileURL } from "node:url";
import { createServerClient } from "@supabase/ssr";

/** Each realm owns its account; parallel fixtures must never share its private profile. */
export async function createLocalChatGptOwner() {
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  const database = new URL(process.env.E2E_ARMY_LOCAL_DB_URL!);
  if (!["localhost", "127.0.0.1"].includes(backend.hostname) || backend.hostname !== process.env.E2E_ALLOWED_SUPABASE_HOST ||
      !["localhost", "127.0.0.1"].includes(database.hostname)) throw new Error("Owned local ChatGPT backend required.");
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const client = createClient(backend.origin, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, options);
  const email = `army-chatgpt-${randomUUID()}@example.test`;
  // Reuse the campaign password so the SDK's registered secret redactor covers it.
  const { data, error } = await client.auth.signUp({ email, password: process.env.E2E_LOGIN_PASSWORD! });
  if (error || !data.session || !data.user) throw new Error("Could not create the owned ChatGPT fixture account.");
  const member = await client.from("tenant_memberships").select("tenant_id,role").eq("user_id", data.user.id).single();
  if (member.error || !member.data || member.data.role !== "admin") throw new Error("The ChatGPT fixture must own exactly one tenant.");
  const service = createClient(backend.origin, process.env.SUPABASE_SERVICE_ROLE_KEY!, options);
  const tenant = await service.from("tenants").update({ name: `ARMY ChatGPT ${data.user.id}` })
    .eq("id", member.data.tenant_id).eq("created_by", data.user.id).select("id").single();
  if (tenant.error || !tenant.data) throw new Error("Could not name the owned ARMY ChatGPT tenant.");
  return { client, email, userId: data.user.id };
}

/** Next development servers also need separate output and TypeScript files. */
export async function prepareChatGptServerWorkspace() {
  const id = `chatgpt-${randomUUID()}`;
  const distDir = path.resolve(`.build/tester-army/next-${id}`);
  const tsconfig = path.resolve(`.build/tester-army/tsconfig-${id}.json`);
  await mkdir(path.dirname(tsconfig), { recursive: true });
  await writeFile(tsconfig, JSON.stringify({ extends: "../../tsconfig.json", compilerOptions: { paths: { "@/*": ["../../src/*"] } },
    include: ["../../next-env.d.ts", "../../src/**/*.ts", "../../src/**/*.tsx", `next-${id}/types/**/*.ts`, `next-${id}/dev/types/**/*.ts`],
    exclude: ["../../node_modules", "../../src/**/*.test.ts", "../../src/**/*.test.tsx"] }), { flag: "wx" });
  const memoryLog = path.resolve(`.build/tester-army/memory-${id}.jsonl`);
  return { id, environment: { E2E_ARMY: "1", E2E_ARMY_DEV_SERVER_ID: id, ARMY_DEV_SERVER_MEMORY_LOG: memoryLog },
    /** For the server's NODE_OPTIONS: the sampler of its heap and of the memory outside it (`heap` of the resources). */
    memoryImport: `--import=${pathToFileURL(path.resolve("e2e/army/local/dev-server-memory-fixture.mjs")).href}`,
    assertReady: () => access(distDir),
    cleanup: async () => {
      // Preserve only numeric resource metadata, never traced URLs or OAuth parameters.
      const memory: Array<{ event: string; values: Record<string, string> }> = [];
      // Next's own sample at each request it answers: [epoch ms, rss MB, heap used MB].
      const requests: Array<[number, number, number]> = [];
      for (const file of [path.join(distDir, "dev/trace"), path.join(distDir, "trace")]) {
        const content = await readFile(file, "utf8").catch(() => "");
        for (const line of content.split("\n")) {
          let events;
          try { events = JSON.parse(line); } catch { continue; }
          if (!Array.isArray(events)) continue;
          for (const event of events) {
            if (event.name === "memory-usage" && Number.isFinite(event.startTime)) {
              const megabytes = (key: string) => Math.round(Number(event.tags?.[key]) / 1048576);
              requests.push([event.startTime, megabytes("memory.rss"), megabytes("memory.heapUsed")]);
            }
            if (!["start-dev-server", "server-restart-close-to-memory-threshold"].includes(event.name)) continue;
            const values = Object.fromEntries(Object.entries(event.tags ?? {}).filter(([key, value]) =>
              key.startsWith("memory.") && /^\d+$/.test(String(value))).map(([key, value]) => [key, String(value)]));
            memory.push({ event: event.name, values });
          }
        }
      }
      // The server's own samples every 2 s (dev-server-memory-fixture.mjs): [epoch ms, rss, heap total, heap used,
      // external, array buffers], MiB.
      const heap = (await readFile(memoryLog, "utf8").catch(() => "")).split("\n").flatMap(line => {
        try {
          const { at, rss, heapTotal, heapUsed, external, arrayBuffers } = JSON.parse(line);
          return [[at, rss, heapTotal, heapUsed, external, arrayBuffers].map(Number)];
        } catch {
          return [];
        }
      });
      const artifacts = path.resolve(".e2e/army/critical/artifacts");
      await mkdir(artifacts, { recursive: true });
      await writeFile(path.join(artifacts, `${id}-resources.json`), JSON.stringify({ events: memory,
        requests: requests.sort((left, right) => left[0] - right[0]), heap }));
      await rm(distDir, { recursive: true, force: true });
      await rm(tsconfig, { force: true });
      await rm(memoryLog, { force: true });
    } };
}

/** Compiles the profile journey's pages on its development server, in a hook-sized 80 s, before the browser opens them. */
export async function compileProfileRoutes(origin: string, email: string) {
  const cookies = new Map<string, string>();
  const client = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: { getAll: () => [...cookies].map(([name, value]) => ({ name, value })),
      setAll: values => { for (const { name, value } of values) cookies.set(name, value); } },
  });
  const login = await client.auth.signInWithPassword({ email, password: process.env.E2E_LOGIN_PASSWORD! });
  if (login.error) throw new Error("ChatGPT readiness login failed.");
  const cookie = [...cookies].map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("; ");
  const signal = AbortSignal.timeout(80_000);
  try {
    // Together: Next coalesces pending entries and serializes its compiler. The callback refuses a missing OAuth state.
    await Promise.all(Object.entries({ "/dashboard": [200], "/dashboard/profile": [200], "/auth/chatgpt/callback": [302, 303, 307] })
      .map(async ([pathname, expected]) => {
        const response = await fetch(new URL(pathname, origin), { redirect: "manual", signal, headers: { cookie } });
        await response.text();
        if (!expected.includes(response.status)) throw new Error(`ChatGPT readiness failed for ${pathname}: ${response.status}.`);
      }));
  } finally {
    await client.auth.signOut({ scope: "local" });
  }
}
