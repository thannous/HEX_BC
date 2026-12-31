"use client";

import { useEffect, useState } from "react";
import { ArrowUpRight, BookOpen, Check, Map as MapIcon, Scan } from "lucide-react";

import { getTakeoffPreparationSourcePreviewAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { Button } from "@/components/ui/button";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { checkBriefTakeoffScale, type BriefTakeoffCalibration, type BriefTakeoffCalibrationTarget } from "@/lib/takeoff/brief-takeoff-framing";
import { drawingPurpose } from "@/lib/takeoff/drawing-view";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import { inspectPlanPage, openPlanPdf } from "@/lib/takeoff/plan-pdf-client";
import type { TakeoffPreparation, TakeoffPreparationSource as Source } from "@/lib/takeoff/preparation";
import { planFingerprint } from "@/lib/takeoff/read-sheet-zones";
import { measurementPages } from "@/lib/takeoff/scope-restrictions";
import { formatSheetScaleRatio as ratio } from "@/lib/takeoff/sheet-scale-input";
import { sheetScaleOrigins, withConfirmedSheetScale, type SheetScales } from "@/lib/takeoff/sheet-scale-retained";
import { scaleBook, type ZoneSheet } from "@/lib/takeoff/sheet-zones";
import { plural } from "@/lib/text/plural";
import { retainedContour, scaleExemptions } from "./preparation-scope";
import { mergeReadings, persistReadings, restoreReadings, type Inspection } from "./sheet-scale-readings";
import type { ScaleReading } from "./TakeoffCalibrationReferencePicker";
import { TakeoffScaleDialog } from "./TakeoffScaleDialog";
import { viewKey } from "./TakeoffViewReview";

export function describeSheetScales({ plans, calibration }: {
  plans: Source[];
  calibration?: TakeoffPreparation["conventions"]["calibration"];
}) {
  const reviews = plans.map((plan) => ({ plan, ...sheetScaleOrigins(plan, calibration) }));
  if (!reviews.length) return { value: "À confirmer", detail: "Sélectionnez les feuilles à mesurer pour en vérifier les échelles." };
  return {
    value: reviews.some((review) => review.pending) ? "Échelles des feuilles à confirmer" : "Échelles des feuilles",
    detail: <ul className="space-y-2">
        {reviews.map(({ plan, lines }) => (
          <li key={plan.document_id}>
            <span className="font-medium">{plan.document_name}</span>
            {lines.map((line) => <div key={line}>{line}</div>)}
          </li>
        ))}
      </ul>,
  };
}

const pageKey = (source: Source, page: number) => source.document_id + "/" + page;

function pageScope(source: Source, page: number, areas: readonly TakeoffPlanArea[]) {
  const local = areas.filter(area => area.page === page && retainedContour(source, area));
  const labels = local.filter(a => a.mode === "include").map(a => a.label);
  const included = labels.length ? "Zone " + labels.join(", ") : "Plan entier";
  const excluded = local.some(a => a.mode === "exclude");
  return { whole: !labels.length && !excluded, label: excluded ? included + " avec exclusions" : included };
}

type Props = {
  projectId: string;
  sources: Source[];
  retainedSources?: readonly Source[];
  areas?: readonly TakeoffPlanArea[];
  calibration?: BriefTakeoffCalibration;
  replacesCalibration?: (documentId: string, page: number) => boolean;
  target?: BriefTakeoffCalibrationTarget | null;
  onCalibrate?: (value: BriefTakeoffCalibration) => void;
  onWarning?: (message: string | null) => void;
  onMultipleScales?: (keys: string) => void;
  onApply(values: Map<string, SheetScales>): void;
  onRemoveZones: (documentId: string, page: number) => void;
  onRetainZones: (documentId: string, hash: string, sheet: ZoneSheet) => string | void;
};

export function BatchSheetScales(props: Props) {
  const user = useOptionalUserContext();
  const owner = user?.tenantId && user.profile?.id ? JSON.stringify([user.tenantId, user.profile.id, props.projectId]) : null;
  const key = JSON.stringify([owner, props.projectId, props.sources.map(s =>
    [s.document_id, s.source_version, s.content_hash, s.pages, s.page_count, s.sealed_page_count])]);
  return <ScaleRegister key={key} owner={owner} {...props} />;
}

function ScaleRegister({ owner, projectId, sources, retainedSources = sources, areas = [], calibration, replacesCalibration, target,
  onCalibrate, onApply, onRetainZones, onRemoveZones, onWarning, onMultipleScales }: Props & { owner: string | null }) {
  const [checking, setChecking] = useState<{ key: string; initial?: ScaleReading } | null>(null);
  const [readings, setReadings] = useState(() => restoreReadings(owner, sources));
  const [storageFailed, setStorageFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const plans = sources.filter(s => s.active && s.kind === "plan" && s.plan_scope !== "reference");
  const counted = (source: Source) => {
    const count = readings.get(source.document_id)?.count;
    return count ? { ...source, sealed_page_count: count } : source;
  };
  const retained = retainedSources.filter(s => s.active).map(counted);
  const measured = plans.map(counted).map(s => {
    const pages = new Set(measurementPages(s));
    if (!s.pages.length && !(s.sealed_page_count ?? s.page_count)) {
      for (const area of areas) if (retainedContour(s, area)) pages.add(area.page);
    }
    return { ...s, pages: [...pages].sort((a, b) => a - b) };
  }).filter(s => s.pages.length);
  const exemptions = scaleExemptions(retained, measured);
  const rows = measured.flatMap(source => {
    const id = source.document_id;
    const book = scaleBook(source);
    const saved = source.sheet_scales;
    const inspected = readings.get(id);
    return source.pages.map(page => {
      const info = inspected?.pages.get(page);
      const hash = info?.hash ?? source.content_hash;
      const stale = !!hash && [book?.sha256, source.content_hash].some(value => value && value !== hash);
      const frame = book?.sheets.find(s => s.page === page);
      const included = frame?.zones.filter(z => z.include).map(z => z.ratio) ?? [];
      const multiple = !!frame || drawingPurpose(source, page) === "mixte" || !!info?.multiple || (info?.candidates.length ?? 0) > 1;
      const calibrationHere = calibration?.documentId === id && calibration.page === page
        && (!hash || calibration.referenceLine.source_sha256 === hash) ? calibration : undefined;
      const confirmed = (!hash || saved?.sha256 === hash) && saved?.pages.find(p => p.page === page);
      const kept = calibrationHere ? checkBriefTakeoffScale(calibrationHere)?.denominator : confirmed && (!info?.denied || confirmed.basis === "confirmed") && confirmed.denominator;
      const value = kept || info?.denominator || info?.candidates[0];
      const accepted = !stale && (multiple ? !!frame : !!kept);
      const combined = frame?.reading === "combined";
      const label = stale ? "Version à vérifier" : combined ? "Repérage validé" : frame ? included.length
        ? [...new Set(included)].map(ratio).join(" - ") : "Aucune vue incluse"
        : multiple ? "Plusieurs échelles" : value ? ratio(value) : info ? "À saisir" : "-";
      return { key: pageKey(source, page), source, page, info, accepted, label, multiple, stale, calibrationHere, combined,
        views: combined ? "Vues complémentaires" : frame ? plural(included.length, "vue incluse", "vues incluses") : null };
    });
  });
  const open = rows.find(row => row.key === checking?.key);
  const staleScales = new Map<string, SheetScales>();
  for (const source of plans) {
    const hash = readings.get(source.document_id)?.hash ?? source.content_hash;
    if (hash && source.sheet_scales?.pages.length && source.sheet_scales.sha256 !== hash) {
      staleScales.set(source.document_id, { sha256: hash, pages: [] });
    }
  }
  const pending = rows.filter(row => !row.accepted);
  const automatic = pending.filter(row => !row.multiple && !row.stale && !row.info?.cached && row.info?.denominator);
  const unknown = plans.some(s => !s.pages.length && !s.page_count && !s.sealed_page_count && !readings.has(s.document_id));
  const byView = pending.filter(row => row.multiple).length;
  const simple = pending.length - byView;
  // Include restored readings: a PDF can have several scales even when its
  // inventory only identifies a single plan type.
  const attention = rows.filter(row => row.stale || staleScales.has(row.source.document_id) || (row.multiple && !row.accepted));
  const multipleKeys = JSON.stringify(attention.filter(row => row.info?.multiple || (row.info?.candidates.length ?? 0) > 1)
    .map(row => viewKey(row.source, row.page)));
  useEffect(() => { onMultipleScales?.(multipleKeys); }, [onMultipleScales, multipleKeys]);
  const first = attention[0];
  const warning = first ? `${first.source.document_name} - p. ${first.page} - ${first.stale || staleScales.has(first.source.document_id)
    ? "Version de l'échelle à vérifier" : "Plusieurs échelles, vues à délimiter"}` +
    (attention.length > 1 ? ` - ${plural(attention.length - 1, "autre page à vérifier", "autres pages à vérifier")}` : "") : null;
  useEffect(() => { onWarning?.(warning); }, [onWarning, warning]);
  const summary = [
    retained.length ? plural(retained.length, "document retenu", "documents retenus") : "Aucun document retenu",
    simple ? plural(simple, "échelle à vérifier", "échelles à vérifier") : null,
    byView ? plural(byView, "feuille à cadrer", "feuilles à cadrer") : null,
    !unknown && !pending.length && rows.length ? rows.some(row => row.combined) ? "Toutes les feuilles sont prêtes" : "Échelles vérifiées" : null,
  ].filter(Boolean).join(" - ");

  function remember(source: Source, next: Inspection) {
    const id = source.document_id;
    const combined = mergeReadings(readings.get(id), next);
    if (!persistReadings(owner, source, combined)) setStorageFailed(true);
    setReadings(current => new Map(current).set(id, combined));
  }

  async function inspect() {
    setBusy(true);
    setMessage("");
    setStorageFailed(false);
    let total = 0, failed = false;
    try {
      for (const source of plans) {
        const documentId = source.document_id;
        try {
          const { url } = unwrapTakeoffActionResult(await getTakeoffPreparationSourcePreviewAction({ projectId, documentId }));
          const task = await openPlanPdf(url);
          try {
            const doc = await task.promise;
            if ((total += source.pages.length || doc.numPages) > 2000) {
              setMessage("Sélectionnez au plus 2 000 feuilles par revue.");
              break;
            }
            const hash = await planFingerprint(doc);
            const pages = new Map<number, ScaleReading>();
            for (const number of measurementPages({ ...source, sealed_page_count: doc.numPages })) {
              try {
                const sheet = await doc.getPage(number);
                try {
                  const { denominator, multiple, candidates, denied } = await inspectPlanPage(sheet, task);
                  pages.set(number, { hash, pageCount: doc.numPages, denominator, multiple, candidates, denied });
                } finally { sheet.cleanup(); }
              } catch { failed = true; }
            }
            remember(source, { hash, count: doc.numPages, pages });
          } finally { await task.destroy(); }
        } catch { failed = true; }
      }
      if (failed) setMessage("Lecture partielle. Les lectures précédentes des feuilles illisibles ont été conservées si le PDF est identique.");
    } finally { setBusy(false); }
  }

  function retainAutomatic() {
    const values = new Map<string, SheetScales>();
    for (const { source, page, info } of automatic) {
      if (!info?.denominator) continue;
      const group = withConfirmedSheetScale(values.get(source.document_id) ?? source.sheet_scales,
        { page, denominator: info.denominator, sha256: info.hash });
      group.pages.find(row => row.page === page)!.basis = "cartouche_format";
      values.set(source.document_id, group);
    }
    if (values.size) onApply(values);
  }

  const canCalibrate = open && target?.documentId === open.source.document_id && target.page === open.page
    && (!target.requireSinglePagePdf || (open.source.sealed_page_count ?? open.source.page_count ?? 1) === 1);
  return <section className="takeoff-prep-scale-block" aria-label="Échelles des plans">
    <div className="takeoff-prep-scale-head">
      <div><h4 className="text-sm font-semibold">Échelles des plans</h4>
        <p role="status" className="takeoff-prep-note">{summary}</p></div>
      {!!plans.length && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={inspect}>
        {busy ? "Lecture…" : readings.size && !unknown && rows.every(row => row.info || row.accepted) ? "Relire" : "Lire les échelles"}
      </Button>}
    </div>
    {unknown && <p className="takeoff-prep-note">Nombre de pages à confirmer à la lecture.</p>}
    {storageFailed && <p role="alert" className="text-sm text-warning">Le navigateur n&apos;a pas pu mémoriser toutes les lectures. Vérifiez les échelles avant de quitter cette page.</p>}
    {message && <p role="alert" className="text-sm text-warning">{message}</p>}
    <ul className="takeoff-scale-list">
      {rows.map(({ key, source, page, label, info, accepted, views }) => {
        const scope = pageScope(source, page, areas);
        const Icon = scope.whole ? MapIcon : Scan;
        const action = accepted ? "Retenue" : "Vérifier";
        return <li key={key}>
          <Icon className="takeoff-scale-icon" aria-hidden="true" />
          <div className="min-w-0 wrap-anywhere"><strong className="font-medium">{source.document_name}</strong>
            <p className="takeoff-prep-note">{["Page " + page, scope.label, views].filter(Boolean).join(" - ")}</p></div>
          <span className="takeoff-scale-value">{label}</span>
          <Button type="button" size="sm" variant={accepted ? "ghost" : "outline"}
            className={accepted ? "text-success" : "text-primary"} disabled={busy}
            aria-label={action + " - " + source.document_name + " - page " + page}
            onClick={() => setChecking({ key, initial: info })}>
            {accepted ? <Check aria-hidden="true" /> : <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />}
            {action}<ArrowUpRight aria-hidden="true" />
          </Button>
        </li>;
      })}
      {exemptions.map(item => <li key={"ref-" + item.id}>
        <BookOpen className="takeoff-scale-icon" aria-hidden="true" />
        <div className="min-w-0 wrap-anywhere"><strong className="font-medium">{item.name}</strong>
          <p className="takeoff-prep-note">{item.reason}</p></div>
        <span className="takeoff-prep-note takeoff-scale-reference">Sans échelle requise</span>
      </li>)}
    </ul>
    {staleScales.size > 0 && <div className="flex flex-wrap items-center gap-2 text-sm text-warning">
      Le fichier a changé. Vérifiez les nouvelles échelles ou retirez les anciennes.
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onApply(staleScales)}>
        Retirer les échelles périmées
      </Button>
    </div>}
    {automatic.length > 1 && <Button type="button" size="sm" className="justify-self-start" variant="outline"
      disabled={busy} onClick={retainAutomatic}>Retenir les {automatic.length} échelles concordantes</Button>}
    {open && <TakeoffScaleDialog projectId={projectId} source={open.source} initial={checking?.initial}
      areas={areas.filter(area => area.page === open.page && retainedContour(open.source, area))}
      target={{ documentId: open.source.document_id, name: open.source.document_name, page: open.page,
        requireSinglePagePdf: !!canCalibrate && !!target?.requireSinglePagePdf }}
      calibration={open.calibrationHere} onApply={canCalibrate ? onCalibrate : undefined}
      replacesCalibration={replacesCalibration?.(open.source.document_id, open.page)}
      onInspect={reading => remember(open.source, { hash: reading.hash, count: reading.pageCount,
        pages: new Map([[open.page, reading]]) })}
      onRetain={value => onApply(new Map([[value.documentId, withConfirmedSheetScale(open.source.sheet_scales, value)]]))}
      onRemoveZones={() => onRemoveZones(open.source.document_id, open.page)}
      onRetainZones={(hash, sheet) => onRetainZones(open.source.document_id, hash, sheet)}
      close={() => setChecking(null)} />}
  </section>;
}
