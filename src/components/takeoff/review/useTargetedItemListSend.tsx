"use client";

import dynamic from "next/dynamic";
import { useState } from "react";

import { useTakeoffRequestActivity } from "@/components/takeoff/useTakeoffRequestActivity";

const TakeoffItemSendDialog = dynamic(
  () => import("@/components/takeoff/item-send/TakeoffItemSendDialog").then((module) => module.TakeoffItemSendDialog),
  { ssr: false },
);

/**
 * Lot 4: whether this analysis read its plan against the affaire's list of items, read as `useItemListSend` reads it
 * (the activity of its own request, under the plans' navigation key), but with its parts apart: the review lays the
 * sentence in a note and the send in its strip, where `useItemListSend` gives both in one banner. Such an analysis is
 * sent item by item (« Envoyer ce plan au devis »); `itemList` is false while the activity is unknown.
 */
export function useTargetedItemListSend(input: { projectId: string; jobId: string; viewerKey: string; onSent: () => void }) {
  const { data } = useTakeoffRequestActivity({ viewerKey: input.viewerKey, projectId: input.projectId, view: "job",
    target: input.jobId, poll: false, ownRequestOnly: true });
  const request = data?.current ?? null;
  const unit = request?.units?.units.find((candidate) => candidate.jobId === input.jobId) ?? null;
  const itemList = request?.order === "item_list" && unit !== null;
  const job = itemList ? request?.jobs.find((candidate) => candidate.jobId === input.jobId) ?? null : null;
  const canSend = job?.canSendItems === true;
  const [open, setOpen] = useState(false);
  // Withdrawn as soon as a fresh read no longer lets this member send this plan.
  const dialog = itemList && unit && open && canSend ? (
    <TakeoffItemSendDialog open jobId={input.jobId} planName={unit.name} viewerKey={input.viewerKey}
      onOpenChange={(next) => { if (!next) setOpen(false); }} onSent={input.onSent} />
  ) : null;
  return {
    itemList,
    canSend,
    applied: job?.applied === true,
    open: () => { if (canSend) setOpen(true); },
    dialog,
  };
}
