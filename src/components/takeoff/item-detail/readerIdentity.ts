import type { ItemDetailReader } from "@/lib/takeoff/item-detail-client";

const readers = new WeakMap<ItemDetailReader, number>();
const identities = { next: 0 };

/** The identity of a reader: the detail is rebuilt from nothing for another one. */
export function readerIdentity(reader: ItemDetailReader) {
  const known = readers.get(reader);
  if (known !== undefined) return known;
  identities.next += 1;
  readers.set(reader, identities.next);
  return identities.next;
}
