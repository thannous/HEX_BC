"use client";

import { useLayoutEffect, useState } from "react";
import { useSWRConfig, type Cache } from "swr";

import { attachmentBlob, decodeEmail, type EmailAttachment, type EmailPreview } from "@/lib/email/message";
export { attachmentBlob, type EmailAttachment };

async function readMessage(downloadUrl: string, signal: AbortSignal) {
  // A mount that was already disposed need not issue any request.
  await Promise.resolve();
  signal.throwIfAborted();
  const response = await fetch(downloadUrl, { signal });
  signal.throwIfAborted();
  if (!response.ok) {
    throw new Error("fetch failed");
  }

  const buffer = await response.arrayBuffer();
  signal.throwIfAborted();
  return decodeEmail(buffer, "supplier");
}

type Reading = {
  readers: number;
  expiresAt: number | null;
  abort: AbortController;
  result: Promise<EmailPreview>;
  value?: EmailPreview;
};

// Share in-flight reads within the current SWR provider, without storing the
// message or its attachments in the app-wide SWR cache. Once the normal
// reopen interval expires, only an open dialog may still own the message.
const mailReads = new WeakMap<Cache, Map<string, Reading>>();

function acquireMessage(cache: Cache, url: string, ttl: number) {
  let reads = mailReads.get(cache);
  if (!reads) {
    reads = new Map<string, Reading>();
    mailReads.set(cache, reads);
  }
  let reading = reads.get(url);
  // Timers can be delayed in a background tab.
  if (!reading || (reading.expiresAt !== null && reading.expiresAt <= Date.now())) {
    const abort = new AbortController();
    const entry: Reading = { abort, readers: 0, expiresAt: null, result: readMessage(url, abort.signal) };
    reading = entry;
    reads.set(url, entry);
    const forget = () => { if (reads.get(url) === entry) reads.delete(url); };
    entry.result.then((value) => {
      entry.value = value;
      entry.expiresAt = Date.now() + ttl;
      if (!abort.signal.aborted) window.setTimeout(forget, ttl);
    }, forget);
  }
  const current = reading;
  current.readers++;
  return {
    result: current.result,
    value: current.value,
    release() {
      if (--current.readers || current.expiresAt !== null) return;
      if (reads.get(url) === current) reads.delete(url);
      current.abort.abort();
    },
  };
}

export function useDevisEmail(url: string | null): EmailPreview | null | undefined {
  const { cache, dedupingInterval, revalidateOnReconnect } = useSWRConfig();
  const [message, setMessage] = useState<{ cache: Cache; url: string; data: EmailPreview | null }>();
  useLayoutEffect(() => {
    setMessage(undefined);
    if (!url) return;
    let current: ReturnType<typeof acquireMessage> | undefined;
    const load = () => {
      const request = acquireMessage(cache, url, dedupingInterval);
      current?.release();
      current = request;
      const accept = (data: EmailPreview | null) => {
        if (request === current) setMessage({ cache, url, data });
      };
      if (request.value) accept(request.value);
      else request.result.then(accept, () => accept(null));
    };
    const reconnect = () => {
      if (revalidateOnReconnect && document.visibilityState !== "hidden") load();
    };
    load();
    window.addEventListener("online", reconnect);
    return () => {
      window.removeEventListener("online", reconnect);
      current?.release();
      current = undefined;
    };
  }, [cache, dedupingInterval, revalidateOnReconnect, url]);
  return message?.url === url && message.cache === cache ? message.data : undefined;
}

export function useAttachmentUrl(attachment: EmailAttachment | null) {
  const [preview, setPreview] = useState<{ attachment: EmailAttachment; blob: Blob; url: string }>();
  useLayoutEffect(() => {
    if (!attachment?.content) {
      setPreview(undefined);
      return;
    }
    const blob = attachmentBlob(attachment.content, attachment.mimeType);
    const url = URL.createObjectURL(blob);
    setPreview({ attachment, blob, url });
    return () => URL.revokeObjectURL(url);
  }, [attachment]);
  return preview?.attachment === attachment ? preview : undefined;
}
