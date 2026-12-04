import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

// `scripts/extract-audit-artifact.mjs --normalize-ledger` rewrites the canonical source of the July 2026
// audit. The versioned inventory no longer carries the register, so normalizing from it would replace
// the source with an empty one that the renderer then accepts.
const script = path.resolve("scripts/extract-audit-artifact.mjs");
const id = (prefix: string, index: number) => `${prefix}${String(index + 1).padStart(2, "0")}`;
const ledger = (bugs: number, ux: number) => [
  "# Audit",
  ...Array.from({ length: bugs }, (_, index) => `| ${id("B", index)} | Majeur | Devis | src/a.ts | Titre | à traiter |`),
  "### Chiffreur — 73 constats",
  ...Array.from({ length: ux }, (_, index) => `| ${id("UX", index)} | Mineur | Écran | Observation | à traiter |`),
  "",
].join("\n");

function normalize(markdown: string) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "audit-ledger-"));
  try {
    const source = path.join(directory, "source.json");
    fs.writeFileSync(path.join(directory, "ledger.md"), markdown);
    const result = spawnSync(process.execPath, [script, "--normalize-ledger", path.join(directory, "ledger.md"), source], { encoding: "utf8" });
    return {
      status: result.status,
      stderr: result.stderr,
      written: fs.existsSync(source) ? JSON.parse(fs.readFileSync(source, "utf8")) : null,
    };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

describe("audit ledger normalization", () => {
  it("writes the source from a ledger that carries the 27 bugs and the 73 UX findings", () => {
    const { status, written } = normalize(ledger(27, 73));
    expect(status).toBe(0);
    expect(written.expected_counts).toEqual({ bugs: 27, ux: 73 });
    expect(written.inventory.ux[72]).toMatchObject({ id: "UX73", persona: "Chiffreur" });
  });

  it.each([
    ["the shortened inventory", ledger(0, 0)],
    ["a ledger that lost one finding", ledger(27, 72)],
  ])("refuses %s and writes nothing", (_name, markdown) => {
    const { status, stderr, written } = normalize(markdown);
    expect(status).not.toBe(0);
    expect(stderr).toContain("Registre incomplet");
    expect(written).toBeNull();
  });
});
