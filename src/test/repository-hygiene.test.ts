import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Zip, ZipDeflate, zipSync, strToU8 } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// A browser cannot check Git's tracked/ignored file selection, symlink traversal
// or secrets inside an Office archive. Exercise the real offline CLI in owned
// disposable repositories, without inheriting credentials or network access.
const script = path.resolve("scripts/check-repository-hygiene.mjs");
const syntheticSecret = ["ghp", "_", "x".repeat(36)].join("");

describe("repository confidentiality guard", () => {
  let root: string;
  const put = (name: string, content: string | Uint8Array) => {
    const destination = path.join(root, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, content);
  };
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
  };
  const run = () => spawnSync(process.execPath, [script], {
    cwd: root, encoding: "utf8", timeout: 25_000,
    env: { PATH: process.env.PATH, NODE_ENV: "test", SYSTEMROOT: process.env.SYSTEMROOT },
  });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "mergeone-hygiene-"));
    git("init", "--quiet");
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("checks new public sources and permits placeholders without reading ignored private originals", () => {
    put(".gitignore", ".private/\n.env.local\n");
    put(".private/original.xlsx", syntheticSecret);
    put(".env.local", syntheticSecret);
    put(".env.example", "SUPABASE_SERVICE_ROLE_KEY=\n");
    put("src/valid.ts", "export const value = 1;\n");
    put("e2e/fixtures/business/sample.xlsx", zipSync({ "xl/worksheets/sheet1.xml": strToU8("<row>ARMY fictif</row>") }));
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Repository hygiene passed");
  });

  it("rejects client-exposed provider keys before anyone assigns a value", () => {
    put(".env.example", ["OPENAI_API_KEY", "OPENAI_DECISIONS_API_KEY", "SUPABASE_SERVICE_ROLE_KEY"]
      .map((key) => `NEXT_PUBLIC_${key}=`).join("\n"));
    put("src/bad.ts", "export const key = process.env.NEXT_PUBLIC_" + "OPENAI_DECISIONS_API_KEY;");
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(".env.example: credential signature");
    expect(result.stderr).toContain("src/bad.ts: credential signature");
  });

  it("rejects already tracked private basenames even after they become ignored", () => {
    put("nested/CLAUDE.local.md", "private configuration");
    put("nested/settings.local.json", "{}");
    put("e2e/.auth.json", "opaque browser session");
    git("add", "--", "nested/CLAUDE.local.md", "nested/settings.local.json", "e2e/.auth.json");
    put(".gitignore", "CLAUDE.local.md\nsettings.local.json\ne2e/.auth.json\n");
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("nested/CLAUDE.local.md");
    expect(result.stderr).toContain("nested/settings.local.json");
    expect(result.stderr).toContain("e2e/.auth.json");
  });

  it("rejects untracked originals and transmission archives while retaining their notices", () => {
    put("docs/prd_file/README.md", "Private corpus has a local preservation manifest.");
    put("docs/prd_file/original.xlsx", "private business data");
    put("docs/handoff-prestataire-2026-10-14/LISEZ-MOI.md", "Local private archive.");
    put("docs/handoff-prestataire-2026-10-14/handoff.zip", "archive");
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("docs/prd_file/original.xlsx");
    expect(result.stderr).toContain("handoff.zip");
    expect(result.stderr).not.toContain("README.md");
    expect(result.stderr).not.toContain("LISEZ-MOI.md");
  });

  it("ignores local credentials and evidence but rejects every force-added path", () => {
    put(".gitignore", fs.readFileSync(".gitignore"));
    const privateFiles = [
      ".private/shared-qa-credentials.json", ".env", ".env.local", "CLAUDE.local.md",
      ".claude/settings.local.json", "outputs/example/receipt.json", "tools/outputs/trace.json",
      ".e2e/session.json", "playwright-report/index.html", "test-results/journey/video.webm",
      ".codex-security-work/findings.json", "docs/test-logins.local.md",
    ];
    for (const name of privateFiles) {
      put(name, "unpublished fixture");
      git("check-ignore", "--quiet", "--", name);
    }
    put(".env.example", "API_TOKEN=\n");
    put("e2e/fixtures/business/sample.json", "{}\n");
    put("src/lib/outputs.ts", "export const example = 1;\n");
    const clean = run();
    expect(clean.status, clean.stderr).toBe(0);
    git("add", "--force", "--", ...privateFiles);
    fs.unlinkSync(path.join(root, ".env"));
    const result = run();
    expect(result.status).toBe(1);
    for (const name of privateFiles) expect(result.stderr).toContain(`${name}: private path`);
    expect(result.stderr).not.toContain("unpublished fixture");
  });

  it("rejects a shared QA access file copied outside the private directory", () => {
    put("shared-qa-credentials.json", "{}");
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("shared-qa-credentials.json: private path");
  });

  it("finds high confidence credential signatures inside Office members without printing their values", () => {
    put("e2e/fixtures/business/sample.xlsx", zipSync({ "xl/sharedStrings.xml": strToU8(`<t>${syntheticSecret}</t>`) }));
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("xl/sharedStrings.xml");
    expect(result.stderr).toContain("credential signature");
    expect(result.stdout + result.stderr).not.toContain(syntheticSecret);
  });

  it("refuses duplicate archive names that could conceal a credential in an overwritten member", () => {
    const chunks: Uint8Array[] = [];
    const archive = new Zip((error, data) => {
      if (error) throw error;
      chunks.push(data);
    });
    for (const value of [syntheticSecret, "public synthetic row"]) {
      const member = new ZipDeflate("xl/sharedStrings.xml", { level: 9 });
      archive.add(member);
      member.push(strToU8(value), true);
    }
    archive.end();
    const bytes = Buffer.concat(chunks);
    expect(bytes.includes(Buffer.from(syntheticSecret))).toBe(false);
    put("e2e/fixtures/business/sample.xlsx", bytes);
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("duplicate archive member");
    expect(result.stdout + result.stderr).not.toContain(syntheticSecret);
  });

  it("refuses filesystem links instead of reading a private target", () => {
    put(".gitignore", ".private/\n");
    put(".private/target.txt", syntheticSecret);
    fs.symlinkSync(path.join(root, ".private/target.txt"), path.join(root, "public.txt"));
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("public.txt");
    expect(result.stderr).toContain("symbolic link");
    expect(result.stdout + result.stderr).not.toContain(syntheticSecret);
  });

  it("refuses a large file, and one accepted by name whose content is no longer the reviewed one", () => {
    const large = new Uint8Array(16 * 1024 * 1024 + 1);
    put("public/large.bin", large);
    put("public/assets/dpgf-ocr/ppocrv6-small-v1/rec.onnx", large);
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("public/large.bin: file limit exceeded");
    expect(result.stderr).toContain("ppocrv6-small-v1/rec.onnx: large file changed since its review");
  });

  it("fails closed on an unreadable or oversized archive member", () => {
    put("e2e/fixtures/business/sample.xlsx", zipSync({ "xl/sharedStrings.xml": new Uint8Array(8 * 1024 * 1024 + 1) }));
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("archive limit");
  });
});
