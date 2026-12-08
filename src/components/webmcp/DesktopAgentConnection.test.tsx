import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { registerDesktopReadTools } from "@/lib/webmcp/desktop-tools";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { DesktopAgentConnection } from "./DesktopAgentConnection";
import { writeDesktopMessage } from "@/lib/webmcp/desktop-files";

const route = vi.hoisted(() => ({ path: "/plans" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.path }));
afterEach(() => {
  route.path = "/plans";
  cleanup();
  vi.unstubAllGlobals();
});

it("discards a first opening requested from another page while the dialog module was loading", () => {
  render(<DesktopAgentConnection scope="tenant/personne" initialPage={window.location.href + "?sheet=ancienne"} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Agent du poste" }));
  expect(screen.getByLabelText("Code d’appairage")).toBeVisible();
});

it("allows pairing on the next page while the old directory picker is still pending", async () => {
  let dismiss!: () => void;
  const picker = vi.fn(
    () =>
      new Promise<never>((_, reject) => {
        dismiss = () => reject(new DOMException("Cancelled", "AbortError"));
      }),
  );
  vi.stubGlobal("showDirectoryPicker", picker);
  const view = render(<DesktopAgentConnection scope="tenant/personne" />);
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Agent du poste" }));
  const enterCode = () =>
    fireEvent.change(screen.getByLabelText("Code d’appairage"), { target: { value: "ARMY-12345" } });
  const authorize = () => screen.getByRole("button", { name: "Autoriser la lecture de cet écran" });
  open();
  enterCode();
  fireEvent.click(authorize());
  expect(authorize()).toBeDisabled();
  route.path = "/devis";
  view.rerender(<DesktopAgentConnection scope="tenant/personne" />);
  open();
  enterCode();
  expect(authorize()).toBeEnabled();
  await act(async () => dismiss());
  expect(authorize()).toBeEnabled();
});

it("closes a pairing when a different sheet registers the same tool during an outstanding read", async () => {
  const session = "fiche-test-lecture-1234567",
    code = "1234567890",
    id = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  const files = new Map([
    ["mergeone-session.json", JSON.stringify({ protocol: 2, session, code, expires: Date.now() + 60_000 })],
  ]);
  const picker = vi.fn(async () => ({
    async getFileHandle(name: string) {
      return {
        async getFile() {
          return { size: files.get(name)?.length ?? 0, text: async () => files.get(name) };
        },
        async createWritable() {
          return {
            write: async (data: string) => {
              files.set(name, data);
              if (name.startsWith("mergeone-claim-")) {
                const { client } = JSON.parse(data);
                files.set("mergeone-owner.json", JSON.stringify({ session, client }));
                files.set(
                  "mergeone-request.json",
                  JSON.stringify({ id, session, client, method: "call", name: "metre", input: {} }),
                );
              }
            },
            close: async () => {},
            abort: async () => {},
          };
        },
      };
    },
  }));
  vi.stubGlobal("showDirectoryPicker", picker);
  let release!: () => void;
  const measure = vi.fn(
    () =>
      new Promise<object>((resolve) => {
        release = () => resolve({ page: 1 });
      }),
  );
  const first: WebMcpTool = {
    name: "metre",
    description: "Feuille",
    inputSchema: {},
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    execute: measure,
  };
  const second = { ...first, execute: vi.fn(async () => ({ page: 2 })) };
  const unmountFirst = registerDesktopReadTools([first]);
  let unmountSecond = () => {};
  try {
    render(<DesktopAgentConnection scope="tenant/personne" />);
    fireEvent.click(screen.getByRole("button", { name: "Agent du poste" }));
    fireEvent.change(screen.getByLabelText("Code d’appairage"), { target: { value: code } });
    fireEvent.click(screen.getByRole("button", { name: "Autoriser la lecture de cet écran" }));
    await waitFor(() => expect(measure).toHaveBeenCalledOnce());
    unmountFirst();
    unmountSecond = registerDesktopReadTools([second]);
    await act(async () => release());
    await waitFor(() => expect(screen.getByRole("button", { name: "Agent du poste" })).toBeVisible());
    expect(second.execute).not.toHaveBeenCalled();
    expect(files.has("mergeone-reply.json")).toBe(false);
  } finally {
    unmountFirst();
    unmountSecond();
  }
});

it("aborts the unpublished file if a sheet is revoked during write", async () => {
  let revoked = false;
  const file = {
    write: vi.fn(async () => {
      revoked = true;
    }),
    close: vi.fn(),
    abort: vi.fn(async () => {}),
  };
  const dir = {
    getFileHandle: async () => ({ createWritable: async () => file }),
  } as unknown as FileSystemDirectoryHandle;
  await writeDesktopMessage(dir, "mergeone-reply.json", { page: "A" }, () => revoked);
  expect(file.write).toHaveBeenCalledOnce();
  expect(file.abort).toHaveBeenCalledOnce();
  expect(file.close).not.toHaveBeenCalled();
});

it("lists read tools and non-persisting draft proposal tools separately while excluding other write tools", () => {
  const readTool: WebMcpTool = {
    name: "lire_feuille_pieces",
    description: "Lit la feuille",
    inputSchema: {},
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    execute: vi.fn(async () => ({})),
  };
  const proposalTool: WebMcpTool = {
    name: "proposer_contour_piece",
    description: "Propose un contour",
    inputSchema: {},
    annotations: { desktopProposalHint: true, untrustedContentHint: true },
    execute: vi.fn(async () => ({})),
  };
  const blockedWriteTool: WebMcpTool = {
    name: "ecrire_devis",
    description: "Écriture bloquée",
    inputSchema: {},
    annotations: { untrustedContentHint: true },
    execute: vi.fn(async () => ({})),
  };
  const release = registerDesktopReadTools([readTool, proposalTool, blockedWriteTool]);
  try {
    render(<DesktopAgentConnection scope="tenant/personne" />);
    fireEvent.click(screen.getByRole("button", { name: "Agent du poste" }));
    expect(screen.getByText(/Outils de lecture partagés pour cet écran · lire_feuille_pieces\./)).toBeVisible();
    expect(
      screen.getByText(/Propositions en brouillon \(validation manuelle à l’écran requise\) · proposer_contour_piece\./),
    ).toBeVisible();
    expect(screen.queryByText(/ecrire_devis/)).toBeNull();
  } finally {
    release();
  }
});
