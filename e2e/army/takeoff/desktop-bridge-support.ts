import { randomUUID } from "node:crypto";
import { expect } from "e2e";
import type { ArmyUi } from "../critical/fixtures";

/** Headless Chromium selects an owned origin-private directory. The app reads and writes real File System handles. */
export async function verifyDesktopSheet(ui: ArmyUi, itemId: string) {
  const name = "army-agent-" + randomUUID(),
    session = randomUUID(),
    code = "ARMY123456";
  const { browser, screen } = ui;
  await browser.evaluate(
    async ({ name, session, code }) => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
      const manifest = await (
        await dir.getFileHandle("mergeone-session.json", { create: true })
      ).createWritable();
      await manifest.write(JSON.stringify({ protocol: 2, session, code, expires: Date.now() + 60_000 }));
      await manifest.close();
      Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: async () => dir });
      return true;
    },
    { name, session, code },
  );
  async function exchange(message: { method: string; name?: string }) {
    const id = randomUUID();
    await browser.evaluate(
      async ({ name, request }) => {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name);
        const owner = JSON.parse(
          await (await (await dir.getFileHandle("mergeone-owner.json")).getFile()).text(),
        );
        const file = await (
          await dir.getFileHandle("mergeone-request.json", { create: true })
        ).createWritable();
        await file.write(JSON.stringify({ ...request, client: owner.client }));
        await file.close();
        return true;
      },
      { name, request: { ...message, id, session, input: {} } },
    );
    const read = () =>
      browser.evaluate(
        async ({ name, id }) => {
          const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name);
          try {
            const response = JSON.parse(
              await (await (await dir.getFileHandle("mergeone-reply.json")).getFile()).text(),
            );
            return response.id === id ? response : null;
          } catch {
            return null;
          }
        },
        { name, id },
      );
    await expect.poll(read, { timeout: 10_000 }).toBeTruthy();
    return await read();
  }
  try {
    const trigger = screen.getByRole("button", "Agent du poste", { exact: true });
    await trigger.focus();
    await browser.keyboard.press("Enter");
    await expect(screen.getByLabel("Code d’appairage")).toBeVisible();
    await browser.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await browser.keyboard.press("Enter");
    await screen.getByLabel("Code d’appairage").fill(code);
    await screen.getByRole("button", "Autoriser la lecture de cet écran").click();
    await expect
      .poll(() =>
        browser.evaluate(async (name) => {
          const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name);
          for await (const key of dir.keys()) {
            if (!key.startsWith("mergeone-claim-")) continue;
            const file = await (await dir.getFileHandle(key)).getFile();
            if (!file.size) continue;
            const claim = JSON.parse(await file.text());
            const output = await (
              await dir.getFileHandle("mergeone-owner.json", { create: true })
            ).createWritable();
            await output.write(JSON.stringify(claim));
            await output.close();
            return true;
          }
          return false;
        }, name),
      )
      .toBe(true);
    await expect(screen.getByRole("button", "Agent connecté", { exact: true })).toBeVisible();
    expect((await exchange({ method: "list" })).result.map((r: { name: string }) => r.name)).toContain(
      "mergeone_retained_measurements",
    );
    const reading = (await exchange({ method: "call", name: "mergeone_retained_measurements" })).result;
    expect(reading.page).toBe(1);
    expect(reading.items.map((i: { id: string }) => i.id)).toContain(itemId);
    expect((await exchange({ method: "call", name: "modifier_le_devis" })).error).toBeTruthy();
    await screen.getByRole("button", "Agent connecté", { exact: true }).click();
    await screen.getByRole("button", "Fermer la liaison").click();
    await browser.keyboard.press("Escape");
    await expect(screen.getByRole("button", "Agent du poste", { exact: true })).toBeVisible();
  } finally {
    await browser.evaluate(async (name) => {
      Reflect.deleteProperty(window, "showDirectoryPicker");
      await (await navigator.storage.getDirectory()).removeEntry(name, { recursive: true });
      return true;
    }, name);
  }
}
