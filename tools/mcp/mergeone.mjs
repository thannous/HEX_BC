#!/usr/bin/env node
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, open, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

const { values } = parseArgs({ options: { file: { type: "string", multiple: true, default: [] } } });
const files = values.file;
const MAX_REPLY = 2_000_000;
async function jsonFile(path, limit) {
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error("Fichier trop volumineux ou illisible.");
    return JSON.parse(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
}
const books = [];
for (const path of files) {
  if (!path.endsWith(".mergeone.json")) throw new Error("Un export .mergeone.json est requis.");
  const entry = await jsonFile(path, 24 * 1024 * 1024);
  if (
    entry?.format !== "mergeone-metre" ||
    entry.version !== 1 ||
    typeof entry.kind !== "string" ||
    !entry.source ||
    typeof entry.source !== "object" ||
    entry.data == null
  )
    throw new Error("Format de métré inconnu.");
  books.push({ name: basename(path), entry });
}
let pairing;
async function closePair() {
  const previous = pairing;
  pairing = undefined;
  if (previous) await rm(previous.directory, { recursive: true, force: true });
}
async function makePair() {
  await closePair();
  const directory = await mkdtemp(join(tmpdir(), "mergeone-agent-"));
  pairing = {
    directory,
    session: randomBytes(24).toString("base64url"),
    code: randomBytes(5).toString("hex").toUpperCase(),
    expires: Date.now() + 30 * 60_000,
  };
  const { session, code, expires } = pairing;
  await writeFile(
    join(directory, "mergeone-session.json"),
    JSON.stringify({ protocol: 1, session, code, expires }),
    { flag: "wx", mode: 0o600 },
  );
  return { directory, code, expires: new Date(expires).toISOString() };
}
// One request/reply slot belongs to one desktop process and one authorized browser page.
let pending = Promise.resolve();
function serialize(fn) {
  const result = pending.then(fn);
  pending = result.catch(() => {});
  return result;
}
async function exchange(message, signal) {
  const p = pairing;
  if (!p || p.expires <= Date.now())
    throw new Error("Appelez mergeone_pair et autorisez la lecture depuis l’écran MergeOne.");
  const id = randomUUID(),
    path = join(p.directory, "mergeone-request.json");
  const request = JSON.stringify({ ...message, id, session: p.session });
  if (Buffer.byteLength(request) > MAX_REPLY) throw new Error("Requête trop volumineuse.");
  await writeFile(path + ".pending", request, { mode: 0o600 });
  await rename(path + ".pending", path);
  const deadline = Math.min(p.expires, Date.now() + 15_000);
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    try {
      const reply = await jsonFile(join(p.directory, "mergeone-reply.json"), MAX_REPLY);
      if (reply?.id === id && reply.session === p.session) {
        if (typeof reply.error === "string") throw new Error(reply.error);
        return reply.result;
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await delay(200, undefined, { signal });
  }
  throw new Error("L’écran autorisé ne répond pas. Rouvrez l’écran et son appairage.");
}
const server = new McpServer({ name: "mergeone-metre", version: "1.0.0" });
function tool(name, description, inputSchema, run, readOnly = true) {
  server.registerTool(
    name,
    { description, inputSchema, annotations: { readOnlyHint: readOnly, openWorldHint: false } },
    async (input, context) => {
      const output = await run(input, context);
      return { content: [{ type: "text", text: JSON.stringify(output) }] };
    },
  );
}
tool("mergeone_list", "Liste les métrés explicitement ouverts sur ce poste.", z.strictObject({}), async () =>
  books.map(({ name, entry }, id) => ({ id, name, kind: entry.kind, source: entry.source })),
);
tool(
  "mergeone_read",
  "Lit une page JSON d’un métré ouvert. offset et next sont des indices de caractères UTF-16.",
  z.strictObject({
    id: z.int().nonnegative(),
    offset: z.int().nonnegative().default(0),
    limit: z.int().min(1).max(64_000).default(16_000),
  }),
  async ({ id, offset, limit }) => {
    if (!books[id]) throw new Error("Métré inconnu.");
    const text = JSON.stringify(books[id].entry.data);
    return {
      id,
      offset,
      next: offset + limit < text.length ? offset + limit : null,
      text: text.slice(offset, offset + limit),
    };
  },
);
tool(
  "mergeone_pair",
  "Prépare une liaison de 30 minutes. Dans MergeOne, ouvrez Agent du poste, saisissez le code puis choisissez ce dossier.",
  z.strictObject({}),
  () => serialize(makePair),
  false,
);
tool(
  "mergeone_page_tools",
  "Liste les outils de lecture que la personne a partagés depuis la page ouverte.",
  z.strictObject({}),
  (_, ctx) => serialize(() => exchange({ method: "list" }, ctx.signal)),
);
tool(
  "mergeone_call_page_tool",
  "Interroge un outil de lecture de la page autorisée, avec les paramètres indiqués par mergeone_page_tools.",
  z.strictObject({ name: z.string().min(1).max(150), input: z.record(z.string(), z.unknown()).default({}) }),
  (params, ctx) => serialize(() => exchange({ method: "call", ...params }, ctx.signal)),
);
const transport = new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: MAX_REPLY });
await server.connect(transport);
server.server.onclose = () => {
  void closePair();
};
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, async () => {
    await server.close();
    await closePair();
  });
