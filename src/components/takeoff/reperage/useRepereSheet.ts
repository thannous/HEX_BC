"use client";
import { useEffect, useRef, useState } from "react";
import { reperagePageUrl } from "@/app/dashboard/affaires/_actions/takeoff-reperage";
import { identity, pageKey, type Plan, type Calage } from "@/lib/takeoff/reperage/model";
import { usePdfPage } from "../review/usePdfPage";

export function useRepereSheet(
  project: string,
  building: string,
  plan: Plan | undefined,
  zoom: number,
  calage?: Calage,
) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pdf = usePdfPage({
    canvas,
    scale: zoom,
    page: plan?.page ?? null,
    source: plan?.file_id
      ? {
          key: [project, building, plan.file_id, plan.content_hash].join("/"),
          url: async () => {
            const answer = await reperagePageUrl(project, building, identity(plan));
            return answer.ok ? answer.data : null;
          },
        }
      : null,
  });
  const [verified, setVerified] = useState<{ key: string; ok: boolean } | null>(null);
  const key = plan ? pageKey(plan) + "/" + plan.file_id : "";
  const hash = plan?.content_hash;
  const contentHash = pdf.contentHash;
  useEffect(() => {
    let live = true;
    if (contentHash)
      void contentHash().then(
        (value) => {
          if (live) setVerified({ key, ok: value === hash });
        },
        () => {
          if (live) setVerified({ key, ok: false });
        },
      );
    return () => {
      live = false;
    };
  }, [key, hash, contentHash]);
  const dimensions =
    pdf.size &&
    (!calage ||
      (Math.abs(pdf.size.width - calage.page_width_pt) <= 0.001 &&
        Math.abs(pdf.size.height - calage.page_height_pt) <= 0.001));
  const ready = Boolean(plan && verified?.key === key && verified.ok && dimensions && pdf.painted);
  const failed = Boolean(
    plan &&
    (!plan.file_id || pdf.currentFailure || (verified?.key === key && (!verified.ok || (pdf.size && !dimensions)))),
  );
  return { canvas, ready, failed, size: pdf.size, pdfPage: pdf.pdfPage };
}
