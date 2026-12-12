import "server-only";
import { DwgConversionError, dwgConversionMessage } from "@/lib/cad/dwg-conversion";
import { convertDwgToDxf, DWG_CONVERSION_LIMITS, oneAtATime } from "@/lib/cad/dwg-conversion-server";
import { acquireWorkbookParseSlot } from "@/lib/spreadsheet-workbook-parse-pool";
import { DCE_DXF_MAX_BYTES, previewKind, type OfficePreview } from "./dce-preview";
import { readDceWorkbook } from "./dce-workbook";
import { readWordText, WordReadError, WORD_MAX_INPUT_BYTES } from "./intake-word-reader";
import { createHash } from "node:crypto";
import { readAllRows } from "@/lib/supabase/read-all";
import { z } from "zod";
import { ApiError, badRequest, conflict, internalError, notFound, unprocessableEntity } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { requireAffaireAccess, readAffaireRow } from "./access-server";
import {
  AFFAIRE_INTAKE_BUCKET,
  inferAffaireIntakeMimeType,
  affaireIntakeExtractedMetadataSchema,
} from "./intake";
import { buildClassificationFilePayload } from "./intake-file-payload";
import {
  INTAKE_DUPLICATE_MESSAGE,
  releaseInterruptedAndFindDuplicateIntakeDocument,
} from "./intake-content-identity";
import { createAffaireIntakeUpload } from "./intake-upload-server";
import { DCE_FILES, dceHash, dceManifest, MANIFEST_PAGE, PART_BYTES, usable, type DceFile } from "./dce";
import { identify, type Signal } from "./dce-triage";
import { dceRoot } from "./dce-scope-server";

const index = z
  .number()
  .int()
  .min(0)
  .max(DCE_FILES - 1);
const selection = z
  .object({
    lots: z.array(z.string().trim().min(1).max(160)).min(1).max(20),
    decisions: z
      .array(z.enum(["keep", "skip", "reference"]))
      .min(1)
      .max(DCE_FILES),
  })
  .strict();
const commands = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }),
  z.object({ action: z.literal("begin"), files: dceManifest }),
  z.object({ action: z.literal("stage"), files: dceManifest.max(MANIFEST_PAGE) }),
  z.object({
    action: z.literal("assemble"),
    pages: z
      .array(dceHash)
      .min(1)
      .max(Math.ceil(DCE_FILES / MANIFEST_PAGE)),
  }),
  z.object({ action: z.literal("part"), id: dceHash, index, part: index }),
  z.object({ action: z.literal("open"), id: dceHash }),
  z.object({
    action: z.literal("read"),
    id: dceHash,
    index,
    cached: z.boolean(),
    pages: z.number().int().min(1).max(10).optional(),
  }),
  z.object({ action: z.literal("approve"), id: dceHash, selection, operation: z.string().uuid() }),
  z.object({ action: z.literal("copy"), id: dceHash, receipt: dceHash, index }),
  z.object({ action: z.literal("finish"), id: dceHash, receipt: dceHash }),
]);
function sha(bytes: Uint8Array | string) {
  return createHash("sha256").update(bytes).digest("hex");
}
function at<T>(values: T[], i: number) {
  const value = values[i];
  if (value === undefined) throw badRequest("Pièce ou fragment inconnu.");
  return value;
}

// One immutable inventory per warm worker. Recheck access and namespace on every request.
// Reusing the last inventory avoids downloading all 4,000 paths for every single part.
let recent: { key: string; files: DceFile[]; expiry: NodeJS.Timeout } | undefined;

// Service-only namespace. Never accept a bucket, object name, company or user from the browser.
// Its first segment cannot be a tenant UUID. The ordinary document policies cannot mutate originals.
async function archive(projectId: string) {
  const { context, project } = await requireAffaireAccess(projectId, "write");
  const { data: identity } = await readAffaireRow(context.supabase, context.tenantId, projectId);
  if (!identity?.created_at || identity.user_id !== project.user_id) throw notFound("Affaire introuvable.");
  const storage = createServiceRoleClient().storage.from(AFFAIRE_INTAKE_BUCKET);
  const root = dceRoot(context.tenantId, project.id, project.user_id, identity.created_at);
  async function list(folder: string) {
    const names: string[] = [];
    for (;;) {
      const { data, error } = await storage.list(root + folder, {
        offset: names.length,
        limit: 500,
        sortBy: { column: "name", order: "asc" },
      });
      if (error) throw internalError("Inventaire des dépôts indisponible.");
      names.push(...data.map((row) => row.name));
      if (data.length < 500) return names;
    }
  }
  async function load(path: string) {
    const { data, error } = await storage.download(root + path);
    if (error || !data) throw notFound("Original ou dépôt inaccessible. Reprenez le transfert.");
    return new Uint8Array(await data.arrayBuffer());
  }
  async function save(path: string, bytes: Uint8Array) {
    const { error } = await storage.upload(root + path, Buffer.from(bytes), {
      contentType: "application/octet-stream",
      upsert: false,
      cacheControl: "0",
    });
    if (!error) return;
    // A concurrent transfer or a lost response may have already written exactly these bytes.
    if (sha(await load(path)) !== sha(bytes)) throw conflict("Le dépôt a changé. Rechargez-le.");
  }
  async function read<T>(path: string): Promise<T> {
    return JSON.parse(new TextDecoder().decode(await load(path)));
  }
  async function inventory(id: string) {
    const key = root + manifest(id);
    if (recent?.key === key) {
      recent.expiry.refresh();
      return recent.files;
    }
    const files = await read<DceFile[]>(manifest(id));
    if (recent) clearTimeout(recent.expiry);
    const expiry = setTimeout(() => {
      recent = undefined;
    }, 60_000).unref();
    recent = { key, files, expiry };
    return files;
  }
  async function chunk(id: string, hash: string, size: number) {
    const bytes = await load(id + "/parts/" + hash);
    if (bytes.length !== size || sha(bytes) !== hash)
      throw conflict("Empreinte incorrecte. Vérifiez le dépôt.");
    return bytes;
  }
  async function original(id: string, file: DceFile, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const bytes = new Uint8Array(file.size);
    for (const [i, hash] of file.parts.entries()) {
      signal?.throwIfAborted();
      bytes.set(
        await chunk(id, hash, Math.min(PART_BYTES, file.size - i * PART_BYTES)),
        i * PART_BYTES,
      );
    }
    return bytes;
  }
  return {
    list,
    load,
    read,
    save,
    original,
    chunk,
    inventory,
    user: context.userId,
    access: { context, project },
  };
}

type Archive = Awaited<ReturnType<typeof archive>>;
type Revision = { date: string; receipt: string; documents: string[] };
function order(a: Omit<Revision, "documents">, b: Omit<Revision, "documents">) {
  return a.date.localeCompare(b.date) || a.receipt.localeCompare(b.receipt);
}
const manifest = (id: string) => "manifests/" + id;
async function complete(store: Archive, id: string, files: DceFile[]) {
  const sent = new Set(await store.list(id + "/parts"));
  if (files.some((file) => file.parts.some((hash) => !sent.has(hash))))
    throw conflict("Dépôt incomplet. Sélectionnez de nouveau le dossier pour reprendre.");
}
async function inspect(store: Archive, id: string, file: DceFile) {
  const fileName = file.path.split("/").at(-1)!;
  if (!file.size || file.size > 50 * 1024 ** 2 || !/\.(pdf|docx|xlsx?|xlsm|txt|eml|csv)$/i.test(fileName))
    return identify(file.path);
  const bytes = await store.original(id, file);
  try {
    // Macro-enabled workbooks are parsed as data only. No macro or remote model is executed.
    const mimeType = /\.xlsm$/i.test(fileName)
      ? "application/vnd.ms-excel"
      : (inferAffaireIntakeMimeType(fileName) ?? "");
    const payload = await buildClassificationFilePayload({
      fileName,
      mimeType,
      bytes: bytes.buffer,
      readScans: false,
    });
    return identify(
      file.path,
      payload?.mimeType.startsWith("text/") ? Buffer.from(payload.data, "base64").toString("utf8") : "",
    );
  } catch {
    return identify(file.path, "");
  }
}

async function activeCopies(store: Archive, id: string, receipt: string) {
  const { context, project } = store.access;
  const { data, error } = await readAllRows(() =>
    context.supabase
      .from("affaire_intake_documents")
      .select("id,extracted_metadata,updated_at,classification_status", { count: "exact" })
      .eq("tenant_id", context.tenantId)
      .eq("project_id", project.id)
      .eq("upload_status", "uploaded")
      .is("deleted_at", null)
      .is("deletion_token", null),
  );
  if (error || !data) throw internalError("Impossible de vérifier les pièces du dossier.");
  const active = new Set(data.map((row) => row.id));
  const done = new Map<string, string>();
  for (const name of await store.list(id + "/copies/" + receipt)) {
    const [position, doc] = name.split("_");
    if (active.has(doc)) done.set(position, doc);
  }
  return { data, done };
}

export async function dceAction(projectId: string, input: unknown, body?: File) {
  const cmd = commands.parse(input);
  const store = await archive(projectId);
  if (cmd.action === "list") return { ids: await store.list("manifests") };
  if (cmd.action === "stage") {
    const bytes = Buffer.from(JSON.stringify(cmd.files));
    const hash = sha(bytes);
    await store.save("pages/" + hash, bytes);
    return { hash };
  }
  if (cmd.action === "begin" || cmd.action === "assemble") {
    // Validate the combined inventory again: duplicates and the 2 GiB limit span pages.
    const inventory =
      cmd.action === "begin"
        ? cmd.files
        : dceManifest.parse(
            (await Promise.all(cmd.pages.map((hash) => store.read<DceFile[]>("pages/" + hash)))).flat(),
          );
    const bytes = Buffer.from(JSON.stringify(inventory));
    const id = sha(bytes);
    await store.save(manifest(id), bytes);
    return { id, sent: await store.list(id + "/parts") };
  }
  const { id } = cmd;
  const files = await store.inventory(id);
  if (cmd.action === "part") {
    const file = at(files, cmd.index);
    const hash = at(file.parts, cmd.part);
    if (!body || body.size !== Math.min(PART_BYTES, file.size - PART_BYTES * cmd.part))
      throw badRequest("Taille du fragment invalide.");
    const bytes = new Uint8Array(await body.arrayBuffer());
    if (sha(bytes) !== hash) throw badRequest("Le fichier a changé pendant le transfert.");
    await store.save(id + "/parts/" + hash, bytes);
    return { hash };
  }
  if (cmd.action === "open") {
    await complete(store, id, files);
    const receipts = await store.list(id + "/choices");
    const choices = await Promise.all(
      receipts.map(async (receipt) => ({
        receipt,
        ...(await store.read<z.infer<typeof selection> & { date: string }>(id + "/choices/" + receipt)),
      })),
    );
    const latest = choices.sort((a, b) => order(b, a))[0];
    return {
      count: files.length,
      choice: latest
        ? {
            ...latest,
            done: [...(await activeCopies(store, id, latest.receipt)).done.keys()],
            finished: (await store.list(id + "/applied")).includes(latest.receipt),
          }
        : null,
      cached: await store.list(id + "/signals"),
    };
  }
  if (cmd.action === "read") {
    at(files, cmd.index);
    const path = id + "/signals/" + cmd.index;
    const batch = files.slice(cmd.index, cmd.index + 5);
    if (cmd.cached) {
      // Only group previously stored signals. Extraction is still limited to five originals per request.
      const pages = Math.min(cmd.pages ?? 1, Math.ceil((files.length - cmd.index) / 5));
      const signals = await Promise.all(
        Array.from({ length: pages }, (_, page) =>
          store.read<Signal[]>(id + "/signals/" + (cmd.index + page * 5)),
        ),
      );
      return { files: files.slice(cmd.index, cmd.index + pages * 5), signals: signals.flat() };
    }
    const signals: Signal[] = [];
    for (const file of batch) signals.push(await inspect(store, id, file));
    await store.save(path, Buffer.from(JSON.stringify(signals)));
    return { files: batch, signals };
  }
  if (cmd.action === "approve") {
    const { decisions } = cmd.selection;
    if (
      decisions.length !== files.length ||
      !decisions.includes("keep") ||
      decisions.some((v, i) => v === "keep" && !usable(files[i]))
    )
      throw badRequest("Sélection incomplète ou fichier non exploitable.");
    await complete(store, id, files);
    const receipt = sha(cmd.operation + store.user + JSON.stringify(cmd.selection));
    const path = id + "/choices/" + receipt;
    if (!(await store.list(id + "/choices")).includes(receipt))
      await store.save(
        path,
        Buffer.from(
          JSON.stringify({
            ...cmd.selection,
            operation: cmd.operation,
            by: store.user,
            date: new Date().toISOString(),
          }),
        ),
      );
    return { receipt };
  }
  const saved = await store.read<z.infer<typeof selection> & { date: string }>(
    id + "/choices/" + cmd.receipt,
  );
  if (cmd.action === "finish") {
    // Reserve a shared revision before any row update, even for disjoint selections.
    // An overlapping writer either loses the immutable slot or must cover the previous
    // writer's entire set, including rows that have not yet received their first scope.
    const journal = id + "/revisions/";
    const next = (await store.list(id + "/revisions")).length;
    const previous = next ? await store.read<Revision>(journal + (next - 1)) : null;
    const decision = { id, receipt: cmd.receipt, date: saved.date, lots: saved.lots };
    if (previous && order(previous, decision) > 0)
      throw conflict("Une validation plus récente existe. Rouvrez le dépôt.");
    const { data, done } = await activeCopies(store, id, cmd.receipt);
    if (saved.decisions.some((v, i) => v === "keep" && !done.has(String(i))))
      throw conflict("Ajout incomplet. Rouvrez le dépôt pour reprendre.");
    const retained = new Set([...done.values(), ...(previous?.documents ?? [])]);
    const documents = data
      .filter((doc) => retained.has(doc.id))
      .map((doc) => doc.id)
      .sort();
    const revision: Revision = { date: saved.date, receipt: cmd.receipt, documents };
    await store.save(journal + next, Buffer.from(JSON.stringify(revision)));
    const { context } = store.access;
    // Keep an independent copy of the scope on each retained piece. Removing any one
    // of them cannot revive an earlier decision. This metadata also revisions the brief.
    for (const doc of data) {
      const parsed = affaireIntakeExtractedMetadataSchema.safeParse(doc.extracted_metadata);
      // Copies from a competing tab may already exist even if it lost the first journal slot.
      const keep = retained.has(doc.id) || parsed.data?.dce?.id === id;
      if (!keep && !parsed.data?.dceScopes?.some((scope) => scope.id === id)) continue;
      if (!parsed.success || ["queued", "processing"].includes(doc.classification_status ?? ""))
        throw conflict("Pièce indisponible ou en cours de classement. Réessayez.");
      const metadata = parsed.data;
      const scopes = metadata.dceScopes ?? [];
      if (scopes.some((scope) => scope.id === id && order(scope, decision) > 0))
        throw conflict("Une validation plus récente existe. Rouvrez le dépôt.");
      if (scopes.some((scope) => scope.id === id && scope.receipt === cmd.receipt)) continue;
      const dceScopes = scopes.filter((scope) => scope.id !== id);
      dceScopes.push(decision);
      const { data: updated } = await context.supabase
        .from("affaire_intake_documents")
        .update({ extracted_metadata: { ...metadata, dceScopes } })
        .eq("tenant_id", context.tenantId)
        .eq("project_id", projectId)
        .eq("id", doc.id)
        .eq("updated_at", doc.updated_at)
        .select("id")
        .maybeSingle();
      if (!updated) throw conflict("La sélection a changé. Reprenez le dépôt.");
    }
    if ((await store.list(id + "/revisions")).length !== next + 1)
      throw conflict("La sélection a changé. Reprenez le dépôt.");
    await store.save(id + "/applied/" + cmd.receipt, Buffer.from(JSON.stringify(decision)));
    return { finished: true };
  }
  const file = at(files, cmd.index);
  if (saved.decisions[cmd.index] !== "keep" || !usable(file)) throw badRequest("Pièce hors sélection.");
  const content = await store.original(id, file);
  const record = async (documentId: string) => {
    await store.save(
      id + "/copies/" + cmd.receipt + "/" + cmd.index + "_" + documentId,
      Buffer.from(documentId),
    );
    return { documentId };
  };
  const duplicate = await releaseInterruptedAndFindDuplicateIntakeDocument(
    store.access,
    sha(content),
    content.length,
  );
  if (duplicate?.message === INTAKE_DUPLICATE_MESSAGE) return record(duplicate.documentId);
  if (duplicate) throw conflict(duplicate.message);
  const form = new FormData();
  form.set("file", new File([content], file.path.split("/").at(-1)!));
  const result = await createAffaireIntakeUpload(projectId, form, { id, index: cmd.index });
  const doc = result.files[0];
  if (doc.status !== "uploaded" && doc.rejectionReason !== INTAKE_DUPLICATE_MESSAGE)
    throw conflict(doc.rejectionReason ?? "Ajout impossible.");
  return record(doc.documentId);
}

export async function previewDceOffice(
  projectId: string,
  key: unknown,
  position: unknown,
  sheet: number,
  signal: AbortSignal,
): Promise<OfficePreview> {
  const id = dceHash.parse(key);
  const i = index.parse(position);
  const store = await archive(projectId);
  const file = at(await store.inventory(id), i);
  const kind = previewKind(file.path);
  if (kind !== "excel" && kind !== "word") throw badRequest("Ce fichier n’est pas un document Office.");
  if (kind === "word" && file.size > WORD_MAX_INPUT_BYTES)
    throw badRequest("L’aperçu Word est limité à 10 Mio.");
  if (kind === "excel" && file.size > 16 * 1024 ** 2) throw badRequest("L’aperçu Excel est limité à 16 Mio.");
  const release = acquireWorkbookParseSlot();
  if (!release) throw conflict("Le lecteur est occupé. Réessayez dans quelques instants.");
  try {
    const bytes = await store.original(id, file);
    signal.throwIfAborted();
    try {
      if (kind === "word") return { kind, ...(await readWordText(bytes.buffer, "preview")) };
      return await readDceWorkbook(bytes, sheet, signal);
    } catch (error) {
      if (error instanceof WordReadError) throw badRequest(error.message);
      throw badRequest("Lecture du classeur impossible. Il peut être protégé, endommagé ou trop volumineux.");
    }
  } finally {
    release();
  }
}

// Queue before assembling the original. Waiting requests retain only the inventory.
const drawingSlot = oneAtATime(DWG_CONVERSION_LIMITS.maxPending);

export async function previewDceDrawing(
  projectId: string,
  key: unknown,
  position: unknown,
  signal: AbortSignal,
) {
  const id = dceHash.parse(key);
  const i = index.parse(position);
  const store = await archive(projectId);
  const file = at(await store.inventory(id), i);
  if (previewKind(file.path) !== "dwg")
    throw badRequest("Seul un plan DWG peut être converti.");
  if (file.size > DWG_CONVERSION_LIMITS.maxInputBytes)
    throw badRequest("Ce plan dépasse 50 Mio.");
  try {
    const bytes = await drawingSlot(async () => {
      const original = await store.original(id, file, signal);
      signal.throwIfAborted();
      return convertDwgToDxf(original, {
        signal,
        maxOutputBytes: DCE_DXF_MAX_BYTES,
      });
    });
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="plan.dxf"',
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (!(error instanceof DwgConversionError)) throw error;
    const code = "DWG_CONVERSION_" + error.reason.toUpperCase();
    const message =
      error.reason === "output_too_large"
        ? "Le dessin converti dépasse 192 Mio. Seule la miniature est disponible."
        : dwgConversionMessage(error.reason);
    if (error.reason === "busy")
      throw new ApiError({ status: 503, code, message });
    throw unprocessableEntity(message, undefined, code);
  }
}

export async function downloadDce(projectId: string, key: unknown, position: unknown) {
  const id = dceHash.parse(key),
    i = index.parse(position);
  const store = await archive(projectId);
  const file = at(await store.inventory(id), i);
  let next = 0;
  const stream = new ReadableStream({
    async pull(controller) {
      if (next === file.parts.length) {
        controller.close();
        return;
      }
      const size = Math.min(PART_BYTES, file.size - next * PART_BYTES);
      controller.enqueue(await store.chunk(id, file.parts[next++], size));
    },
  });
  const name = encodeURIComponent(file.path.split("/").at(-1)!);
  return new Response(stream, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(file.size),
      "Content-Disposition": "attachment; filename*=UTF-8''" + name,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
