"use client";

import { useEffect, useState } from "react";

import { fetchTakeoffJobCompare, isTakeoffApiError, listTakeoffJobs } from "@/lib/takeoff/client";
import { takeoffCompareDocumentKey } from "@/lib/takeoff/compare-document";
import type { TakeoffJobCompareResponse, TakeoffJobSummary } from "@/lib/takeoff/types";

const TAKEOFF_JOBS_LIST_PAGE_MAX = 100;

/**
 * The « Comparaison » tab's reads: the other readings of the same document on the same estimate version (its
 * candidates), and the comparison with the one the address names. A newer address aborts the read in flight.
 */
export function useTakeoffReviewCompare({ jobId, versionId, jobPlanSetId, jobFileName, compareWithJobId, compareThreshold }: {
  jobId: string;
  versionId: string | null;
  jobPlanSetId: string | null;
  jobFileName: string | null;
  compareWithJobId: string | null;
  compareThreshold: number;
}) {
  const [compareCandidates, setCompareCandidates] = useState<TakeoffJobSummary[]>([]);
  const [compareData, setCompareData] = useState<TakeoffJobCompareResponse | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);

  // Candidates: same estimate version and same source document, completed or applied.
  useEffect(() => {
    let canceled = false;
    const abortController = new AbortController();

    async function loadCompareCandidates() {
      if (!versionId) return;
      const documentKey = takeoffCompareDocumentKey({ plan_set_id: jobPlanSetId, source_file_name: jobFileName });
      if (!documentKey) {
        setCompareCandidates([]);
        return;
      }

      try {
        const jobs: TakeoffJobSummary[] = [];
        let nextOffset = 0;
        let total = Number.POSITIVE_INFINITY;

        while (nextOffset < total) {
          const response = await listTakeoffJobs(
            { estimate_version_id: versionId, limit: TAKEOFF_JOBS_LIST_PAGE_MAX, offset: nextOffset },
            { signal: abortController.signal }
          );
          if (canceled) return;

          jobs.push(...response.jobs);
          total = response.pagination.total;

          if (response.jobs.length === 0) break;
          nextOffset += response.jobs.length;
        }

        setCompareCandidates(jobs.filter((job) => {
          if (job.id === jobId) return false;
          if (job.status !== "completed" && job.status !== "applied") return false;
          return takeoffCompareDocumentKey(job) === documentKey;
        }));
      } catch {
        if (!canceled && !abortController.signal.aborted) setCompareCandidates([]);
      }
    }

    loadCompareCandidates();

    return () => {
      canceled = true;
      abortController.abort();
    };
  }, [jobFileName, jobPlanSetId, jobId, versionId]);

  useEffect(() => {
    if (!compareWithJobId) {
      setCompareLoading(false);
      setCompareError(null);
      setCompareData(null);
      return;
    }

    let canceled = false;
    const abortController = new AbortController();

    async function loadCompare() {
      try {
        setCompareLoading(true);
        setCompareError(null);
        const response = await fetchTakeoffJobCompare(jobId, {
          withJobId: compareWithJobId!,
          threshold: compareThreshold,
          signal: abortController.signal,
        });
        if (canceled) return;
        setCompareData(response);
      } catch (error) {
        if (canceled || abortController.signal.aborted) return;
        setCompareData(null);
        setCompareError(isTakeoffApiError(error) ? error.message : "Impossible de comparer les deux extractions.");
      } finally {
        if (!canceled) setCompareLoading(false);
      }
    }

    loadCompare();

    return () => {
      canceled = true;
      abortController.abort();
    };
  }, [compareThreshold, compareWithJobId, jobId]);

  return { compareCandidates, compareData, compareLoading, compareError };
}
