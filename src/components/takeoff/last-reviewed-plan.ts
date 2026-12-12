import { useSyncExternalStore } from "react";

import { readPlanReviewProgress } from "@/lib/takeoff/plan-review-navigation";
import { UUID_PATTERN } from "@/lib/value-guards";

// Only identifiers, never a document name or a URL. The sheet resolves the target
// against the reviews the current member can still open.
const fallback = new Map<string, string>();
const changed = "mergeone:last-reviewed-plan";

function keyFor(viewerKey: string, projectId: string) {
  return `mergeone:last-plan:v1:${JSON.stringify([viewerKey, projectId])}`;
}

export function rememberReviewedPlan(viewerKey: string, projectId: string, jobId: string, fileId?: string | null) {
  if (!viewerKey || viewerKey.endsWith(":") || !UUID_PATTERN.test(jobId) || (fileId && !UUID_PATTERN.test(fileId))) return;
  const key = keyFor(viewerKey, projectId);
  const target = `${jobId}/${fileId ?? ""}`;
  try {
    window.localStorage.setItem(key, target);
    fallback.delete(key);
  } catch {
    fallback.set(key, target);
  }
  window.dispatchEvent(new Event(changed));
}

function subscribe(update: () => void) {
  const events = ["storage", "pageshow", "focus", changed];
  for (const event of events) window.addEventListener(event, update);
  return () => {
    for (const event of events) window.removeEventListener(event, update);
  };
}

function snapshot(viewerKey: string, projectId: string) {
  const key = keyFor(viewerKey, projectId);
  try {
    const target = fallback.get(key) ?? window.localStorage.getItem(key);
    if (!target) return "";
    const [jobId, fileId, extra] = target.split("/");
    if (extra !== undefined || fileId === undefined || !UUID_PATTERN.test(jobId) || (fileId && !UUID_PATTERN.test(fileId))) return "";
    const progress = !fileId && readPlanReviewProgress(viewerKey, projectId, `job:${jobId}`);
    return `${target}/${progress && progress.jobId === jobId ? progress.itemId : ""}`;
  } catch {
    return "";
  }
}

export function useLastReviewedPlan(viewerKey: string, projectId: string) {
  const saved = useSyncExternalStore(subscribe, () => snapshot(viewerKey, projectId), () => "");
  const [jobId, fileId, itemId] = saved.split("/");
  return jobId ? { jobId, fileId: fileId || null, itemId: itemId || null } : null;
}
