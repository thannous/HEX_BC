const LIMIT = 2_000_000;

export async function readDesktopMessage(dir: FileSystemDirectoryHandle, name: string) {
  const file = await (await dir.getFileHandle(name)).getFile();
  if (file.size > LIMIT) throw new Error("Message trop volumineux.");
  return JSON.parse(await file.text());
}

/** Writable streams publish on close. A read completed on a revoked sheet must never be committed. */
export async function writeDesktopMessage(
  dir: FileSystemDirectoryHandle,
  name: string,
  data: unknown,
  stopped: () => boolean,
) {
  if (stopped()) return;
  const text = JSON.stringify(data);
  if (new TextEncoder().encode(text).byteLength > LIMIT)
    throw new Error("Résultat trop volumineux pour la liaison.");
  const output = await (await dir.getFileHandle(name, { create: true })).createWritable();
  let published = false;
  try {
    if (stopped()) return;
    await output.write(text);
    if (stopped()) return;
    await output.close();
    published = true;
  } finally {
    if (!published) await output.abort().catch(() => {});
  }
}

export async function claimDesktopSession(
  dir: FileSystemDirectoryHandle,
  session: string,
  stopped: () => boolean,
) {
  const client = crypto.randomUUID();
  await writeDesktopMessage(dir, "mergeone-claim-" + client + ".json", { session, client }, stopped);
  const deadline = Date.now() + 10_000;
  while (!stopped() && Date.now() < deadline) {
    try {
      const owner = await readDesktopMessage(dir, "mergeone-owner.json");
      if (owner.session !== session || owner.client !== client)
        throw new Error("Un autre onglet utilise déjà cette liaison. Demandez un nouveau code à l’agent.");
      return client;
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("L’agent n’a pas confirmé le choix de cet onglet.");
}
