import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { GET } from "./route";

const origin = "https://mergeone.example";

function get(kind: string, file: string, previous?: string) {
  return GET(new Request(`${origin}/assets/pdfjs/${kind}/${file}`, {
    headers: previous ? { "If-None-Match": previous } : {},
  }), {
    params: Promise.resolve({ kind, file }),
  });
}

describe("public PDF.js resources", () => {
  it.each([
    ["cmaps", "UniCNS-UTF8-H.bcmap", "application/octet-stream"],
    ["standard_fonts", "LiberationSans-Regular.ttf", "font/ttf"],
    ["wasm", "qcms_bg.wasm", "application/wasm"],
    ["iccs", "CGATS001Compat-v2-micro.icc", "application/octet-stream"],
  ])("serves the installed %s file and revalidates by content", async (kind, file, type) => {
    const installed = await readFile(path.join(process.cwd(), "node_modules/pdfjs-dist", kind, file));
    const tag = `"${createHash("sha256").update(installed).digest("base64url")}"`;
    for (const previous of [undefined, 'W/"old"', 'W/"other", "previous"']) {
      const response = await get(kind, file, previous);
      expect(response.status).toBe(200);
      expect(response.headers.get("ETag")).toBe("W/" + tag);
      expect(response.headers.get("Cache-Control")).toBe("private, no-cache");
      expect(response.headers.get("Content-Type")).toBe(type);
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
      expect(Buffer.from(await response.arrayBuffer()).equals(installed)).toBe(true);
    }

    for (const previous of ["W/" + tag, tag, '"other", W/' + tag, "*"]) {
      const unchanged = await get(kind, file, previous);
      expect(unchanged.status).toBe(304);
      expect(unchanged.headers.get("ETag")).toBe("W/" + tag);
      expect(unchanged.headers.get("Cache-Control")).toBe("private, no-cache");
      expect(unchanged.body).toBeNull();
    }
  });

  it.each([
    ["wasm", "missing.wasm"],
    ["wasm", "file.pdf"],
    ["standard_fonts", "qcms_bg.wasm"],
    ["../wasm", "qcms_bg.wasm"],
    ["cmaps", "../wasm/qcms_bg.wasm"],
    ["iccs", "hidden/CGATS001Compat-v2-micro.icc"],
    ["constructor", "qcms_bg.wasm"],
    ["untrusted-wasm", "qcms_bg.wasm"],
  ])("keeps the allowlist for %s/%s", async (kind, file) => {
    const response = await get(kind, file, "*");
    expect(response.status).toBe(404);
    expect(response.headers.has("ETag")).toBe(false);
  });
});
