"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { Send } from "lucide-react";

import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { WorkspaceToolButton } from "@/components/workspace";
import { useTakeoffRequestActivity } from "@/components/takeoff/useTakeoffRequestActivity";

const TakeoffItemSendDialog = dynamic(
  () => import("@/components/takeoff/item-send/TakeoffItemSendDialog").then((module) => module.TakeoffItemSendDialog),
);

/**
 * « Aperçu de l’envoi », the review's next step and the screen's one ink action, shown where the analysis's items may be
 * sent. `look`: a worded button, an ink tool of the end rail (from 64rem), or an ink icon beside a heading (under it).
 */
export function AnalysisReviewSendButton({ projectId, jobId, planName, viewerKey, onRefused, look = "button" }: {
  projectId: string; jobId: string; planName: string | null; viewerKey: string; onRefused: (error: unknown) => void;
  look?: "button" | "rail" | "icon";
}) {
  const [open, setOpen] = useState(false);
  const activity = useTakeoffRequestActivity({ projectId, viewerKey, view: "job", target: jobId, poll: false });
  useEffect(() => {
    if (activity.refused) onRefused(activity.error);
  }, [activity.error, activity.refused, onRefused]);
  const request = activity.data?.current;
  const job = request?.jobs.find((entry) => entry.jobId === jobId);
  if (activity.error || !job?.canSendItems) return null;
  const name = request?.units?.units.find((unit) => unit.jobId === jobId)?.name ?? planName ?? "Plan de l'analyse";

  return (
    <>
      {/* The review's next step: the screen's one ink button. */}
      {look === "rail" ? <WorkspaceToolButton primary label="Aperçu de l'envoi" icon={<Send />} onClick={() => setOpen(true)} />
        : look === "icon" ? <IconButton variant="primary" size="icon-xs" className="pointer-coarse:size-11" label="Aperçu de l'envoi"
          icon={<Send aria-hidden="true" />} onClick={() => setOpen(true)} />
          : <Button variant="primary" size="sm" onClick={() => setOpen(true)}>Aperçu de l&apos;envoi</Button>}
      {open ? (
        <TakeoffItemSendDialog open jobId={jobId} viewerKey={viewerKey} planName={name} onOpenChange={setOpen}
          onSent={() => { setOpen(false); void activity.mutate(); }} />
      ) : null}
    </>
  );
}
