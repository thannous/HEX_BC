/** Send a verified byte range owned by this request. The caller must not
 * mutate or reuse the buffer after handing it to the response. */
export function ownedByteStream(bytes: Uint8Array) {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const end = Math.min(offset + 64 * 1024, bytes.byteLength);
      if (end > offset) controller.enqueue(bytes.subarray(offset, end));
      offset = end;
      if (offset === bytes.byteLength) controller.close();
    },
  });
}

/** Marks a response as never cached, the way each boundary answers what belongs to one member. */
export function withNoStore<T extends Response>(response: T): T {
  response.headers.set("cache-control", "no-store");
  return response;
}

export function withPrivateNoStore<T extends Response>(response: T): T {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
