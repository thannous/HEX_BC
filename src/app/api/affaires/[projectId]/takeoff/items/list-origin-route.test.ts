import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/takeoff/item-table-server", () => ({ readAffaireItemAudit: vi.fn(), readRetainedItemPage: vi.fn(), readAffaireItemTable: vi.fn(), readAffaireItemLine: vi.fn() }));

import { GET as getItems } from "@/app/api/affaires/[projectId]/takeoff/items/route";
import { GET as getItem } from "@/app/api/affaires/[projectId]/takeoff/items/[itemId]/route";
import { readAffaireItemAudit, readAffaireItemLine, readAffaireItemTable, readRetainedItemPage } from "@/lib/takeoff/item-table-server";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ITEM = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(readAffaireItemTable).mockResolvedValue({ listOrigin: "dpgf" } as never);
  vi.mocked(readAffaireItemLine).mockResolvedValue({ listOrigin: "dpgf" } as never);
});

// TI-775: the list's origin and the gap's unit are opt-in fields (a strict client refuses an unknown property): each route
// asks the server for them when its query says `listOrigin=1` or `gapUnit=1`, and only then.
describe("the takeoff item routes pass the list's origin on when asked", () => {
  it("GET items asks the table with its origin for listOrigin=1, without it otherwise", async () => {
    const read = (query: string) => getItems(new Request(`http://localhost/api/affaires/${PROJECT}/takeoff/items?${query}`),
      { params: Promise.resolve({ projectId: PROJECT }) });
    expect((await read("sectionFacet=1&listOrigin=1")).status).toBe(200);
    expect(vi.mocked(readAffaireItemTable).mock.calls[0][4]).toMatchObject({ includeListOrigin: true });
    await read("sectionFacet=1");
    expect(vi.mocked(readAffaireItemTable).mock.calls[1][4]).not.toHaveProperty("includeListOrigin");
  });

  it("GET items asks the table with the gap's unit for gapUnit=1, without it otherwise", async () => {
    const read = (query: string) => getItems(new Request(`http://localhost/api/affaires/${PROJECT}/takeoff/items?${query}`),
      { params: Promise.resolve({ projectId: PROJECT }) });
    expect((await read("sectionFacet=1&listOrigin=1&gapUnit=1")).status).toBe(200);
    expect(vi.mocked(readAffaireItemTable).mock.calls[0][4]).toMatchObject({ includeListOrigin: true, includeGapUnit: true });
    await read("sectionFacet=1&listOrigin=1");
    expect(vi.mocked(readAffaireItemTable).mock.calls[1][4]).not.toHaveProperty("includeGapUnit");
  });

  // The table's DPGF columns follow it for every reader, the page's tools on or off.
  it("GET items asks whether the list holds a DPGF quantity for includeDpgfReference=1, without it otherwise", async () => {
    const read = (query: string) => getItems(new Request(`http://localhost/api/affaires/${PROJECT}/takeoff/items?${query}`),
      { params: Promise.resolve({ projectId: PROJECT }) });
    expect((await read("sectionFacet=1&listOrigin=1&includeDpgfReference=1")).status).toBe(200);
    expect(vi.mocked(readAffaireItemTable).mock.calls[0][4]).toMatchObject({ includeDpgfReference: true });
    await read("sectionFacet=1&listOrigin=1");
    expect(vi.mocked(readAffaireItemTable).mock.calls[1][4]).toMatchObject({ includeDpgfReference: false });
  });

  it("GET items/[itemId] asks the line with its origin for listOrigin=1, without it otherwise", async () => {
    const read = (query: string) => getItem(new Request(`http://localhost/api/affaires/${PROJECT}/takeoff/items/${ITEM}?${query}`),
      { params: Promise.resolve({ projectId: PROJECT, itemId: ITEM }) });
    expect((await read("detail=1&listOrigin=1")).status).toBe(200);
    expect(vi.mocked(readAffaireItemLine)).toHaveBeenLastCalledWith(PROJECT, ITEM, true, true, false, false, false);
    await read("detail=1");
    expect(vi.mocked(readAffaireItemLine)).toHaveBeenLastCalledWith(PROJECT, ITEM, true, false, false, false, false);
    await read("detail=1&drawingPages=1");
    expect(vi.mocked(readAffaireItemLine)).toHaveBeenLastCalledWith(PROJECT, ITEM, true, false, false, false, true);
    await read("detail=1&listOrigin=1&gapUnit=1");
    expect(vi.mocked(readAffaireItemLine)).toHaveBeenLastCalledWith(PROJECT, ITEM, true, true, true, false, false);
  });
});

describe("read-only takeoff audit", () => {
  const read = (suffix: string) => getItems(new Request(`http://localhost/api/affaires/${PROJECT}/takeoff/items?auditMetre=${suffix}`),
    { params: Promise.resolve({ projectId: PROJECT }) });

  it("accepts only the whole affaire or one explicit lot", async () => {
    await read("1");
    expect(readAffaireItemAudit).toHaveBeenCalledWith(PROJECT, null, false);
    await read("1&section=Plomberie");
    expect(readAffaireItemAudit).toHaveBeenCalledWith(PROJECT, "Plomberie", false);
    await read("1&section=Plomberie&detailEcart=1");
    expect(readAffaireItemAudit).toHaveBeenCalledWith(PROJECT, "Plomberie", true);
    expect(readAffaireItemTable).not.toHaveBeenCalled();
  });

  it("only requests the maximum on an audit", async () => {
    const result = await getItems(new Request(`http://localhost/api/affaires/${PROJECT}/takeoff/items?detailEcart=1`),
      { params: Promise.resolve({ projectId: PROJECT }) });
    expect(result.status).toBe(400);
    expect(readAffaireItemTable).not.toHaveBeenCalled();
  });

  it.each(["0", "1&detailEcart=0", "1&detailEcart=1&detailEcart=1", "1&auditMetre=1", "1&offset=0", "1&section=+", "1&section=A&section=B", "1&retainedByLevel=1"])(
    "rejects ambiguous requests %s", async suffix => {
      expect((await read(suffix)).status).toBe(400);
      expect(readAffaireItemAudit).not.toHaveBeenCalled();
    });
});

describe("retained quantities of the whole affaire", () => {
  const read = (suffix: string) => getItems(new Request(`http://localhost/api/affaires/${PROJECT}/takeoff/items?retainedByLevel=1${suffix}`),
    { params: Promise.resolve({ projectId: PROJECT }) });

  it("uses the projection only when requested, paging from the offset", async () => {
    const data = { projectId: PROJECT, offset: 1000, list: { revisionId: ITEM, revision: 1, itemCount: 1001 },
      limit: 1000, rows: [{ itemId: ITEM, observed: false }] };
    vi.mocked(readRetainedItemPage).mockResolvedValue(data);
    expect(await (await read("&offset=1000")).json()).toEqual({ ok: true, data });
    expect(readRetainedItemPage).toHaveBeenCalledWith(PROJECT, 1000);
    expect(readAffaireItemTable).not.toHaveBeenCalled();
  });

  it.each(["&plan=RDC", "&family=EF", "&detail=1", "&limit=25", "&offset=-1", "&offset=1&offset=2", "&retainedByLevel=0"])(
    "does not silently widen or reinterpret the view with %s", async (suffix) => {
      expect((await read(suffix)).status).toBe(400);
      expect(readRetainedItemPage).not.toHaveBeenCalled();
      expect(readAffaireItemTable).not.toHaveBeenCalled();
    },
  );
});
