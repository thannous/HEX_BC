import { StrictMode, type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vitest";

import { attachmentBlob, useAttachmentUrl, useDevisEmail, type EmailAttachment } from "./useDevisEmail";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const response = (subject: string) => new Response("Subject: " + subject + "\r\n\r\nDisponible lundi");
const useMessage = (url: string | null) => useDevisEmail(url);

it("shares an opening until both readers leave and cancels the last in-flight transfer", async () => {
  const request = vi.fn((url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
    init.signal?.addEventListener("abort", () => reject(new Error("Cancelled " + url)), { once: true });
  }));
  vi.stubGlobal("fetch", request);
  const a = renderHook(() => useMessage("fixture/a"), { reactStrictMode: true });
  const b = renderHook(() => useMessage("fixture/a"));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  const signal = request.mock.calls[0][1].signal!;
  a.unmount();
  expect(signal.aborted).toBe(false);
  b.unmount();
  expect(signal.aborted).toBe(true);
});

it("never displays a late message or its attachments on the next order", async () => {
  let complete!: (value: Response) => void;
  vi.stubGlobal("fetch", vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { complete = resolve; }))
    .mockResolvedValueOnce(response("Seconde")));
  const view = renderHook(useMessage, { initialProps: "fixture/late" as string | null });
  await waitFor(() => expect(complete).toBeDefined());
  view.rerender("fixture/next");
  await waitFor(() => expect(view.result.current?.subject).toBe("Seconde"));
  const stale = response("Initiale");
  await act(async () => { complete(stale); });
  expect(stale.bodyUsed).toBe(false);
  expect(view.result.current?.subject).toBe("Seconde");
  view.rerender(null);
  expect(view.result.current).toBeUndefined();
});

it("reuses a successful preview briefly, drops it at expiry and isolates providers", async () => {
  const request = vi.fn(async () => response("Offre"));
  vi.stubGlobal("fetch", request);
  vi.useFakeTimers({ toFake: ["Date"] });
  const provider = () => {
    const cache = new Map();
    return function MailProvider({ children }: { children: ReactNode }) {
      return <SWRConfig value={{ provider: () => cache, dedupingInterval: 4000 }}>{children}</SWRConfig>;
    };
  };
  const wrapper = provider();
  const open = async (scope = wrapper) => {
    const view = renderHook(() => useMessage("fixture/reopen"), { wrapper: scope });
    await waitFor(() => expect(view.result.current?.subject).toBe("Offre"));
    view.unmount();
  };
  await open();
  // Reopening a settled read must not present a loading frame before the message.
  const reopened = renderHook(() => useMessage("fixture/reopen"), { wrapper });
  expect(reopened.result.current?.subject).toBe("Offre");
  reopened.unmount();
  expect(request).toHaveBeenCalledTimes(1);
  await open(provider());
  expect(request).toHaveBeenCalledTimes(2);
  vi.setSystemTime(Date.now() + 4001);
  await open();
  expect(request).toHaveBeenCalledTimes(3);
});

it("allows retry after an error and revalidates an open message on reconnect", async () => {
  const request = vi.fn().mockResolvedValueOnce(new Response("", { status: 404 })).mockResolvedValueOnce(response("Nouvelle"));
  vi.stubGlobal("fetch", request);
  const view = renderHook(() => useMessage("fixture/error"));
  await waitFor(() => expect(view.result.current).toBeNull());
  act(() => { window.dispatchEvent(new Event("online")); });
  await waitFor(() => expect(view.result.current?.subject).toBe("Nouvelle"));
  view.unmount();
  window.dispatchEvent(new Event("online"));
  expect(request).toHaveBeenCalledTimes(2);
});

it("creates URLs only for the selected bytes and releases every URL on close and remount", async () => {
  let sequence = 0;
  const create = vi.fn((blob: Blob) => "blob:local/" + blob.size + "/" + ++sequence);
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL { static createObjectURL = create; static revokeObjectURL = revoke; });
  const bytes = new Uint8Array([99, 11, 12, 13, 77]).subarray(1, 4);
  const pdf: EmailAttachment = { id: "piece", filename: "plan.pdf", content: bytes, mimeType: "application/pdf", size: 3 };
  expect(attachmentBlob(bytes, pdf.mimeType)).toMatchObject({ type: pdf.mimeType, size: 3 });
  const view = renderHook((item: EmailAttachment | null) => useAttachmentUrl(item), {
    initialProps: pdf as EmailAttachment | null, wrapper: StrictMode,
  });
  const preview = view.result.current!;
  expect(preview.blob.size).toBe(3);
  view.rerender(null);
  expect(view.result.current).toBeUndefined();
  expect(revoke).toHaveBeenCalledWith(preview.url);
  view.rerender(pdf);
  expect(view.result.current?.url).not.toBe(preview.url);
  view.unmount();
  expect(revoke.mock.calls.map(([url]) => url)).toEqual(create.mock.results.map(call => call.value));
});
