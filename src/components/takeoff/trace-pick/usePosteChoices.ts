"use client";

import { useEffect, useReducer, useState } from "react";

import { fetchItemListSnapshot } from "@/components/takeoff/AddManualPosteDialog";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { readManualPosteAllowed } from "@/lib/takeoff/manual-poste-client";
import type { PreselectionPoste } from "@/lib/takeoff/poste-preselection";

type ListState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; postes: PreselectionPoste[] };

// Each window ranks the same list according to the shape or stroke being attached.
export function usePosteChoices(projectId: string, open: boolean) {
  const [list, setList] = useState<ListState>({ status: "loading" });
  const [attempt, retryList] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setList({ status: "loading" });
    fetchItemListSnapshot(projectId).then((snapshot) => {
      if (!live) return;
      const postes = (snapshot.current?.items ?? []).map((item) => ({
        itemId: item.id,
        label: item.label,
        sectionPath: (item.sections ?? []).map((section) => section.title),
        expectedUnit: item.expectedUnit ?? null,
      }));
      setList({ status: "ready", postes });
    }, (caught: unknown) => {
      if (live) setList({ status: "error", message: userErrorMessage(caught, "La liste des postes n’a pas pu être lue.") });
    });
    return () => { live = false; };
  }, [attempt, open, projectId]);

  return { list, retryList };
}

// A failed read can be retried. Only an explicit refusal limits creation to the list.
export function usePlanPostePermission(projectId: string, createJob: string | null, creating: boolean) {
  const [allowed, setAllowed] = useState<{ job: string; value: boolean | "error" } | null>(null);
  const [attempt, retryPermission] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (!creating || !createJob) return;
    let live = true;
    readManualPosteAllowed(projectId, createJob).then(
      ({ allowed: value }) => { if (live) setAllowed({ job: createJob, value }); },
      () => { if (live) setAllowed({ job: createJob, value: "error" }); },
    );
    return () => { live = false; };
  }, [attempt, createJob, projectId, creating]);

  const planTakes = !createJob ? false : allowed?.job === createJob ? allowed.value : null;
  return { planTakes, retryPermission };
}
