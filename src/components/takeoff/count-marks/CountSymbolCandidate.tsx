"use client";

import { useLayoutEffect, useRef } from "react";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { useCountSymbolSearch } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { Button, buttonVariants } from "@/components/ui/button";
import { DESIGN_TOKENS } from "@/lib/design-tokens";
import type { TakeoffCountMark } from "@/lib/takeoff/count-marks";
import { countSymbolSimilarity } from "@/lib/takeoff/count-marks-view";
import { attestedTakeoffPlanHref } from "@/lib/takeoff/review-href";

const PREVIEW_WIDTH = 126;
const PREVIEW_HEIGHT = 84;

type Proposal = TakeoffCountMark["proposals"][number];

const MATCH_REASONS: Record<string, string> = {
  symbol_vector: "Le tracé vectoriel correspond au symbole d’exemple.",
  symbol_raster: "La forme sur le scan correspond au motif du symbole d’exemple.",
  symbol_keypoints: "Les points caractéristiques correspondent au symbole d’exemple.",
};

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
  context.fillStyle = DESIGN_TOKENS.paper;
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
    <Button size="xs" variant="outline" className="h-auto flex-col gap-1 p-1" data-testid="symbol-review-candidate"
      aria-label={`Voir sur le plan · ${name}`} onClick={(event) => {
        event.stopPropagation();
        marks.select(markId, { centre: false });
        marks.centreOn(marks.page, proposal);
      }}>
      {box ? <canvas ref={preview} width={large ? PREVIEW_WIDTH * 2 : PREVIEW_WIDTH}
        height={large ? PREVIEW_HEIGHT * 2 : PREVIEW_HEIGHT} aria-hidden="true"
        className={large ? "block h-[5.25rem] w-[7.875rem] rounded-tag bg-paper" : "block h-[2.625rem] w-[3.9375rem] rounded-tag bg-paper"} /> : null}
      <span>Voir sur le plan</span>
    </Button>
  );
}

/**
 * A symbol search's proposal drawn small, as a row of the marks' list shows it: the excerpt of the sheet around it, not a
 * control (the row itself selects the mark and brings it into view; a row holds no button).
 */
export function CountSymbolThumbnail({ proposal }: { proposal: Proposal }) {
  const marks = useCountMarks();
  const preview = useRef<HTMLCanvasElement>(null);
  const frame = marks?.planFrame;
  const drawing = frame?.drawing;
  const sheet = drawing && drawing.answerId === marks?.answer?.answerId && !marks.pointingBlocked ? drawing.canvas : null;
  const painted = frame?.painted;
  const box = proposal.box;
  useLayoutEffect(() => {
    if (sheet?.current && preview.current && painted && box) paintExcerpt(sheet.current, preview.current, box);
  }, [box, painted, sheet]);
  if (!marks || !sheet || !box) return null;
  return (
    <span className="shrink-0 rounded-tag border border-border bg-paper p-px" data-testid="symbol-review-candidate" aria-hidden="true">
      <canvas ref={preview} width={PREVIEW_WIDTH} height={PREVIEW_HEIGHT} className="block h-8 w-12 rounded-tag bg-paper" />
    </span>
  );
}

export function CountSymbolEvidence({ proposal }: { proposal: Proposal }) {
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  const preview = useRef<HTMLCanvasElement>(null);
  const proof = proposal.symbolProof;
  const example = proof?.example;
  const reference = proof?.reference;
  const plan = search?.result?.report.plans.find(({ answerId }) => answerId === proposal.answerId);
  const target = proof?.target ?? plan;
  const revision = target?.revision ?? (example?.answerId === proposal.answerId ? reference?.revision : null);
  const frame = marks?.planFrame;
  const drawing = frame?.drawing;
  const sameAnswer = marks?.answer?.answerId === example?.answerId;
  const sheet = example && drawing?.answerId === example.answerId && frame?.page === example.page && !marks?.pointingBlocked
    ? drawing.canvas : null;
  const painted = frame?.painted;
  const box = example?.box;
  const canOpenHere = search && example && (sameAnswer || reference) && search.hasPage(example.answerId, example.page);
  const originalSheet = !canOpenHere && example && reference?.fileId
    ? `${attestedTakeoffPlanHref(reference.jobId, reference.fileId)}#page=${example.page}` : null;
  useLayoutEffect(() => {
    if (sheet?.current && preview.current && painted && box) paintExcerpt(sheet.current, preview.current, [box.x0, box.y0, box.x1, box.y1]);
  }, [box, painted, sheet]);

  function openExample() {
    if (!example) return;
    if (sameAnswer) search?.openExample(example);
    else if (reference) search?.openExample(example, { ...reference, answerId: example.answerId });
  }

  return (
    <dl className="min-w-0 space-y-1 text-xs" data-testid="symbol-proof">
      <div>
        <dt className="inline font-medium">Repère sur le plan</dt>{" · "}
        <dd className="inline">{target?.planName ?? search?.planName ?? "Feuille affichée"}, page {marks?.page}
          {revision ? ` · indice ${revision}` : null}</dd>
      </div>
      {reference ? <div>
        <dt className="inline font-medium">Poste recherché</dt>{" · "}<dd className="inline">{reference.itemLabel}</dd>
      </div> : null}
      {example ? <div className="flex flex-wrap items-center gap-x-1">
        <dt className="font-medium">{reference?.inLegend ? "Entrée de légende" : "Symbole d’exemple"}</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-1">
          <span>{reference?.planName ? `${reference.planName}, ` : ""}page {example.page}
            {reference?.revision ? ` · indice ${reference.revision}` : null}</span>
          {sheet ? <canvas ref={preview} width={PREVIEW_WIDTH} height={PREVIEW_HEIGHT} aria-hidden="true"
            className="h-[2.625rem] w-[3.9375rem] rounded-tag bg-paper" /> : null}
          {canOpenHere ? <Button size="xs" variant="ghost" onClick={openExample}>
            {reference?.inLegend ? "Voir la légende" : "Voir l’exemple"}
          </Button> : null}
          {originalSheet ? <a href={originalSheet} target="_blank" rel="noopener noreferrer"
            className={buttonVariants({ variant: "ghost", size: "xs" })}>Ouvrir la feuille d’origine</a> : null}
        </dd>
      </div> : null}
      {countSymbolSimilarity(proposal) ? <div>
        <dt className="inline font-medium">Ressemblance à l’exemple</dt>{" · "}<dd className="inline">{countSymbolSimilarity(proposal)}</dd>
      </div> : null}
      <div>
        <dt className="inline font-medium">Rapprochement</dt>{" · "}
        <dd className="inline">{MATCH_REASONS[proposal.method] ?? "Recherche par exemple."}</dd>
      </div>
    </dl>
  );
}
