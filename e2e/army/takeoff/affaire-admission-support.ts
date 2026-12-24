import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { expect } from "e2e";

import { holdSharedCalculationGate, querySql } from "../local/calculation-gate-support";
import { readOwnedPlanJobs, runOwnedTakeoffCommand } from "./plan-dispatch-support";
import type { WorkerOwner } from "./worker-support";

type OwnedLaunch = { projectId: string; planSetId: string; revision?: number; intentKey?: string;
  /** Once the affaire has an analysis, a launch names the plans it reads and the analysis it extends or replaces. */
  after?: { jobId: string; planFileIds: string[] } };

/** A launch from the affaire's options, on its confirmed preparation: one analysis per plan, in the plans' order. */
export async function launchOwnedPlans(owner: WorkerOwner, { projectId, planSetId, revision = 1, intentKey = randomUUID(), after }: OwnedLaunch,
  signal?: AbortSignal) {
  const { result, rejected } = await runOwnedTakeoffCommand(owner, ["launch", projectId, planSetId, intentKey, String(revision),
    ...(after ? [after.planFileIds.join(","), after.jobId] : [])], undefined, signal);
  // A key sent again answers « replayed », with the request its first sending admitted.
  if (result?.outcome !== "admitted" && result?.outcome !== "replayed") throw new Error(`The launch of revision ${revision} was refused: ${rejected ?? result?.outcome}`);
  const requestId = result.requestId!;
  return { requestId, jobs: (await readOwnedPlanJobs(projectId)).filter((job) => job.launch_request_id === requestId) };
}

/** A launch refused or interrupted before its commit leaves nothing, and its key sent again launches once. */
export async function assertOwnedAdmissionRecovery(owner: WorkerOwner, launch: OwnedLaunch) {
  const { projectId } = launch;
  // The jobs of the affaire and the records of their creation, written in the same commit.
  const state = async () => (await querySql(`select count(*) from public.takeoff_jobs where project_id = '${projectId}';
    select count(*) from public.audit_logs where action = 'takeoff.job.created' and after_data #>> '{metadata,project_id}' = '${projectId}';`)).map(Number);
  for (const mode of ["audit_rejection", "interrupted"] as const) {
    const intentKey = randomUUID();
    const start = (signal?: AbortSignal) => launchOwnedPlans(owner, { ...launch, intentKey }, signal);
    const [jobsBefore, recordsBefore] = await state();
    const suffix = intentKey.replaceAll("-", "");
    const seq = `public.army_admission_seq_${suffix}`;
    const hook = `army_admission_${suffix}`;
    await querySql(`create sequence ${seq};
      create function public.${hook}() returns trigger language plpgsql set search_path = '' as $$
      begin
        if new.action = 'takeoff.job.created' and new.after_data #>> '{metadata,project_id}' = '${projectId}' and nextval('${seq}') = 1 then
          perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('estimate-calculation:${owner.tenantId}', 0));
          raise exception 'ARMY controlled audit rejection';
        end if;
        return new;
      end $$;
      create trigger ${hook} before insert on public.audit_logs for each row execute function public.${hook}();`);
    const gate = await holdSharedCalculationGate(owner.tenantId, mode);
    const interruption = new AbortController();
    const first = start(interruption.signal);
    // Keep the promise observed even if setup or an assertion fails.
    void first.catch(() => undefined);
    try {
      let pid: string | undefined;
      const deadline = Date.now() + 15_000;
      while (!pid && Date.now() < deadline) {
        [pid] = await querySql(`select l.pid from pg_catalog.pg_locks l
          join pg_catalog.pg_stat_activity a on a.pid = l.pid
          where a.datname = current_database() and l.locktype = 'advisory' and not l.granted
            and ((l.classid::bigint << 32) | l.objid::bigint) = pg_catalog.hashtextextended('estimate-calculation:${owner.tenantId}', 0);`);
        if (!pid) await setTimeout(100);
      }
      if (!pid || !/^\d+$/.test(pid)) throw new Error(`Admission did not reach the audit barrier: ${JSON.stringify(await first)}`);
      const whileBlocked = await state();
      if (mode === "audit_rejection") {
        const replay = start();
        void replay.catch(() => undefined);
        const beforeRelease = await Promise.race([replay, (async () => {
          while (Date.now() < deadline) {
            const [waiting] = await querySql(`select count(*) from pg_catalog.pg_stat_activity where ${pid} = any(pg_blocking_pids(pid));`);
            if (waiting !== "0") return null;
            await setTimeout(100);
          }
          throw new Error("Replay did not reach the first admission's transaction.");
        })()]);
        await gate.release();
        expect(await first.then(() => false, () => true)).toBe(true);
        expect((await replay).jobs).toHaveLength(1);
        expect(beforeRelease).toBeNull();
        expect(whileBlocked).toEqual([jobsBefore, recordsBefore]);
      } else {
        interruption.abort();
        expect(await first.then(() => false, () => true)).toBe(true);
        await querySql(`select pg_cancel_backend(${pid});`);
        await gate.release();
        expect(whileBlocked).toEqual([jobsBefore, recordsBefore]);
        expect(await state()).toEqual([jobsBefore, recordsBefore]);
      }
      const launched = await start();
      expect(launched.jobs).toHaveLength(1);
      expect(await state()).toEqual([jobsBefore + 1, recordsBefore + 1]);
      // One launch of an affaire at a time: this one is stopped before the next is sent.
      expect((await runOwnedTakeoffCommand(owner, ["stop", projectId, launched.requestId])).rejected).toBeUndefined();
    } finally {
      await gate.release();
      await first.catch(() => undefined);
      await querySql(`drop trigger ${hook} on public.audit_logs; drop function public.${hook}(); drop sequence ${seq};`);
    }
  }
}
