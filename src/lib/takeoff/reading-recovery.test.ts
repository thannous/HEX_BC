import { expect, it, vi } from "vitest";
import type { TakeoffJobProcessingRow } from "./job-lifecycle";
import type { Supabase } from "./processing-context";
import { recoveryLabel, recoverySchema } from "./reading-recovery";
import { readingPrefix, readingFingerprint, readingJournal, sameRecoveryScope } from "./reading-recovery-server";
import { recoveryChoices } from "./plan-reading-choices";
import type { TakeoffPreparationSnapshot } from "./preparation";
import { READING_RECOVERY_REFUSED } from "./visible-status";

const jobId = "11111111-1111-4111-8111-111111111111";
const resume = { mode: "automatic" as const, jobId, calls: 1, total: 2 };
const job = { id: "job", tenant_id: "tenant", processing_lease_token: "lease", launch_request_id: "request",
  retry_count: 0, preparation_snapshot: { launch_unit: { key: "plan:one", request_id: "request", ordinal: 1 } },
} as TakeoffJobProcessingRow;
const fingerprint = readingFingerprint(["plan", "pages", "instruction"]);

it("refuse avant admission de remplacer une lecture par une reprise sur d’autres données", () => {
  const plan = { document_id: "one", active: true, kind: "plan", pages: [2, 4], content_hash: "original" };
  const preparation = { sources: [plan], objective: "count" };
  const prior = { preparation, preparation_revision: 3 } as unknown as TakeoffPreparationSnapshot;
  const next = { ...prior, plan_reading_choices: {
    instruction: "", itemIds: null, objective: null, pages: { one: [2, 4] }, listRevisionId: null, resumeFrom: resume,
  } };
  expect(sameRecoveryScope(prior, next, "one")).toBe(true);
  for (const change of [{ pages: [4] }, { content_hash: "other" }, { active: false }]) {
    expect(sameRecoveryScope(prior, { ...next, preparation: { ...preparation,
      sources: [{ ...plan, ...change }] } } as unknown as TakeoffPreparationSnapshot, "one")).toBe(false);
  }
  for (const change of [{ instruction: "Autre périmètre" }, { itemIds: ["autre"] }]) {
    expect(sameRecoveryScope(prior, { ...next, plan_reading_choices: { ...next.plan_reading_choices, ...change } }, "one")).toBe(false);
  }
  expect(sameRecoveryScope(prior, { ...next, preparation: { ...prior.preparation, objective: "measure_length" } }, "one")).toBe(false);
});

function storage(...answers: unknown[]) {
  const rpc = vi.fn(() => ({ abortSignal: () => Promise.resolve({ data: answers.shift(), error: null }) }));
  return { client: { rpc } as unknown as Supabase, rpc };
}

it("nomme la prochaine opération de chaque fragment et refuse les bornes incohérentes", () => {
  expect(recoveryLabel({ ...resume, mode: "list", total: 3 })).toBe("Reprendre la mesure · partie 2 sur 3");
  expect(recoveryLabel(resume)).toBe("Reprendre le contrôle");
  expect(recoveryLabel({ ...resume, calls: 2, total: 4 })).toBe("Reprendre la mesure · partie 2 sur 2");
  expect(recoveryLabel({ ...resume, calls: 2 })).toBe("Reprendre la consolidation");
  expect(recoverySchema.safeParse({ ...resume, calls: 3 }).success).toBe(false);
  expect(readingFingerprint(["plan", "pages", "autre instruction"])).not.toBe(fingerprint);
});

it("recharge la mesure validée sans la réécrire puis enregistre seulement le nouveau contrôle", async () => {
  const { client, rpc } = storage({ items: [] }, true);
  const step = readingJournal(client, job, 2, resume);
  expect(await step(0, fingerprint)).toEqual({ items: [] });
  await step(0, fingerprint, { items: [] });
  expect(await step(1, fingerprint)).toBeNull();
  await step(1, fingerprint, { p1: {} });
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc).toHaveBeenLastCalledWith("takeoff_reading_checkpoint", expect.objectContaining({
    p_lease: "lease", p_job_id: "job", p_position: 1, p_answer: { p1: {} },
  }));
});

it("interdit une reprise sans mesure, sans bail ou après un changement de découpage", async () => {
  const { client } = storage(null);
  await expect(readingJournal(client, job, 2, resume)(0, fingerprint)).rejects.toThrow(READING_RECOVERY_REFUSED);
  expect(() => readingJournal(client, { ...job, processing_lease_token: null }, 2, resume)).toThrow(READING_RECOVERY_REFUSED);
  expect(() => readingJournal(client, job, 4, resume)).toThrow(READING_RECOVERY_REFUSED);
});

it("une relance technique ne refait pas le contrôle si la réponse de la base se perd", async () => {
  const { client, rpc } = storage({ items: [] });
  const step = readingJournal(client, { ...job, retry_count: 1 }, 2);
  await step(0, fingerprint);
  await step(0, fingerprint, { items: [] });
  expect(rpc).toHaveBeenCalledTimes(1);
  rpc.mockImplementationOnce(() => { throw new Error("offline"); });
  await expect(step(1, fingerprint)).rejects.toThrow(READING_RECOVERY_REFUSED);
});

it("reprend le préfixe réel après une nouvelle panne sans additionner les lots hérités", async () => {
  const prior = { ...resume, mode: "list" as const, total: 3 };
  const retry = { ...job, id: jobId, retry_count: 1 };
  const { client } = storage({ calls: 2, total: 3 }, { calls: 0, total: null });
  await expect(readingPrefix(client, retry, "list", prior)).resolves.toEqual({ ...prior, calls: 2 });
  await expect(readingPrefix(client, retry, "list", prior)).rejects.toThrow(READING_RECOVERY_REFUSED);
  await expect(readingPrefix(storage({ calls: 5, total: 6 }).client, retry, "automatic"))
    .resolves.toEqual({ ...resume, calls: 5, total: 6 });
});

it("restitue la sélection d’une remesure ciblée sans pouvoir l’étendre à toute la liste", () => {
  const id = "11111111-2222-4111-8111-111111111111";
  const settings = recoveryChoices(null, [id], jobId);
  expect(settings?.itemIds).toEqual([id]);
  expect(recoveryChoices({ ...settings, itemIds: null }, [id], jobId)).toBeNull();
  expect(recoveryChoices(settings, [jobId], jobId)).toBeNull();
  expect(recoveryChoices(null, [id], null)).toBeNull();
  expect(recoveryChoices(null, null, null)?.itemIds).toBeNull();
});
