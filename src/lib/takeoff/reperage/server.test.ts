import { detectOnSheet } from "./server";
import { createHash } from "node:crypto";
import { levelPdf } from "../../../../e2e/army/takeoff/reperage-plan-fixture";
import * as vectors from "../vectors/extraction";
import * as scales from "../vectors/scale";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { assertPreparationProjectAccess } from "../preparation-repository";
import { readReperage, proposeCalage, verifiedScale } from "./server";
import type { Reperage } from "./model";

vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("../preparation-repository", () => ({ assertPreparationProjectAccess: vi.fn() }));

const page = { source_kind: "plan_file" as const, source_id: "s1", content_hash: "a".repeat(64), page: 1 };
const reference = { ...page, source_id: "s0" };
const body = { page, reference, support: { id: "appui", revision: 2 }, expect: null, building: "", stack_revision: 1 };
const base = (): Reperage => ({
  can_write: true,
  stack_revision: 1,
  register_revision: 0,
  marks: [],
  verticals: [],
  resets: {},
  levels: [
    {
      id: "l",
      level: "RDC",
      building: "",
      rank: 0,
      plans: [page, reference].map((p) => ({ ...p, document_name: "Fictif", file_id: p.source_id, zone: null })),
    },
  ],
  calages: [
    {
      ...reference,
      ...body.support,
      building: "",
      role: "reference",
      method: "reference",
      status: "validated",
      linked: true,
      review: false,
      page_height_pt: 100,
      page_width_pt: 200,
      a: 1,
      b: 0,
      tx: 0,
      ty: 0,
      frame_denominator: null,
      evidence: {},
    },
  ],
});
const rpc = vi.fn(),
  from = vi.fn();
const answer = (data: unknown, error: unknown = null) =>
  Object.assign(Promise.resolve({ data, error }), { abortSignal: () => Promise.resolve({ data, error }) });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
beforeEach(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-fictif");
  vi.resetAllMocks();
  vi.mocked(getAuthenticatedContext).mockResolvedValue({
    tenantId: "société",
    userId: "membre",
    supabase: { from, rpc },
  } as never);
  vi.mocked(assertPreparationProjectAccess).mockResolvedValue(undefined);
});
it("rend le schéma manquant explicitement indisponible", async () => {
  rpc.mockReturnValue(answer(null, { code: "PGRST202" }));
  expect(await readReperage("affaire")).toBeNull();
  await expect(proposeCalage("affaire", body, new AbortController().signal)).rejects.toMatchObject({ status: 503 });
  expect(createServiceRoleClient).not.toHaveBeenCalled();
});
it("exige le droit d’écriture avant de lire les feuilles", async () => {
  vi.mocked(assertPreparationProjectAccess).mockRejectedValue(Error("Accès refusé"));
  await expect(proposeCalage("affaire", body, new AbortController().signal)).rejects.toThrow("Accès refusé");
  expect(assertPreparationProjectAccess).toHaveBeenCalledWith(
    expect.objectContaining({ tenantId: "société" }),
    "affaire",
    true,
  );
  expect(rpc).not.toHaveBeenCalled();
  expect(createServiceRoleClient).not.toHaveBeenCalled();
});
it("n’ouvre les sources qu’après vérification du bâtiment, des deux identités et de l’appui vu", async () => {
  const data = base();
  const sheets = data.levels[0].plans.map((p) => ({
    ...p,
    calage: data.calages.find((c) => c.source_id === p.source_id),
  }));
  rpc.mockImplementation((_name, args) => answer({ ...data, sheets: args.p_building === "" ? sheets : [] }));
  for (const [request, status] of [
    [{ ...body, building: "Annexe" }, 409],
    [{ ...body, page: { ...page, page: 8 } }, 409],
    [{ ...body, stack_revision: 0 }, 409],
    [{ ...body, page: reference }, 422],
    [{ ...body, support: { ...body.support, revision: 1 } }, 409],
  ] as const) {
    await expect(proposeCalage("affaire", request, new AbortController().signal)).rejects.toMatchObject({ status });
  }
  data.calages[0].status = "presumed";
  await expect(proposeCalage("affaire", body, new AbortController().signal)).rejects.toMatchObject({ status: 409 });
  expect(from).not.toHaveBeenCalled();
  expect(createServiceRoleClient).not.toHaveBeenCalled();
});

async function setupFiles(
  options: { wrongHash?: boolean; wrongSize?: boolean; wrongPage?: boolean; nonPdf?: boolean } = {},
) {
  const buffers = await Promise.all([levelPdf(false), levelPdf(true)]);
  if (options.nonPdf) buffers[1] = Buffer.from("Dessin fictif");
  const sheets = [reference, page].map((p, i) => ({
    ...p,
    file_id: p.source_id,
    content_hash: options.wrongHash && i === 1 ? "0".repeat(64) : createHash("sha256").update(buffers[i]).digest("hex"),
    calage: i === 0 ? { ...base().calages[0], page_width_pt: 1190.55, page_height_pt: 841.89 } : null,
  }));
  const request = { ...body, reference: sheets[0], page: { ...sheets[1], page: options.wrongPage ? 2 : 1 } };
  sheets[1].page = request.page.page;
  rpc.mockImplementation((name, args) =>
    name === "read_takeoff_reperage_sheets"
      ? answer({ can_write: true, stack_revision: 1, sheets })
      : answer([{ current_copy: true, source_id: args.p_plan_file_id, source_kind: "plan_file" }]),
  );
  from.mockImplementation((table: string) => {
    let id = "";
    const chain = {
      select: () => chain,
      eq: (key: string, value: string) => {
        if (key === "id") id = value;
        return chain;
      },
      abortSignal: () => chain,
      maybeSingle: () => {
        const i = id === reference.source_id ? 0 : 1;
        return answer(
          table === "plan_files"
            ? {
                id,
                plan_set_id: "plans",
                file_name: id + ".pdf",
                file_path: "société/plans/" + id + "/" + id + ".pdf",
                file_size_bytes: buffers[i].length + (options.wrongSize && i === 1 ? 1 : 0),
                page_count: 1,
              }
            : null,
        );
      },
    };
    return chain;
  });
  const record = vi.fn(() => answer(null));
  vi.mocked(createServiceRoleClient).mockReturnValue({
    rpc: record,
    storage: {
      from: () => ({
        download: async (path: string) => ({
          data: new Blob([new Uint8Array(buffers[path.endsWith("s0.pdf") ? 0 : 1])]),
          error: null,
        }),
      }),
    },
  } as never);
  return { request, record, propose: () => proposeCalage("affaire", request, new AbortController().signal) };
}
it.each([
  [{ wrongHash: true }, 409, "SOURCE_REPLACED"],
  [{ wrongSize: true }, 409, "SOURCE_REPLACED"],
  [{ wrongPage: true }, 409, "SOURCE_REPLACED"],
  [{ nonPdf: true }, 422, "UNPROCESSABLE_ENTITY"],
] as const)("contrôle l’intégrité des sources %j", async (options, status, code) => {
  const { propose, record } = await setupFiles(options);
  await expect(propose()).rejects.toMatchObject({ status, code });
  expect(record).not.toHaveBeenCalled();
});
it("atteste les dimensions et la translation issues des deux PDF", async () => {
  const { propose, record, request } = await setupFiles();
  expect(await propose()).toMatchObject({
    status: "presumed",
    readings: { reference: { denominator: 50 }, page: { denominator: 50 } },
  });
  expect(record).toHaveBeenCalledWith(
    "record_takeoff_presumed_calage",
    expect.objectContaining({
      p_actor_id: "membre",
      p_tenant_id: "société",
      p_stack_revision: 1,
      p_op: expect.objectContaining({
        op: "registration",
        page: expect.objectContaining({ source_id: request.page.source_id }),
        support: body.support,
        expect: null,
        width: 1190.55,
        height: 841.89,
        evidence: expect.objectContaining({ page_denominator: 50, support_denominator: 50, lines: 28 }),
      }),
    }),
  );
});
it.each(["failed", "invalid_output", "timeout", "too_large"])(
  "passe au manuel après %s et garde la lecture de l’appui",
  async (reason) => {
    const { propose, request } = await setupFiles();
    const original = vectors.extractVectorPage;
    vi.spyOn(vectors, "extractVectorPage").mockImplementation((bytes, page, options) => {
      expect(options!.timeoutMs).toBeLessThan(56000);
      if (createHash("sha256").update(bytes).digest("hex") === request.page.content_hash)
        return Promise.reject(new Error(reason));
      return original(bytes, page, options);
    });
    const error = await propose().catch((e) => e);
    expect(error).toMatchObject({
      code: "VECTOR_UNAVAILABLE",
      details: { readings: { page: null, reference: { denominator: 50, width: 1190.55 } } },
    });
    const reading = error.details.readings.reference,
      ctx = await getAuthenticatedContext();
    expect(verifiedScale(ctx, "affaire", request.reference, reading).denominator).toBe(50);
    expect(() => verifiedScale(ctx, "affaire", request.reference, { ...reading, denominator: 1 })).toThrow();
    expect(() => verifiedScale(ctx, "affaire", request.page, reading)).toThrow();
  },
);
it("réutilise les dimensions si l’échelle est inconnue", async () => {
  const { propose } = await setupFiles();
  vi.spyOn(scales, "readPageScale").mockReturnValue({ status: "unknown", denominator: null } as never);
  expect(await propose()).toMatchObject({
    status: "manual",
    readings: { page: { width: 1190.55, denominator: null, seal: null } },
  });
});
it("n’atteste pas l’échelle du cartouche que les vues du fichier contredisent", async () => {
  const { propose, request } = await setupFiles();
  const original = vectors.extractVectorPage;
  vi.spyOn(vectors, "extractVectorPage").mockImplementation(async (bytes, page, options) => ({
    ...(await original(bytes, page, options)),
    viewScales: createHash("sha256").update(bytes).digest("hex") === request.page.content_hash ? [77] : [50],
  }));
  expect(await propose()).toMatchObject({
    status: "manual",
    readings: { page: { denominator: null, seal: null }, reference: { denominator: 50 } },
  });
});
it("explique un défaut géométrique et conserve les deux échelles", async () => {
  const { propose } = await setupFiles();
  const registration = await import("../rules/registration");
  vi.spyOn(registration, "registerPages").mockReturnValue({
    status: "unregistered",
    reason: "ambiguous",
    lines: 20,
    runner_up_lines: 20,
  });
  expect(await propose()).toMatchObject({
    status: "unregistered",
    reason: "Plusieurs translations correspondent au dessin.",
    readings: { page: { denominator: 50 }, reference: { denominator: 50 } },
  });
});
it("rend TIMEOUT avec la conduite à tenir quand le budget global est épuisé", async () => {
  const { propose } = await setupFiles();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort(new DOMException("Test", "TimeoutError")));
  await expect(propose()).rejects.toMatchObject({
    status: 503,
    code: "TIMEOUT",
    message: expect.stringContaining("Pointez deux repères"),
  });
});

it("vérifie l’écriture et le calage validé avant toute lecture de la feuille à détecter", async () => {
  const signal = new AbortController().signal;
  vi.mocked(assertPreparationProjectAccess).mockRejectedValueOnce(Error("Accès refusé"));
  await expect(detectOnSheet("affaire", body, signal)).rejects.toThrow("Accès refusé");
  rpc.mockReturnValue(answer(null, { code: "PGRST202" }));
  await expect(detectOnSheet("affaire", body, signal)).rejects.toMatchObject({ status: 503 });
  rpc.mockReturnValue(answer({ can_write: true, stack_revision: 1, sheets: [{ ...body.page, calage: null }] }));
  await expect(detectOnSheet("affaire", body, signal)).rejects.toMatchObject({ status: 409 });
  expect(createServiceRoleClient).not.toHaveBeenCalled();
});
// The bits of a drawn letter pass for arrows: such a sheet proposed dozens of nameless verticals.
it.each([
  ["vector", 2, "avec ses", 6_877],
  ["drawn_letters", 0, "sans", 6_877],
  ["vector", 2, "sans", 40],
])("dit la feuille à détecter %s, %i flèches proposées, %s textes et %i remplissages", async (status, arrows, texts, fillPaths) => {
  const { request } = await setupFiles();
  const files = from.getMockImplementation()!;
  from.mockImplementation((table: string) => {
    if (table !== "takeoff_page_calages") return files(table);
    const chain = { select: () => chain, eq: () => chain, abortSignal: () => answer([{ ...body.support, role: "reference" }]) };
    return chain;
  });
  const original = vectors.extractVectorPage;
  vi.spyOn(vectors, "extractVectorPage").mockImplementation(async (bytes, page, options) => {
    const read = await original(bytes, page, options);
    return { ...read, texts: texts === "avec ses" ? read.texts : [], counts: { ...read.counts, fillPaths } };
  });
  const { reference: sheet, stack_revision, building } = request;
  const answered = await detectOnSheet("affaire", { page: sheet, stack_revision, building } as never, new AbortController().signal);
  expect(answered).toMatchObject({ status, candidates: Array(arrows).fill({ kind: "arrow" }) });
});
