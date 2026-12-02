"use client";

import { useLayoutEffect, useRef } from "react";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { Button } from "@/components/ui/button";
import type { TakeoffCountMark } from "@/lib/takeoff/count-marks";

const PREVIEW_WIDTH = 126;
const PREVIEW_HEIGHT = 84;

type Proposal = TakeoffCountMark["proposals"][number];

function paintExcerpt(sheet: HTMLCanvasElement, preview: HTMLCanvasElement, box: number[]) {
  const [x0, y0, x1, y1] = box;
  const marginX = (x1 - x0) * 0.4;
  const marginY = (y1 - y0) * 0.4;
  const left = Math.max(0, x0 - marginX) * sheet.width;
  const top = Math.max(0, y0 - marginY) * sheet.height;
  const width = Math.min(1, x1 + marginX) * sheet.width - left;
  const height = Math.min(1, y1 + marginY) * sheet.height - top;
  if (!(width > 0 && height > 0)) return;
  const context = preview.getContext("2d");
  if (!context) return;
  const scale = Math.min(preview.width / width, preview.height / height);
  const w = width * scale, h = height * scale;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, preview.width, preview.height);
  context.drawImage(sheet, left, top, width, height, (preview.width - w) / 2, (preview.height - h) / 2, w, h);
}

export function CountSymbolCandidate({ markId, proposal, name, large = false }: {
  markId: string; proposal: Proposal; name: string; large?: boolean;
}) {
  const marks = useCountMarks();
  const preview = useRef<HTMLCanvasElement>(null);
  const frame = marks?.planFrame;
  const drawing = frame?.drawing;
  const sheet = drawing && drawing.answerId === marks?.answer?.answerId && !marks.pointingBlocked ? drawing.canvas : null;
  const painted = frame?.painted;
  const box = proposal.box;
  useLayoutEffect(() => {
    if (sheet?.current && preview.current && painted && box) paintExcerpt(sheet.current, preview.current, box);
  }, [box, large, painted, sheet]);

  if (!marks || !sheet) return null;
  return (
    <Button size="xs" variant="outline" className="h-auto flex-col gap-0.5 p-1" data-testid="symbol-review-candidate"
      aria-label={`Voir sur le plan · ${name}`} onClick={(event) => {
        event.stopPropagation();
        marks.select(markId, { centre: false });
        marks.centreOn(marks.page, proposal);
      }}>
      {box ? <canvas ref={preview} width={large ? PREVIEW_WIDTH * 2 : PREVIEW_WIDTH}
        height={large ? PREVIEW_HEIGHT * 2 : PREVIEW_HEIGHT} aria-hidden="true"
        className={large ? "block h-[5.25rem] w-[7.875rem] rounded-sm bg-white" : "block h-[2.625rem] w-[3.9375rem] rounded-sm bg-white"} /> : null}
      <span>Voir sur le plan</span>
    </Button>
  );
}
