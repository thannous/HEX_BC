"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { useTakeoffRequestActivity } from "@/components/takeoff/useTakeoffRequestActivity";

const TakeoffItemSendDialog = dynamic(
  () => import("@/components/takeoff/item-send/TakeoffItemSendDialog").then((module) => module.TakeoffItemSendDialog),
);

export function AnalysisReviewSendButton({ projectId, jobId, planName, viewerKey, onRefused }: {
  projectId: string; jobId: string; planName: string | null; viewerKey: string; onRefused: (error: unknown) => void;
}) {
  const [open, setOpen] = useState(false);
  const activity = useTakeoffRequestActivity({ projectId, viewerKey, view: "job", target: jobId, poll: false });
  useEffect(() => {
    if (activity.refused) onRefused(activity.error);
  }, [activity.error, activity.refused, onRefused]);
  const request = activity.data?.current;
  const job = request?.jobs.find((entry) => entry.jobId === jobId);
  if (activity.error || !job?.canSendItems) return null;
  const name = request?.units?.units.find((unit) => unit.jobId === jobId)?.name ?? planName ?? "Plan de l’analyse";

  return (
    <>
      {/* The review's next step: the screen's one ink button. */}
      <Button variant="primary" size="sm" onClick={() => setOpen(true)}>Aperçu de l’envoi</Button>
      {open ? (
        <TakeoffItemSendDialog open jobId={jobId} viewerKey={viewerKey} planName={name} onOpenChange={setOpen}
          onSent={() => { setOpen(false); void activity.mutate(); }} />
      ) : null}
    </>
  );
}
