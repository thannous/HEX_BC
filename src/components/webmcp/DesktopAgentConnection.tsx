"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { desktopReadTools } from "@/lib/webmcp/desktop-tools";

type Directory = FileSystemDirectoryHandle;
type Picker = (options: { mode: "readwrite" }) => Promise<Directory>;
const LIMIT = 2_000_000;
async function readFile(dir: Directory, name: string) {
  const file = await (await dir.getFileHandle(name)).getFile();
  if (file.size > LIMIT) throw new Error("Message trop volumineux.");
  return JSON.parse(await file.text());
}
async function writeFile(dir: Directory, name: string, data: unknown) {
  const text = JSON.stringify(data);
  if (text.length > LIMIT) throw new Error("Résultat trop volumineux pour la liaison.");
  const file = await dir.getFileHandle(name, { create: true }),
    output = await file.createWritable();
  await output.write(text);
  await output.close();
}
export function DesktopAgentConnection({ scope }: { scope: string }) {
  const pathname = usePathname(),
    pageLifetime = useRef<AbortController | null>(null),
    session = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false),
    [active, setActive] = useState(false),
    [code, setCode] = useState(""),
    [message, setMessage] = useState("");
  function disconnect() {
    session.current?.abort();
    session.current = null;
    setActive(false);
  }
  useEffect(() => {
    const lifetime = new AbortController();
    pageLifetime.current = lifetime;
    setActive(false);
    setMessage("");
    return () => {
      lifetime.abort();
      session.current?.abort();
      session.current = null;
    };
  }, [pathname, scope]);
  async function connect() {
    const lifetime = pageLifetime.current,
      requestedPage = window.location.href,
      allowed = new Map(desktopReadTools().map((tool) => [tool.name, tool]));
    const sheetChanged = () => {
      const current = new Set(desktopReadTools());
      return [...allowed.values()].some((tool) => !current.has(tool));
    };
    const pick = (window as Window & { showDirectoryPicker?: Picker }).showDirectoryPicker;
    if (!pick) {
      setMessage(
        "Ce navigateur permet l’échange via le fichier de métré exporté. La liaison avec l’onglet nécessite un navigateur avec accès aux dossiers locaux.",
      );
      return;
    }
    try {
      const dir = await pick.call(window, { mode: "readwrite" }),
        handshake = await readFile(dir, "mergeone-session.json");
      if (!lifetime || lifetime.signal.aborted || requestedPage !== window.location.href || sheetChanged())
        return;
      if (
        handshake.protocol !== 1 ||
        handshake.code !== code.trim() ||
        !/^[a-zA-Z0-9_-]{20,100}$/.test(handshake.session) ||
        !Number.isSafeInteger(handshake.expires) ||
        handshake.expires <= Date.now() ||
        handshake.expires > Date.now() + 30 * 60_000
      )
        throw new Error("Dossier ou code d’appairage invalide.");
      disconnect();
      const controller = new AbortController();
      session.current = controller;
      setActive(true);
      setMessage("");
      setOpen(false);
      setCode("");
      let last = "";
      const stop = () =>
        controller.signal.aborted ||
        lifetime.signal.aborted ||
        requestedPage !== window.location.href ||
        Date.now() > handshake.expires ||
        sheetChanged();
      const handle = async () => {
        if (stop()) {
          if (session.current === controller) disconnect();
          return;
        }
        try {
          const request = await readFile(dir, "mergeone-request.json");
          if (
            request.session !== handshake.session ||
            !/^[-a-f0-9]{36}$/.test(request.id) ||
            request.id === last
          )
            return;
          last = request.id;
          const tools = desktopReadTools().filter((t) => allowed.get(t.name) === t);
          try {
            let result: unknown;
            if (request.method === "list")
              result = tools.map(({ name, description, inputSchema }) => ({
                name,
                description,
                inputSchema,
              }));
            else {
              const tool = tools.find((t) => t.name === request.name);
              if (request.method !== "call" || !tool) throw new Error("Outil indisponible sur cet écran.");
              result = await tool.execute(request.input ?? {}, { signal: controller.signal });
            }
            if (!stop())
              await writeFile(dir, "mergeone-reply.json", { id: last, result, session: handshake.session });
          } catch {
            if (!stop())
              await writeFile(dir, "mergeone-reply.json", {
                id: last,
                error: "Opération indisponible.",
                session: handshake.session,
              });
          }
        } catch (e) {
          if (!(e instanceof DOMException && e.name === "NotFoundError")) {
            if (session.current === controller) {
              disconnect();
              setMessage("Liaison locale interrompue.");
            }
            return;
          }
        } finally {
          if (!stop()) window.setTimeout(() => void handle(), 450);
          else if (session.current === controller) disconnect();
        }
      };
      void handle();
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError"))
        setMessage(e instanceof Error ? e.message : "Liaison impossible.");
    }
  }
  return (
    <>
      <Button size="xs" variant="ghost" onClick={() => setOpen(true)}>
        {active ? "Agent connecté" : "Agent du poste"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Agent du poste</DialogTitle>
          </DialogHeader>
          {active ? (
            <Button onClick={disconnect}>Fermer la liaison</Button>
          ) : (
            <>
              <p>
                Dans Codex ou Claude Desktop, appelez <code>mergeone_pair</code>. Saisissez le code puis
                choisissez le dossier de session indiqué.
              </p>
              <label>
                Code d’appairage
                <Input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" />
              </label>
              <p>
                Outils de lecture partagés pour cet écran ·{" "}
                {desktopReadTools()
                  .map((t) => t.name)
                  .join(", ") || "aucun"}
                .
              </p>
              <Button disabled={!code.trim()} onClick={() => void connect()}>
                Autoriser la lecture de cet écran
              </Button>
            </>
          )}
          {message && <p role="status">{message}</p>}
        </DialogContent>
      </Dialog>
    </>
  );
}
