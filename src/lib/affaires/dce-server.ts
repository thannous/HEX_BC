import "server-only";
import { DwgConversionError, dwgConversionMessage } from "@/lib/cad/dwg-conversion";
import { convertDwgToDxf, DWG_CONVERSION_LIMITS, oneAtATime } from "@/lib/cad/dwg-conversion-server";
import { acquireWorkbookParseSlot } from "@/lib/spreadsheet-workbook-parse-pool";
import { DCE_DXF_MAX_BYTES, previewKind, type OfficePreview } from "./dce-preview";
import { readDceWorkbook, sampleWorkbook, WorkbookBusy, WorkbookTimeout, WORKBOOK_INPUT_LIMIT } from "./dce-workbook";
import { studyWorkbook, workbookSnippet } from "./workbook-analysis";
import { INTAKE_TITLE_BLOCK_ITEMS } from "./intake-title-block";
import { pdfHeading, textHeading, workbookHeading, withHeading } from "./dce-heading";
import { studyPdf } from "./document-study";
import { readWordText, WordReadError, WORD_MAX_INPUT_BYTES } from "./intake-word-reader";
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { readAllRows } from "@/lib/supabase/read-all";
import { z } from "zod";
import { ApiError, badRequest, conflict, forbidden, internalError, notFound, unprocessableEntity } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { requireAffaireAccess, readAffaireRow } from "./access-server";
import {
  AFFAIRE_INTAKE_BUCKET,
  inferAffaireIntakeMimeType,
  affaireIntakeExtractedMetadataSchema,
} from "./intake";
import { buildClassificationFilePayload, createIntakeTextSnippet } from "./intake-file-payload";
import {
  INTAKE_DUPLICATE_MESSAGE,
  releaseInterruptedAndFindDuplicateIntakeDocument,
} from "./intake-content-identity";
import { createAffaireIntakeUpload } from "./intake-upload-server";
import { DCE_FILES, dceHash, dceManifest, MANIFEST_PAGE, MAX_BATCH_BYTES, MAX_PARTS_PER_REQUEST, PART_BYTES, usable, type DceFile } from "./dce";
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
// A draft can contain unresolved pieces and need not contain any working copies.
// Only approve accepts a final selection. Never use a draft as a copy receipt.
const draftSelection = selection.extend({
  decisions: z.array(z.enum(["keep", "skip", "reference", "review"])).min(1).max(DCE_FILES),
  confirmed: z.array(index).max(DCE_FILES),
});
const draftRevision = z.number().int().min(0).max(999_999_999);
const marksSchema = z.object({
  reader: dceHash,
  revision: draftRevision,
  pinned: z.array(index).max(DCE_FILES),
  dismissed: z.array(index).max(DCE_FILES),
  favorites: z.array(index).max(DCE_FILES).optional(),
  read: z.array(index).max(DCE_FILES),
}).strict();
const readingFolder = (id: string, user: string) => id + "/reading/" + sha(user);
function validMarks({ pinned, dismissed, read, favorites = [] }: z.infer<typeof marksSchema>, count: number) {
  const pins = new Set(pinned);
  return [pinned, dismissed, read, favorites].every(group => group.every((i, n) =>
    i < count && (!n || i > group[n - 1]))) && !dismissed.some(i => pins.has(i));
}
const draftPath = (id: string, revision: number) => id + "/drafts/" + String(revision).padStart(10, "0");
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
  z.object({
    action: z.literal("parts"), id: dceHash,
    parts: z.array(z.object({ index, part: index }).strict()).min(2).max(MAX_PARTS_PER_REQUEST),
  }),
  z.object({ action: z.literal("open"), id: dceHash }),
  z.object({ action: z.literal("reading"), id: dceHash, marks: marksSchema }).strict(),
  z.object({
    action: z.literal("read"),
    id: dceHash,
    index,
    cached: z.boolean(),
    pages: z.number().int().min(1).max(10).optional(),
    namePages: z.number().int().min(1).max(10).optional(),
    expectedReader: dceHash.optional(),
  }),
  z.object({
    action: z.literal("draft"), id: dceHash, revision: draftRevision,
    receipt: dceHash.nullable(), selection: draftSelection,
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

// New fragments are immutable within the existing project-incarnation root.
// Bind the length as well as the digest, so a wrong-size claim cannot resume.
const chunks = "chunks";
// During a rolling upgrade every server must read both layouts before
// the first content-addressed write. Turning writes off never disables reads.
const writeChunks = () => process.env.MERGEONE_DCE_WRITE_CHUNKS === "1";
const chunkName = (hash: string, size: number) => hash + "-" + size;
const partSize = (file: DceFile, index: number) => Math.min(PART_BYTES, file.size - index * PART_BYTES);

// One immutable inventory per warm worker. Recheck access and namespace on every request.
// Reusing the last inventory avoids downloading all 4,000 paths for every single part.
let recent: {
  key: string;
  files: DceFile[];
  expiry: NodeJS.Timeout;
  local?: Set<string>;
  choice?: { inventory: string; receipt: string };
  draft?: z.infer<typeof draftSelection> & { revision: number };
} | undefined;

// Service-only namespace. Never accept a bucket, object name, company or user from the browser.
// Its first segment cannot be a tenant UUID. The ordinary document policies cannot mutate originals.
async function archive(projectId: string, preview?: AbortSignal) {
  preview?.throwIfAborted();
  const { context, project } = await requireAffaireAccess(projectId, "write");
  if (context.rolePolicy && !context.rolePolicy[context.tenantRole].dossier) {
    throw forbidden("Votre profil ne permet pas de gérer les dépôts de cette affaire.");
  }
  const { data: identity } = await readAffaireRow(context.supabase, context.tenantId, projectId);
  if (!identity?.created_at || identity.user_id !== project.user_id) throw notFound("Affaire introuvable.");
  const storage = createServiceRoleClient().storage.from(AFFAIRE_INTAKE_BUCKET);
  const root = dceRoot(context.tenantId, project.id, project.user_id, identity.created_at);
  async function* pages(folder: string) {
    for (let offset = 0; ; offset += 500) {
      preview?.throwIfAborted();
      const { data, error } = await storage.list(root + folder, {
        offset,
        limit: 500,
        sortBy: { column: "name", order: "asc" },
      }, { signal: preview });
      preview?.throwIfAborted();
      if (error) throw internalError("Inventaire des dépôts indisponible.");
      yield data;
      if (data.length < 500) return;
    }
  }
  async function list(folder: string) {
    const names: string[] = [];
    for await (const page of pages(folder)) for (const row of page) names.push(row.name);
    return names;
  }
  async function present(id: string, files: DceFile[], fresh = false) {
    if (fresh && !writeChunks()) return new Set<string>();
    // Pre-existing transfers can have some or all parts under their own ID.
    // The ID commits to the entire inventory, including the fragment lengths.
    const local = new Set(fresh ? [] : await list(id + "/parts"));
    const wanted = new Map<string, string>();
    const sent = new Set<string>();
    for (const file of files) {
      file.parts.forEach((hash, i) => {
        if (local.has(hash)) sent.add(hash);
        else wanted.set(chunkName(hash, partSize(file, i)), hash);
      });
    }
    // A hint for download order only. Always recheck presence for this call.
    if (recent?.key === root + manifest(id)) recent.local = new Set(sent);
    if (!wanted.size) return sent;

    // Dense batches use directory pages. A small edit should not scan
    // the whole history, nor should a large transfer issue thousands of
    // individual probes. Resolve at most 64 sparse keys, four at a time.
    if (wanted.size > 4) {
      let budget = Math.ceil(wanted.size / 100);
      for await (const page of pages(chunks)) {
        for (const row of page) {
          const hash = wanted.get(row.name);
          if (hash) sent.add(hash);
          wanted.delete(row.name);
        }
        if (!wanted.size || page.length < 500) return sent;
        if (wanted.size <= 4 || (--budget <= 0 && wanted.size <= 64)) break;
      }
    }
    const missing = [...wanted.keys()];
    for (let i = 0; i < missing.length; i += 4) {
      // Storage.exists has no signal parameter. Stop at this group of four.
      preview?.throwIfAborted();
      const keys = missing.slice(i, i + 4);
      const results = await Promise.all(keys.map(key => storage.exists(root + chunks + "/" + key)))
        .catch(() => { throw internalError("Inventaire des dépôts indisponible."); });
      preview?.throwIfAborted();
      results.forEach(({ data }, j) => { if (data) sent.add(wanted.get(keys[j])!); });
    }
    return sent;
  }
  async function blobAt(path: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { data, error } = await storage.download(root + path, {}, { signal });
    // The SDK may return an aborted fetch as a storage error, not a rejection.
    signal?.throwIfAborted();
    // Never serve older signals after a storage outage. Some storage versions
    // wrap a missing object in HTTP 400 with a 404 in the response body.
    if (error && path.includes("/signals/") && error.status !== 404 &&
        !(error.status === 400 && (error.statusCode === "404" || /not found|nosuchkey/i.test(error.message))))
      throw internalError("Analyse momentanément indisponible.");
    return error ? null : data;
  }
  async function load(path: string, signal?: AbortSignal) {
    const blob = await blobAt(path, signal);
    if (!blob) throw notFound("Original ou dépôt inaccessible. Reprenez le transfert.");
    return new Uint8Array(await blob.arrayBuffer());
  }
  async function save(path: string, bytes: Uint8Array) {
    const { error } = await storage.upload(root + path, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
      contentType: "application/octet-stream",
      upsert: false,
      cacheControl: "0",
    });
    if (!error) return true;
    // A concurrent transfer or a lost response may have already written exactly these bytes.
    if (sha(await load(path)) !== sha(bytes)) throw conflict("Le dépôt a changé. Rechargez-le.");
    return false;
  }
  async function read<T>(path: string, signal?: AbortSignal): Promise<T> {
    const bytes = await load(path, signal);
    signal?.throwIfAborted();
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  async function inventory(id: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const key = root + manifest(id);
    if (recent?.key === key) {
      recent.expiry.refresh();
      return recent.files;
    }
    const files = await read<DceFile[]>(manifest(id), signal);
    if (recent) clearTimeout(recent.expiry);
    const expiry = setTimeout(() => {
      recent = undefined;
    }, 60_000).unref();
    recent = { key, files, expiry };
    return files;
  }
  // Immutable, zero-padded slots give us compare-and-set across workers without
  // enumerating every previous edit. A retry of the same bytes is idempotent.
  async function lastRevision(id: string, kind: "draft" | "reading" = "draft") {
    preview?.throwIfAborted();
    const folder = kind === "draft" ? id + "/drafts" : readingFolder(id, context.userId);
    const { data, error } = await storage.list(root + folder, {
      offset: 0, limit: 1, sortBy: { column: "name", order: "desc" },
    }, { signal: preview });
    preview?.throwIfAborted();
    if (error || (data.length && !/^\d{10}$/.test(data[0].name)))
      throw internalError("Impossible de retrouver le dernier tri. Rouvrez le dépôt.");
    return data.length ? Number(data[0].name) : 0;
  }
  async function latestDraft(id: string) {
    const revision = await lastRevision(id);
    if (!revision) return undefined;
    const cache = recent?.key === root + manifest(id) ? recent : undefined;
    if (cache?.draft?.revision === revision) return cache.draft;
    const bytes = await load(draftPath(id, revision), preview);
    const record = JSON.parse(gunzipSync(bytes, { maxOutputLength: 128 * 1024 }).toString());
    const draft = { ...draftSelection.parse(record.selection), revision };
    if (cache) cache.draft = draft;
    return draft;
  }
  async function requireCurrentTriage(id: string, value: z.infer<typeof selection>) {
    const draft = await latestDraft(id);
    if (draft && (JSON.stringify(draft.lots) !== JSON.stringify(value.lots) ||
      draft.decisions.length !== value.decisions.length ||
      draft.decisions.some((v, i) => v !== value.decisions[i])))
      throw conflict("Le tri a changé. Rechargez le tri avant d’ajouter la sélection.");
  }
  async function latestChoice(id: string) {
    type Choice = z.infer<typeof selection> & { date: string; receipt: string };
    const folder = id + "/choices";
    const receipts = await list(folder);
    const get = async (receipt: string): Promise<Choice> => {
      const choice = { receipt, ...await read<Omit<Choice, "receipt">>(folder + "/" + receipt, preview) };
      if (choice.receipt !== receipt) throw conflict("Sélection incohérente. Rouvrez le dépôt.");
      return choice;
    };
    if (receipts.length < 2) return receipts.length ? get(receipts[0]) : undefined;
    // Receipts are immutable. Recheck the whole list and read the winner on
    // every open, keeping only its name against the current inventory.
    const cache = recent?.key === root + manifest(id) ? recent : undefined;
    const inventory = sha(JSON.stringify(receipts));
    if (cache?.choice?.inventory === inventory) return get(cache.choice.receipt);

    // Up to 4,000 decisions per choice. Do not retain the entire history.
    let latest: Choice | undefined;
    for (let i = 0; i < receipts.length; i += 10) {
      const choices = await Promise.all(receipts.slice(i, i + 10).map(get));
      for (const choice of choices) if (!latest || order(choice, latest) > 0) latest = choice;
    }
    preview?.throwIfAborted();
    if (cache && latest) cache.choice = { inventory, receipt: latest.receipt };
    return latest;
  }

  // A direct download can start without opening the inventory in this worker.
  // Remember which location worked for the last part of this request.
  let preferLocal = !writeChunks();
  async function verifiedPart(id: string, hash: string, size: number, signal?: AbortSignal) {
    const shared = chunks + "/" + chunkName(hash, size);
    const local = id + "/parts/" + hash;
    const known = recent?.key === root + manifest(id) ? recent.local?.has(hash) : undefined;
    const paths = (known ?? preferLocal) ? [local, shared] : [shared, local];
    let damaged = false;
    for (const path of paths) {
      const blob = await blobAt(path, signal);
      if (!blob) continue;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      signal?.throwIfAborted();
      if (bytes.length === size && sha(bytes) === hash) {
        preferLocal = path === local;
        return { bytes, blob };
      }
      damaged = true;
    }
    if (damaged) throw conflict("Empreinte incorrecte. Vérifiez le dépôt.");
    throw notFound("Original ou dépôt inaccessible. Reprenez le transfert.");
  }
  async function chunk(id: string, hash: string, size: number, signal?: AbortSignal) {
    return (await verifiedPart(id, hash, size, signal)).bytes;
  }
  // Compose immutable storage blobs without allocating and copying a contiguous second original.
  // The working copy is still checked against each digest and the identity of the complete file.
  async function workingCopy(id: string, file: DceFile) {
    const blobs: Blob[] = [];
    const digest = createHash("sha256");
    const verified = new Map<string, Blob>();
    for (const [i, hash] of file.parts.entries()) {
      const size = partSize(file, i);
      const key = chunkName(hash, size);
      const kept = verified.get(key);
      if (kept) {
        digest.update(new Uint8Array(await kept.arrayBuffer()));
        blobs.push(kept);
      } else {
        const { bytes, blob } = await verifiedPart(id, hash, size);
        digest.update(bytes);
        blobs.push(blob);
        verified.set(key, blob);
      }
    }
    return { file: new File(blobs, file.path.split("/").at(-1)!), digest: digest.digest("hex") };
  }
  async function original(id: string, file: DceFile, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const bytes = new Uint8Array(file.size);
    for (const [i, hash] of file.parts.entries()) {
      bytes.set(await chunk(id, hash, partSize(file, i), signal), i * PART_BYTES);
    }
    return bytes;
  }
  return {
    list,
    present,
    latestChoice,
    lastRevision,
    latestDraft,
    requireCurrentTriage,
    load,
    read,
    save,
    original,
    workingCopy,
    chunk,
    inventory,
    user: context.userId,
    reader: (id: string) => sha(root + readingFolder(id, context.userId)),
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
  const sent = await store.present(id, files);
  if (files.some((file) => file.parts.some((hash) => !sent.has(hash))))
    throw conflict("Dépôt incomplet. Sélectionnez de nouveau le dossier pour reprendre.");
}
function needsExcerpt(file: DceFile) {
  return file.size > 0 && file.size <= 50 * 1024 ** 2 && /\.(pdf|docx|xlsx?|xlsm|txt|eml|csv)$/i.test(file.path);
}
// Enriched pages have their own immutable keys. Older receipts and choices remain
// readable and a GET never starts extraction, including after a rolling upgrade.
function studyPage(files: DceFile[], start: number) {
  return files.slice(start, start + 5).some(f => /\.(?:xls[xm]?|pdf)$/i.test(f.path));
}
function previousSignalKey(files: DceFile[], start: number) {
  return (studyPage(files, start) ? "study-" : "") + start;
}

function headingKey(files: DceFile[], start: number) {
  return files.slice(start, start + 5).some(f => needsExcerpt(f) && !/\.eml$/i.test(f.path))
    ? "heading-" + start : previousSignalKey(files, start);
}

function signalKey(files: DceFile[], start: number) {
  return files.slice(start, start + 5).some(f => needsExcerpt(f) && /\.pdf$/i.test(f.path))
    ? "indices-" + start : headingKey(files, start);
}

/** Every key a page may be stored under, newest generation first. The bare start is always the oldest. */
function signalKeys(files: DceFile[], start: number) {
  return [...new Set([signalKey(files, start), headingKey(files, start), previousSignalKey(files, start), String(start)])];
}

async function inspect(store: Archive, id: string, file: DceFile, signal: AbortSignal): Promise<Signal> {
  const fileName = file.path.split("/").at(-1)!;
  const kind = previewKind(fileName);
  if (kind === "excel") {
    if (file.size > WORKBOOK_INPUT_LIMIT)
      return { ...identify(file.path), study: { kind: "unavailable", reason: "size" } };
    const sheets = await sampleWorkbook(() => store.original(id, file, signal), signal).catch(error => {
      if (error instanceof WorkbookTimeout) throw conflict("Délai de lecture Excel dépassé. Reprenez le dépôt pour réessayer.");
      if (error instanceof WorkbookBusy) throw conflict("Lecteur Excel occupé. Reprenez la lecture dans quelques instants.");
      throw error;
    });
    if (!sheets) return { ...identify(file.path, ""), study: { kind: "unavailable", reason: "workbook" } };
    const study = studyWorkbook(sheets);
    const text = study.read > study.empty ? workbookSnippet(fileName, sheets, study) : "";
    const identified = identify(file.path, text);
    // A named directory is authoritative. Otherwise preserve every lot and its sheet.
    return withHeading(file.path, { ...identified, number: identify(file.path).number, study }, workbookHeading(sheets));
  }
  if (!needsExcerpt(file)) return identify(file.path);
  const mimeType = inferAffaireIntakeMimeType(fileName) ?? "";
  if (file.parts.length > 1 && (mimeType === "text/plain" || mimeType === "text/csv" || mimeType === "message/rfc822")) {
    const snippet = createIntakeTextSnippet();
    // Verify every fragment, including the tail after the excerpt is full.
    for (const [i, hash] of file.parts.entries()) {
      snippet.write(await store.chunk(id, hash, partSize(file, i), signal));
    }
    const text = snippet.finish();
    return withHeading(file.path, identify(file.path, text), mimeType === "message/rfc822" ? undefined : textHeading(text));
  }
  const bytes = await store.original(id, file, signal);
  try {
    if (kind === "pdf") {
      const { renderPdfPages } = await import("@/lib/pdf/page-render-server");
      const { pages, pageCount, timedOut } = await renderPdfPages(bytes.buffer, {
        pages: [1, 2], image: null, maxTextCharsPerPage: 12000, signal,
        textRegion: { x0: 0.76, y0: 0.76, x1: 1, y1: 1, maxChars: 2000 },
        alternateTextRegion: { x0: 0, y0: 0, x1: 1, y1: 0.25, maxChars: 2000 },
        textItems: INTAKE_TITLE_BLOCK_ITEMS, textItemOverflow: "truncate",
      });
      signal.throwIfAborted();
      if (timedOut) throw conflict("Délai de lecture PDF dépassé. Reprenez le dépôt pour réessayer.");
      const text = pages.map(p => p.text).join("\n").trim().slice(0, 12000);
      return withHeading(file.path, { ...identify(file.path, text), study: studyPdf(fileName, pages, pageCount) },
        pdfHeading(pages, pageCount));
    }
    const payload = await buildClassificationFilePayload({
      fileName,
      mimeType,
      bytes: bytes.buffer,
      readScans: false,
    });
    const text = payload?.mimeType.startsWith("text/") ? Buffer.from(payload.data, "base64").toString("utf8") : "";
    return withHeading(file.path, identify(file.path, text), mimeType === "message/rfc822" ? undefined : textHeading(text));
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ApiError) throw error;
    if (kind === "pdf") return { ...identify(file.path, ""), study: { kind: "unavailable", reason: "pdf" } };
    return identify(file.path, "");
  }
}

async function activeCopies(store: Archive, id: string, receipt: string, signal?: AbortSignal) {
  const { context, project } = store.access;
  const { data, error } = await readAllRows(() => {
    const query = context.supabase
      .from("affaire_intake_documents")
      .select("id,extracted_metadata,updated_at,classification_status", { count: "exact" })
      .eq("tenant_id", context.tenantId)
      .eq("project_id", project.id)
      .eq("upload_status", "uploaded")
      .is("deleted_at", null)
      .is("deletion_token", null);
    return signal ? query.abortSignal(signal) : query;
  });
  signal?.throwIfAborted();
  if (error || !data) throw internalError("Impossible de vérifier les pièces du dossier.");
  const active = new Set(data.map((row) => row.id));
  const done = new Map<string, string>();
  for (const name of await store.list(id + "/copies/" + receipt)) {
    const [position, doc] = name.split("_");
    if (active.has(doc)) done.set(position, doc);
  }
  return { data, done };
}

export async function dceAction(projectId: string, input: unknown, body?: File, preview?: AbortSignal) {
  const cmd = commands.parse(input);
  const store = await archive(projectId, preview);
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
    const fresh = await store.save(manifest(id), bytes);
    return { id, sent: [...await store.present(id, inventory, fresh)] };
  }
  const { id } = cmd;
  const files = await store.inventory(id, preview);
  if (cmd.action === "part" || cmd.action === "parts") {
    const shared = writeChunks();
    const savePart = (hash: string, bytes: Uint8Array) =>
      store.save(shared ? chunks + "/" + chunkName(hash, bytes.length) : id + "/parts/" + hash, bytes);

    if (cmd.action === "part") {
      const file = at(files, cmd.index);
      const hash = at(file.parts, cmd.part);
      if (!body || body.size !== partSize(file, cmd.part))
        throw badRequest("Taille du fragment invalide.");
      const bytes = new Uint8Array(await body.arrayBuffer());
      if (sha(bytes) !== hash) throw badRequest("Le fichier a changé pendant le transfert.");
      await savePart(hash, bytes);
      return { hash };
    }

    const fragments = cmd.parts.map(({ index, part }) => {
      const file = at(files, index);
      return { hash: at(file.parts, part), size: partSize(file, part) };
    });
    const hashes = fragments.map(({ hash }) => hash);
    if (new Set(hashes).size !== hashes.length) throw badRequest("Fragment en double.");
    if (!body || body.size > MAX_BATCH_BYTES || body.size !== fragments.reduce((sum, item) => sum + item.size, 0))
      throw badRequest("Taille du groupe de fragments invalide.");
    const bytes = new Uint8Array(await body.arrayBuffer());
    let offset = 0;
    // The manifest owns the lengths and digests. Verify the entire request
    // before the first immutable write, without copying its payload.
    const writes = fragments.map(({ hash, size }) => {
      const fragment = bytes.subarray(offset, offset + size);
      offset += size;
      if (sha(fragment) !== hash) throw badRequest("Le fichier a changé pendant le transfert.");
      return { hash, fragment };
    });
    // Finish started writes even if one fails. A retry discovers any saved parts.
    for (let i = 0; i < writes.length; i += 3) {
      const results = await Promise.allSettled(writes.slice(i, i + 3).map(item => savePart(item.hash, item.fragment)));
      for (const result of results) if (result.status === "rejected") throw result.reason;
    }
    return { hashes };
  }
  if (cmd.action === "open") {
    await complete(store, id, files);
    // The draft is read after the choice: read together, a decision saved in between could come with an older draft.
    const readTriage = async () => {
      const latest = await store.latestChoice(id);
      return { latest, draft: await store.latestDraft(id) };
    };
    // Per-reader preferences are optional. A failed read must neither hide a
    // deposit nor let a fresh empty selection replace a saved one.
    const readMarks = async (): Promise<z.infer<typeof marksSchema> | null> => {
      try {
        const rev = await store.lastRevision(id, "reading");
        if (!rev) return { reader: store.reader(id), revision: 0, pinned: [], dismissed: [], read: [] };
        const path = readingFolder(id, store.user) + "/" + String(rev).padStart(10, "0");
        const marks = marksSchema.parse(await store.read(path, preview));
        return marks.revision !== rev || marks.reader !== store.reader(id) || !validMarks(marks, files.length) ? null : marks;
      } catch {
        preview?.throwIfAborted();
        return null;
      }
    };
    const [{ latest, draft }, marks, signalNames] = await Promise.all([readTriage(), readMarks(), store.list(id + "/signals")]);
    const known = new Set(signalNames);
    const cached: string[] = [], legacy: string[] = [];
    for (let start = 0; start < files.length; start += 5) {
      const [current, ...older] = signalKeys(files, start);
      if (known.has(current)) cached.push(String(start));
      else if (older.some(key => known.has(key))) {
        cached.push(String(start));
        legacy.push(String(start));
      }
    }
    return {
      count: files.length,
      reader: store.reader(id),
      marks,
      ...(draft && { draft }),
      choice: latest
        ? {
            ...latest,
            done: [...(await activeCopies(store, id, latest.receipt, preview)).done.keys()],
            finished: (await store.list(id + "/applied")).includes(latest.receipt),
          }
        : null,
      cached,
      ...(legacy.length && { legacy }),
    };
  }
  if (cmd.action === "read") {
    if (cmd.expectedReader && cmd.expectedReader !== store.reader(id))
      throw conflict("Le compte ou le dossier a changé. Rechargez la page.");
    at(files, cmd.index);
    if (cmd.cached) {
      // Only group previously stored signals. Extraction is still limited to five originals per request.
      const pages = Math.min(cmd.pages ?? 1, Math.ceil((files.length - cmd.index) / 5));
      const signals = await Promise.all(
        Array.from({ length: pages }, async (_, page) => {
          const start = cmd.index + page * 5;
          const prefix = id + "/signals/";
          // Fall back only for absent generations, never on a cancelled or invalid read.
          const generations = signalKeys(files, start);
          for (const key of generations.slice(0, -1)) {
            try {
              return await store.read<Signal[]>(prefix + key, preview);
            } catch (error) {
              if (!(error instanceof ApiError) || error.status !== 404) throw error;
            }
          }
          return store.read<Signal[]>(prefix + start, preview);
        }),
      );
      return { files: files.slice(cmd.index, cmd.index + pages * 5), signals: signals.flat() };
    }
    // At most the first five files may read originals. Additional pages must
    // be entirely derived from paths. Preserve the existing five-file receipts.
    const batch = files.slice(cmd.index, cmd.index + 5);
    for (let page = 1; page < (cmd.namePages ?? 1); page++) {
      const start = cmd.index + page * 5;
      const more = files.slice(start, start + 5);
      if (!more.length || more.some(needsExcerpt)) break;
      batch.push(...more);
    }
    const signals: Signal[] = [];
    const request = preview ?? new AbortController().signal;
    // On an explicit upgrade only PDF signals changed since the heading
    // generation. Reuse adjacent workbook/office results in the same page.
    let headings: Signal[] | undefined;
    if (cmd.expectedReader && signalKey(files, cmd.index) !== headingKey(files, cmd.index) &&
        batch.slice(0, 5).some(f => needsExcerpt(f) && !/\.pdf$/i.test(f.path))) {
      try {
        headings = await store.read<Signal[]>(id + "/signals/" + headingKey(files, cmd.index), request);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 404) throw error;
      }
    }
    for (const [i, file] of batch.entries()) {
      const cached = i < 5 && !/\.pdf$/i.test(file.path) ? headings?.[i] : undefined;
      signals.push(cached ?? await inspect(store, id, file, request));
    }
    request.throwIfAborted();
    for (let page = 0; page < signals.length; page += 5)
      await store.save(id + "/signals/" + signalKey(files, cmd.index + page), Buffer.from(JSON.stringify(signals.slice(page, page + 5))));
    return { files: batch, signals };
  }
  if (cmd.action === "reading") {
    if (cmd.marks.reader !== store.reader(id))
      throw conflict("Le compte ou le dossier a changé. Rechargez la page.");
    if (!validMarks(cmd.marks, files.length))
      throw badRequest("Les repères ne correspondent pas aux pièces du dépôt.");
    const current = await store.lastRevision(id, "reading");
    const revision = cmd.marks.revision + 1;
    if (current !== cmd.marks.revision && current !== revision)
      throw conflict("Vos priorités ont changé. Rechargez-les avant de réessayer.");
    if (!current) await complete(store, id, files);
    const path = readingFolder(id, store.user) + "/" + String(revision).padStart(10, "0");
    await store.save(path, Buffer.from(JSON.stringify({ ...cmd.marks, revision })));
    return { revision };
  }
  if (cmd.action === "draft") {
    const { decisions, confirmed, lots } = cmd.selection;
    if (
      decisions.length !== files.length ||
      decisions.some((v, i) => v === "keep" && !usable(files[i])) ||
      confirmed.some((i, n) => i >= files.length || (n > 0 && i <= confirmed[n - 1])) ||
      new Set(lots).size !== lots.length
    ) throw badRequest("Le tri ne correspond pas aux pièces du dépôt.");
    const current = await store.lastRevision(id);
    const revision = cmd.revision + 1;
    if (current !== cmd.revision && current !== revision)
      throw conflict("Le tri a changé dans un autre onglet. Rouvrez le dépôt.");
    if (!current) {
      await complete(store, id, files);
      if (((await store.latestChoice(id))?.receipt ?? null) !== cmd.receipt)
        throw conflict("La sélection a changé. Rouvrez le dépôt.");
    }
    // The slot belongs to the immutable manifest, so even identical files
    // keep their own decision by index. No names or file contents are copied.
    const bytes = gzipSync(JSON.stringify({ by: store.user, selection: cmd.selection }));
    await store.save(draftPath(id, revision), bytes);
    return { revision };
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
    const existing = (await store.list(id + "/choices")).includes(receipt);
    await store.requireCurrentTriage(id, cmd.selection);
    if (!existing)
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
  // An interrupted addition may resume directly at copy or finish, without approve.
  await store.requireCurrentTriage(id, saved);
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
    await store.requireCurrentTriage(id, saved);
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
    await store.requireCurrentTriage(id, saved);
    await store.save(id + "/applied/" + cmd.receipt, Buffer.from(JSON.stringify(decision)));
    return { finished: true };
  }
  const file = at(files, cmd.index);
  if (saved.decisions[cmd.index] !== "keep" || !usable(file)) throw badRequest("Pièce hors sélection.");
  const content = await store.workingCopy(id, file);
  const record = async (documentId: string) => {
    await store.save(
      id + "/copies/" + cmd.receipt + "/" + cmd.index + "_" + documentId,
      Buffer.from(documentId),
    );
    return { documentId };
  };
  const duplicate = await releaseInterruptedAndFindDuplicateIntakeDocument(
    store.access,
    content.digest,
    content.file.size,
  );
  // Reconstruction and the duplicate lookup can outlive a change of decision
  // in another tab. Recheck before either attaching or creating a working copy.
  await store.requireCurrentTriage(id, saved);
  if (duplicate?.message === INTAKE_DUPLICATE_MESSAGE) return record(duplicate.documentId);
  if (duplicate) throw conflict(duplicate.message);
  const form = new FormData();
  form.set("file", content.file);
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
  const file = at(await store.inventory(id, signal), i);
  const kind = previewKind(file.path);
  if (kind !== "excel" && kind !== "word") throw badRequest("Ce fichier n’est pas un document Office.");
  if (kind === "word" && file.size > WORD_MAX_INPUT_BYTES)
    throw badRequest("L’aperçu Word est limité à 10 Mio.");
  if (kind === "excel" && file.size > WORKBOOK_INPUT_LIMIT) throw badRequest("L’aperçu Excel est limité à 16 Mio.");
  const release = acquireWorkbookParseSlot();
  if (!release) throw conflict("Le lecteur est occupé. Réessayez dans quelques instants.");
  try {
    const bytes = await store.original(id, file, signal);
    signal.throwIfAborted();
    try {
      if (kind === "word") return { kind, ...(await readWordText(bytes.buffer, "preview", signal)) };
      return await readDceWorkbook(bytes, sheet, signal);
    } catch (error) {
      signal.throwIfAborted();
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
  const file = at(await store.inventory(id, signal), i);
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

export async function downloadDce(projectId: string, key: unknown, position: unknown, request?: AbortSignal) {
  const id = dceHash.parse(key),
    i = index.parse(position);
  const store = await archive(projectId);
  const file = at(await store.inventory(id, request), i);
  let next = 0;
  const stopped = new AbortController();
  const signal = request ? AbortSignal.any([request, stopped.signal]) : stopped.signal;
  const stream = new ReadableStream({
    cancel() { stopped.abort(); },
    async pull(controller) {
      signal.throwIfAborted();
      if (next === file.parts.length) {
        controller.close();
        return;
      }
      const size = partSize(file, next);
      controller.enqueue(await store.chunk(id, file.parts[next++], size, signal));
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
