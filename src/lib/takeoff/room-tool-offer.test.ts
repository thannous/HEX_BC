import { describe, expect, it } from "vitest";

import { atelierProofHref, atelierProofKey, atelierRoomToolHref, readAtelierRoomAsk } from "./atelier-proof";
import { roomToolOffered, type RoomToolPage } from "./room-tool-offer";

// A fictional reading: two copies, the first with a sheet that takes a room on its page 2.
const COPY = "51111111-1111-4111-8111-111111111111";
const OTHER = "52222222-2222-4222-8222-222222222222";
const sheet = { retained: true, can_edit: true, scale_usable: true };
const pages: RoomToolPage[] = [
  { plan_file_id: COPY, source_page: 1 },
  { plan_file_id: COPY, source_page: 2, surface_sheet: sheet },
  { plan_file_id: OTHER, source_page: 2, surface_sheet: { ...sheet, can_edit: false } },
];

describe("roomToolOffered", () => {
  it("says yes for the one page of the copy shown whose sheet is retained, editable and at a usable scale", () => {
    expect(roomToolOffered(pages, COPY, 2)).toBe(true);
  });

  it("says no without a surface sheet, on a sheet the member cannot edit, set aside, or without a usable scale", () => {
    expect(roomToolOffered(pages, COPY, 1)).toBe(false);
    expect(roomToolOffered(pages, OTHER, 2)).toBe(false);
    expect(roomToolOffered([{ plan_file_id: COPY, source_page: 2, surface_sheet: { ...sheet, retained: false } }], COPY, 2)).toBe(false);
    expect(roomToolOffered([{ plan_file_id: COPY, source_page: 2, surface_sheet: { ...sheet, scale_usable: false } }], COPY, 2)).toBe(false);
  });

  it("says no while the pages are not read, for a plan without a copy, a page the reading does not hold, or two pages for one", () => {
    expect(roomToolOffered(undefined, COPY, 2)).toBe(false);
    expect(roomToolOffered(pages, null, 2)).toBe(false);
    expect(roomToolOffered(pages, COPY, 9)).toBe(false);
    expect(roomToolOffered([pages[1]!, pages[1]!], COPY, 2)).toBe(false);
  });
});

describe("the workshop's address with a room measure asked for", () => {
  const ITEM = "61111111-1111-4111-8111-111111111111";
  const ANSWER = "71111111-1111-4111-8111-111111111111";
  const proof = { itemId: ITEM, answerId: ANSWER, page: 2, hasVectorReference: true };

  it("is the proof's address with the tool named, the table's own parameters kept", () => {
    const href = atelierRoomToolHref("p1", proof, "posteTri=label&posteDebut=20");
    expect(href).toBe(`${atelierProofHref("p1", proof, "posteTri=label&posteDebut=20")}&outil=piece`);
    const params = new URL(href, "https://app.test").searchParams;
    expect(Object.fromEntries(params)).toMatchObject({ posteTri: "label", posteDebut: "20", revue: "affaire", depuisPostes: ITEM,
      ligne: ITEM, lecture: ANSWER, feuille: "2", outil: "piece" });
  });

  it("reads the ask for the sheet the address names, and nothing once the address forgot it", () => {
    const asked = new URL(atelierRoomToolHref("p1", proof, ""), "https://app.test").searchParams;
    expect(readAtelierRoomAsk(asked)).toBe(`${ITEM}:${ANSWER}:2`);
    expect(readAtelierRoomAsk(asked)).toBe(atelierProofKey(asked));
    asked.delete("outil");
    expect(readAtelierRoomAsk(asked)).toBeNull();
    expect(readAtelierRoomAsk(new URLSearchParams("outil=autre&ligne=a&lecture=b&feuille=1"))).toBeNull();
  });

  it("never carries the ask to another sheet of the workshop", () => {
    const next = atelierProofHref("p1", { ...proof, page: 3 }, new URL(atelierRoomToolHref("p1", proof, ""), "https://app.test").search.slice(1));
    expect(new URL(next, "https://app.test").searchParams.has("outil")).toBe(false);
  });
});
