import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";

it("reads only granted files and round-trips the paired screen over real MCP stdio", async () => {
  const root = await mkdtemp(join(tmpdir(), "mergeone-mcp-fixture-")),
    file = join(root, "test.mergeone.json");
  await writeFile(
    file,
    JSON.stringify({
      format: "mergeone-metre",
      version: 1,
      kind: "metre",
      source: { name: "École fictive" },
      data: { length_m: 5 },
    }),
  );
  const processMcp = spawn(process.execPath, [resolve("tools/mcp/mergeone.mjs"), "--file", file], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines = createInterface({ input: processMcp.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function rpc(method: string, params: unknown) {
    processMcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
    const reply = await lines.next();
    expect(reply.done).toBe(false);
    return JSON.parse(reply.value!);
  }
  const call = (name: string, args = {}) => rpc("tools/call", { name, arguments: args });
  try {
    expect(
      (
        await rpc("initialize", {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "QA", version: "1" },
        })
      ).result.serverInfo.name,
    ).toBe("mergeone-metre");
    processMcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    expect((await rpc("tools/list", {})).result.tools.map((t: { name: string }) => t.name)).toContain(
      "mergeone_read",
    );
    expect(JSON.parse((await call("mergeone_list")).result.content[0].text)).toEqual([
      { id: 0, name: "test.mergeone.json", kind: "metre", source: { name: "École fictive" } },
    ]);
    expect(JSON.parse((await call("mergeone_read", { id: 0 })).result.content[0].text).text).toBe(
      '{"length_m":5}',
    );
    expect((await call("mergeone_read", { id: 5 })).result.isError).toBe(true);
    const pair = JSON.parse((await call("mergeone_pair")).result.content[0].text);
    const manifest = JSON.parse(await readFile(join(pair.directory, "mergeone-session.json"), "utf8"));
    expect(manifest.code).toBe(pair.code);
    const pending = call("mergeone_page_tools");
    const path = join(pair.directory, "mergeone-request.json");
    await expect.poll(async () => readFile(path, "utf8").catch(() => "")).toContain("list");
    const request = JSON.parse(await readFile(path, "utf8"));
    await writeFile(
      join(pair.directory, "mergeone-reply.json"),
      JSON.stringify({ id: request.id, session: manifest.session, result: [{ name: "mesures" }] }),
    );
    expect(JSON.parse((await pending).result.content[0].text)).toEqual([{ name: "mesures" }]);
  } finally {
    processMcp.stdin.end();
    await new Promise<void>((r) => {
      if (processMcp.exitCode !== null) r();
      else processMcp.once("close", () => r());
    });
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
