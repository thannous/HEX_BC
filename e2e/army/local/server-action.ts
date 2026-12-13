import { readFile } from "node:fs/promises";
import type { Browser } from "@e2e-dev/web";
import type { JsonValue } from "e2e";

/** Built id of a server action by its exported name, in the build the runner serves (`.build/tester-army/next`). */
export async function serverActionId(name: string, manifest = ".build/tester-army/next/server/server-reference-manifest.json") {
  const reference = JSON.parse(await readFile(manifest, "utf8")) as
    { node: Record<string, { exportedName?: string }> };
  const found = Object.entries(reference.node).filter(([, entry]) => entry.exportedName === name);
  if (found.length !== 1) throw new Error(`Built server action ${name} is missing or ambiguous.`);
  return found[0]![0];
}

/**
 * Calls a server action of the same origin as its client does (one argument of plain JSON). Status and error
 * digest plus the public failure envelope only; never retain the raw Flight payload.
 */
export async function callServerAction(browser: Browser, id: string, argument: Record<string, JsonValue>, page?: string) {
  return browser.evaluate(async (input) => {
    const url = new URL(input.page ?? location.href, location.href);
    if (url.origin !== location.origin) throw new Error("Server actions require the current origin.");
    const response = await fetch(url.href, {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "text/plain;charset=UTF-8", "next-action": input.id }, body: JSON.stringify([input.argument]),
    });
    const text = await response.text();
    const envelopes: Array<{ ok: boolean; code?: string; message?: string; error?: { status?: number; code?: string; message?: string } }> = [];
    for (const line of text.split(/\r?\n/)) {
      const separator = line.indexOf(":");
      if (separator < 0) continue;
      try {
        const value = JSON.parse(line.slice(separator + 1));
        if (value && typeof value === "object" && typeof value.ok === "boolean") envelopes.push(value);
      } catch { /* Flight also contains non-JSON records. */ }
    }
    const envelope = envelopes.length === 1 ? envelopes[0] : null;
    return { status: response.status, digest: /"digest":"([^"]+)"/.exec(text)?.[1] ?? null,
      ok: envelope?.ok ?? null, errorStatus: envelope?.error?.status ?? null,
      errorCode: envelope?.error?.code ?? envelope?.code ?? (envelope ? null : "INVALID_ACTION_ENVELOPE"),
      errorMessage: envelope?.error?.message ?? envelope?.message ?? null };
  }, { id, argument, page: page ?? null });
}
