"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { desktopReadTools } from "@/lib/webmcp/desktop-tools";

type Directory = FileSystemDirectoryHandle;
type Picker = (options: { mode: "readwrite" }) => Promise<Directory>;
export function DesktopAgentConnection({ scope, initialPage }: { scope: string; initialPage?: string }) {
  const pathname = usePathname(),
    location = useRef({ pathname, scope }),
    openedAt = useRef(initialPage),
    trigger = useRef<HTMLButtonElement>(null),
    pageLifetime = useRef<AbortController | null>(null),
    session = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(() => !!initialPage && initialPage === window.location.href),
    [active, setActive] = useState(false),
    [connecting, setConnecting] = useState(false),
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
    setConnecting(false);
    setCode("");
    if (location.current.pathname !== pathname || location.current.scope !== scope) setOpen(false);
    location.current = { pathname, scope };
    setMessage("");
    return () => {
      lifetime.abort();
      session.current?.abort();
      session.current = null;
    };
  }, [pathname, scope]);
  async function connect() {
    if (openedAt.current !== window.location.href) {
      setOpen(false);
      return;
    }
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
        "Ce navigateur permet l'échange via le fichier de métré exporté. La liaison avec l'onglet nécessite un navigateur avec accès aux dossiers locaux.",
      );
      return;
    }
    disconnect();
    const controller = new AbortController();
    session.current = controller;
    setConnecting(true);
    try {
      const dir = await pick.call(window, { mode: "readwrite" });
      const { claimDesktopSession, readDesktopMessage, writeDesktopMessage } =
        await import("@/lib/webmcp/desktop-files");
      const handshake = await readDesktopMessage(dir, "mergeone-session.json");
      if (
        controller.signal.aborted ||
        !lifetime ||
        lifetime.signal.aborted ||
        requestedPage !== window.location.href ||
        sheetChanged()
      )
        return;
      if (
        handshake.protocol !== 2 ||
        handshake.code !== code.trim() ||
        !/^[a-zA-Z0-9_-]{20,100}$/.test(handshake.session) ||
        !Number.isSafeInteger(handshake.expires) ||
        handshake.expires <= Date.now() ||
        handshake.expires > Date.now() + 30 * 60_000
      )
        throw new Error("Dossier ou code d'appairage invalide.");
      let last = "";
      const stop = () =>
        controller.signal.aborted ||
        lifetime.signal.aborted ||
        requestedPage !== window.location.href ||
        Date.now() > handshake.expires ||
        sheetChanged();
      const client = await claimDesktopSession(dir, handshake.session, stop);
      if (stop()) return;
      setActive(true);
      setMessage("");
      setOpen(false);
      setCode("");
      const handle = async () => {
        if (stop()) {
          if (session.current === controller) disconnect();
          return;
        }
        try {
          const request = await readDesktopMessage(dir, "mergeone-request.json");
          if (
            request.session !== handshake.session ||
            request.client !== client ||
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
              await writeDesktopMessage(
                dir,
                "mergeone-reply.json",
                { id: last, result, session: handshake.session, client },
                stop,
              );
          } catch {
            if (!stop())
              await writeDesktopMessage(
                dir,
                "mergeone-reply.json",
                {
                  id: last,
                  error: "Opération indisponible.",
                  session: handshake.session,
                  client,
                },
                stop,
              );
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
      if (
        !controller.signal.aborted &&
        lifetime &&
        !lifetime.signal.aborted &&
        !(e instanceof DOMException && e.name === "AbortError")
      )
        setMessage(userErrorMessage(e, "Liaison impossible."));
    } finally {
      if (!lifetime?.signal.aborted && session.current === controller) setConnecting(false);
    }
  }
  return (
    <>
      <Button ref={trigger} size="xs" variant="ghost" onClick={() => {
        openedAt.current = window.location.href;
        setOpen(true);
      }}>
        {active ? "Agent connecté" : "Agent du poste"}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next && connecting) {
            disconnect();
            setConnecting(false);
          }
        }}
      >
        <DialogContent finalFocus={() => openedAt.current === window.location.href ? trigger.current : false}>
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
                Code d&apos;appairage
                <Input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" />
              </label>
              <p>
                Outils de lecture partagés pour cet écran -{" "}
                {desktopReadTools()
                  .filter((t) => t.annotations.readOnlyHint === true)
                  .map((t) => t.name)
                  .join(", ") || "aucun"}
                .
              </p>
              {desktopReadTools().some((t) => t.annotations.desktopProposalHint === true) && (
                <p id="desktop-agent-proposals-note">
                  Propositions en brouillon (validation manuelle à l&apos;écran requise) -{" "}
                  {desktopReadTools()
                    .filter((t) => t.annotations.desktopProposalHint === true && t.annotations.readOnlyHint !== true)
                    .map((t) => t.name)
                    .join(", ")}
                  .
                </p>
              )}
              <Button
                disabled={!code.trim() || connecting}
                aria-describedby={
                  desktopReadTools().some((t) => t.annotations.desktopProposalHint === true)
                    ? "desktop-agent-proposals-note"
                    : undefined
                }
                onClick={() => void connect()}
              >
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
