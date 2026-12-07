import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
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
    const client = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    const claim = (client: string) =>
      writeFile(
        join(pair.directory, "mergeone-claim-" + client + ".json"),
        JSON.stringify({ session: manifest.session, client }),
      );
    await claim(client);
    await expect
      .poll(async () => readFile(join(pair.directory, "mergeone-owner.json"), "utf8").catch(() => ""))
      .toContain(client);
    await claim("bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb");
    const replyFile = join(pair.directory, "mergeone-reply.json");
    await writeFile(replyFile, "");
    const pending = call("mergeone_page_tools");
    const path = join(pair.directory, "mergeone-request.json");
    await expect.poll(async () => readFile(path, "utf8").catch(() => "")).toContain("list");
    const request = JSON.parse(await readFile(path, "utf8"));
    expect(request.client).toBe(client);
    // eslint-disable-next-line mergeone/no-fixed-delay -- Assert that an empty first reply stays pending across the 200 ms poll.
    expect(await Promise.race([pending.then(() => "settled"), delay(300, "pending")])).toBe("pending");
    await writeFile(
      replyFile,
      JSON.stringify({ id: request.id, session: manifest.session, client, result: [{ name: "mesures" }] }),
    );
    expect(JSON.parse((await pending).result.content[0].text)).toEqual([{ name: "mesures" }]);
    await writeFile(replyFile, "invalid json");
    const invalid = (await call("mergeone_page_tools")).result;
    expect(invalid.isError).toBe(true);
    expect(invalid.content[0].text).toMatch(/json/i);
    expect(JSON.parse(await readFile(join(pair.directory, "mergeone-owner.json"), "utf8")).client).toBe(
      client,
    );
  } finally {
    processMcp.stdin.end();
    await new Promise<void>((r) => {
      if (processMcp.exitCode !== null) r();
      else processMcp.once("close", () => r());
    });
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
