"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, EyeOff, Maximize2, Minus, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { pagePosition, usePageStatus } from "@/components/shell/page-status";
import { COUNT_MARKS_PANEL_ID } from "@/components/takeoff/count-marks/countMarksContext";
import { useHandAnalysisPlans, useOpenHandAnalysis } from "@/components/takeoff/HandAnalysisOpenControl";
import { ItemDetailPlanFrame, ItemDetailPlanMessage, ItemDetailPlanPages, useItemDetailPlan, type ItemDetailPageFrame,
  type ItemDetailPlanResolution } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { PlanOutline, PlanRectangle, planRectangle } from "@/components/takeoff/item-detail/PlanRectangle";
import { useWorkspaceFreeArea } from "@/components/takeoff/workshop/useWorkspaceFreeArea";
import { Button, buttonVariants } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Spinner } from "@/components/ui/spinner";
import { useWorkspacePanel, useWorkspacePanelState, Workspace, WorkspaceCanvasBar, WorkspaceCanvasBarButton, workspaceContent, WorkspaceNote,
  WorkspacePanel, WorkspaceStrip, WorkspaceToolAction, WorkspaceToolbar, WorkspaceToolbarSeparator, WorkspaceToolButton } from "@/components/workspace";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import { euroInputFromCents } from "@/lib/money";
import { exampleKey, OBJECT_READING_REFUSALS } from "@/lib/takeoff/object-reading/contracts";
import { objectSheetHref } from "@/lib/takeoff/object-reading/href";
import { againEuroCents, kindSigns, paidEuroCents, readingProgress, type AskedAgain, type WayOut } from "@/lib/takeoff/object-reading/screen";
import type { ObjectSheet } from "@/lib/takeoff/object-reading/sheet";
import { itemDetailHref } from "@/lib/takeoff/item-detail-address";
import type { CountMarkPoint } from "@/lib/takeoff/count-marks-view";
import { PLAN_BRING } from "@/lib/takeoff/plan-bring";
import { attestedTakeoffPlanHref } from "@/lib/takeoff/review-href";
import type { Box } from "@/lib/takeoff/vectors/geometry";
import { cutPicture } from "./cutPicture";
import { ObjectBookPanel } from "./ObjectBookPanel";
import { ObjectKindEditor } from "./ObjectKindEditor";
import { ObjectLaunchPanel } from "./ObjectLaunchPanel";
import { ObjectMasks, ObjectPoints, ObjectZones } from "./ObjectPlanLayer";
import { ObjectRefusal } from "./ObjectRefusal";
import { ObjectResultPanel } from "./ObjectResultPanel";
import { useCountedPostes } from "./PostePicker";
import { SheetScaleForm, type Dimension } from "./SheetScaleForm";
import { useExamplePictures, useObjectBook, type ObjectKindDraft } from "./useObjectBook";
import { readCeiling, useObjectLaunch } from "./useObjectLaunch";
import { useObjectReading } from "./useObjectReading";

const TITLE = "Compter les objets";
const FOOT = "min-w-0 flex-1 shrink px-2 pointer-coarse:min-h-11", ASIDE = "px-4 pointer-coarse:min-h-11";
type Drawing = "mask" | "scale" | { exampleOf: string };
/** What the panel shows, one of them at a time. A price is asked over the reading then known, for a new one or for what it is asked again. */
type Step = { at: "book" | "result" } | { at: "price"; over: string | null; again: AskedAgain | null } | { at: "kind"; key: string };

/** « Compter les objets » on a sheet: the plan, and one panel that goes from the book to the price, the reading and what it found. */
export function ObjectReadingScreen({ projectId, sheet, page: first }: { projectId: string; sheet: ObjectSheet; page: number }) {
  const [page, setPage] = useState(first);
  const trail = [{ label: "Affaires", href: "/dashboard/affaires" }, { label: sheet.projectName, href: `/dashboard/affaires/${projectId}` },
    { label: "Métrés", href: `/dashboard/affaires/${projectId}/takeoff` }, { label: TITLE }];
  usePageStatus({ trail, sheet: sheet.name, page: sheet.pageCount === 1 ? null : pagePosition(page, sheet.pageCount) });
  const turn = (next: number) => {
    setPage(next);
    window.history.replaceState(null, "", objectSheetHref(projectId, sheet.planFileId, next));
  };
  return (
    <div className="flex h-full min-h-0 flex-col" data-layout="workbench" data-typography-workshop="">
      <h1 className="sr-only">{TITLE}</h1>
      {sheet.plan ? <CountedSheet projectId={projectId} sheet={sheet} plan={sheet.plan} page={page} trail={trail} onPage={turn} />
        : <UnopenedSheet projectId={projectId} planFileId={sheet.planFileId} trail={trail} />}
    </div>
  );
}

/** A plan nothing measured yet: no bytes were recorded, so nothing can be sent. Opened from here, it is counted at once. */
function UnopenedSheet({ projectId, planFileId, trail }: { projectId: string; planFileId: string; trail: Parameters<typeof Breadcrumbs>[0]["items"] }) {
  const router = useRouter();
  const { plans, reading } = useHandAnalysisPlans(projectId), plan = plans.find((entry) => entry.plan_file_id === planFileId);
  const opening = useOpenHandAnalysis(projectId, () => router.refresh());
  return (
    <div className="flex h-full flex-col p-6">
      <div className="lg:hidden"><Breadcrumbs items={trail} /></div>
      <div className="grid flex-1 place-content-center justify-items-center gap-2 text-center">
        {reading ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden="true" />Ouverture…</p>
          : plan?.state === "open" ? (
            <>
              <Button size="lg" className="pointer-coarse:min-h-11" loading={opening.busy} onClick={() => void opening.open(plan)}>Ouvrir ce plan</Button>
              <p className="text-sm text-muted-foreground">Gratuit.</p>
              {opening.error ? <p role="alert" className="text-sm text-danger">{opening.error}</p> : null}
            </>
          ) : (
            <>
              <p className="max-w-prose text-sm">{plan?.reason ?? OBJECT_READING_REFUSALS.TAKEOFF_OBJECTS_PLAN_UNKNOWN}</p>
              <Link href={affaireTakeoffZoneHref(projectId, { openOptions: true })} className={buttonVariants({ size: "lg", className: "pointer-coarse:min-h-11" })}>Paramètres du métré</Link>
            </>
          )}
      </div>
    </div>
  );
}

function CountedSheet({ projectId, sheet, plan: recorded, page, trail, onPage }: {
  projectId: string; sheet: ObjectSheet; plan: NonNullable<ObjectSheet["plan"]>; page: number;
  trail: Parameters<typeof Breadcrumbs>[0]["items"]; onPage: (page: number) => void;
}) {
  const { planFileId, canWrite } = sheet, { sha256, jobId } = recorded;
  const readOnly = !canWrite;
  const [asked, setAsked] = useState<Step | null>(null);
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [dimension, setDimension] = useState<Dimension | null>(null);
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  /** The kind just framed or added, and the zone brought into view. */
  const [lit, setLit] = useState<string | null>(null);
  const [looked, setLooked] = useState<number | null>(null);
  const [narrow, setNarrow] = useState(false);
  const panel = useWorkspacePanelState(true), control = useWorkspacePanel(panel);
  const stopDrawing = () => { setDrawing(null); panel.set(true); };

  const following = useObjectReading(projectId, sha256, page), { reading } = following;
  // What could not be kept is said in the panel, which may be folded while one draws: nothing more is drawn over it.
  const book = useObjectBook(projectId, { saved: () => void following.follow(), failed: () => { if (drawing) stopDrawing(); } });
  const pictures = useExamplePictures(projectId, book.book);
  const postes = useCountedPostes(projectId);
  const launch = useObjectLaunch(projectId, { planFileId, page }, { settle: book.settle, follow: following.follow });

  const kind = asked?.at === "kind" ? book.book?.kinds.find(({ key }) => key === asked.key) : undefined;
  // Another reading of the sheet, or this one under way again, takes the place of the price asked before it was known.
  const passed = asked?.at === "price" && (asked.over !== (reading?.id ?? null) || reading?.state === "reading");
  const step: Step = asked?.at === "price" && !passed || kind || asked?.at === "book" ? asked! : { at: reading ? "result" : "book" };
  const running = reading?.state === "reading" || reading?.state === "interrupted";

  const [freeArea, insets] = useWorkspaceFreeArea();
  const resolution = useMemo<ItemDetailPlanResolution>(() => ({ state: "ready", view: {
    plan: { key: recorded.key, name: sheet.name, planFileId, generation: null, contentSha256: sha256, pageCount: sheet.pageCount, pagesRead: [] },
    reading: null, document: { kind: "attested", href: attestedTakeoffPlanHref(jobId, planFileId) } } }), [jobId, planFileId, recorded.key, sha256, sheet.name, sheet.pageCount]);
  const shownPage = useRef(page);
  const turn = (next: number) => {
    shownPage.current = next;
    setAsked(null); setDrawing(null); setDimension(null); setChosen(undefined); setLooked(null);
    launch.leave();
    onPage(next);
  };
  const plan = useItemDetailPlan({ resolution, page, pagesOfInterest: [], onPage: turn, insets, emptyMessage: "", attestedJobId: jobId });

  // The list is found again where it was left; any other step starts from its top.
  const body = useRef<HTMLDivElement>(null), listAt = useRef(0);
  const go = (next: Step) => {
    if (step.at === "book") listAt.current = body.current?.parentElement?.scrollTop ?? 0;
    setAsked(next); setDrawing(null); setDimension(null); setLooked(null);
    launch.leave();
  };
  useLayoutEffect(() => {
    if (body.current?.parentElement) body.current.parentElement.scrollTop = step.at === "book" ? listAt.current : 0;
  }, [step.at]);
  // What had the focus may be gone with the step, or with what was drawn.
  const opened = useRef(false), isDrawing = drawing !== null;
  useEffect(() => {
    if (!opened.current) { opened.current = true; return; }
    if (!isDrawing && (document.activeElement === null || document.activeElement === document.body)) body.current?.focus({ preventScroll: true });
  }, [isDrawing, step.at]);

  const askPrice = (again: AskedAgain | null) => void launch.price(again && reading ? reading.id : undefined);
  const price = (again: AskedAgain | null = null) => { go({ at: "price", over: reading?.id ?? null, again }); askPrice(again); };
  // A price is that of the book it was asked with: once a place is masked, it is another one, asked as soon as nothing more is drawn nor held back.
  const outdated = step.at === "price" && launch.preview !== null && (book.unsaved || book.book?.revision !== launch.preview.bookRevision), shown = outdated ? null : launch.preview;
  const waits = launch.busy === "launch" || following.sent !== null, repriced = outdated && !isDrawing && !waits && !book.failure;
  const reprice = useEffectEvent(() => { if (step.at === "price") price(step.again); });
  useEffect(() => { if (repriced) reprice(); }, [repriced]);
  const draw = (what: Drawing) => { plan.pageFrame?.hold?.(); setDrawing(what); if (narrow) panel.set(false); };

  const changeKind = (key: string, over: (kind: ObjectKindDraft) => Partial<ObjectKindDraft>) =>
    book.change((now) => ({ ...now, kinds: now.kinds.map((entry) => (entry.key === key ? { ...entry, ...over(entry) } : entry)) }));
  const exampleOf = drawing !== null && typeof drawing === "object" ? book.book?.kinds.find(({ key }) => key === drawing.exampleOf) : undefined;
  function drawn(box: Box, from: CountMarkPoint, to: CountMarkPoint) {
    if (drawing === "scale") { setDimension({ from, to }); return stopDrawing(); }
    if (box.x1 <= box.x0 || box.y1 <= box.y0) return;
    const place = { sha256, page, box: [box.x0, box.y0, box.x1, box.y1] as [number, number, number, number] };
    if (drawing === "mask") return book.change((now) => ({ ...now, masks: [...now.masks, place] }));
    if (!exampleOf) return;
    const example = { planFileId, ...place, sentence: exampleOf.label }, picture = cutPicture(plan.frame.current, box);
    if (picture) pictures.keep(example, picture);
    changeKind(exampleOf.key, ({ examples }) => ({ examples: [...examples, example] }));
    if (step.at === "book") setLit(exampleOf.key);
    stopDrawing();
  }

  // What the plan's letters stand for: the kinds of the reading shown, else those of the book.
  const signs = useMemo(() => kindSigns(reading?.kinds ?? book.book?.kinds ?? []), [book.book?.kinds, reading?.kinds]);
  const masks = (book.book?.masks ?? []).filter((mask) => mask.sha256 === sha256 && mask.page === page);
  const choose = (key: string | null) => { setChosen(key); setLooked(null); };

  function layer(frame: ItemDetailPageFrame) {
    return (
      <div className="pointer-events-none absolute inset-0">
        <ObjectMasks masks={masks} onRemove={readOnly || drawing !== "mask" ? undefined : (gone) => book.change((now) => ({ ...now, masks: now.masks.filter(({ box }) => box !== gone.box) }))} />
        {step.at === "kind" ? kind?.examples.map((example) => (example.sha256 === sha256 && example.page === page
          ? <PlanOutline key={exampleKey(example)} box={{ x0: example.box[0], y0: example.box[1], x1: example.box[2], y1: example.box[3] }} /> : null)) : null}
        {step.at === "price" && !step.again && shown ? <ObjectZones tiles={shown.tiles.filter(({ state }) => state === "blank")} /> : null}
        {(step.at === "result" || step.at === "price" && step.again) && reading ? (
          <>
            <ObjectZones tiles={reading.tiles.filter(({ state }) => state !== "blank")} shown={looked} />
            <ObjectPoints objects={reading.objects} signs={signs} chosen={chosen ?? null} onChoose={(key) => { choose(key); panel.set(true); }} />
          </>
        ) : null}
        {dimension ? <PlanOutline box={planRectangle(dimension.from, dimension.to)} /> : null}
        {drawing ? (
          <div className="pointer-events-auto absolute inset-0">
            <PlanRectangle key={drawing === "mask" ? `mask-${masks.length}` : drawing === "scale" ? drawing : drawing.exampleOf} frame={frame} exclusion={drawing === "mask"}
              label={drawing === "mask" ? "Zone à masquer" : drawing === "scale" ? "Cote du plan" : `Exemple de ${exampleOf?.label ?? ""}`} onAdd={drawn} onCancel={stopDrawing} />
          </div>
        ) : null}
        {drawing && frame.overlay ? createPortal(
          <div className="pointer-events-auto">
            <WorkspaceCanvasBar label={drawing === "mask" ? "Masquer une zone" : drawing === "scale" ? "Indiquer l’échelle" : "Encadrer un exemple"} area={frame.free}
              status={drawing === "mask" ? "Encadrez ce qui ne doit pas partir : cartouche, légende, noms." : drawing === "scale" ? "Glissez d’un bout à l’autre d’une cote." : `Zoomez, puis encadrez un seul objet : ${exampleOf?.label ?? ""}.`}>
              <WorkspaceCanvasBarButton onClick={stopDrawing}>{drawing === "mask" ? "Terminé" : "Annuler"}</WorkspaceCanvasBarButton>
            </WorkspaceCanvasBar>
          </div>, frame.overlay) : null}
      </div>
    );
  }

  const at = { planKey: recorded.key, jobId, page };
  const posteHref = (itemId: string) => itemDetailHref(projectId, { itemId, ...at, source: null, answerId: null, observationId: null, versionId: null }) + `#${COUNT_MARKS_PANEL_ID}`;
  /** `again`: what was refused of a reading already there, whose new price is asked for that same command. */
  const refusal = (error: unknown, retry: () => void, again: AskedAgain | null = null) => (error ? <ObjectRefusal error={error} onWay={(to: Exclude<WayOut, "key" | "reopen">) => {
    if (to === "retry") return retry();
    if (to === "price") return price(again);
    if (to === "anew") return price();
    if (to === "scale" || to === "mask") return draw(to);
    if (to === "follow") { void following.follow(); return go({ at: "result" }); }
    go({ at: "book" });
    if (to === "reload_book") { void book.reload(); pictures.redraw(); }
  }} /> : null);

  // The most it may cost: of a launch, or of a reading already there for what is left of it.
  const again = step.at === "price" ? step.again : null, paid = again && reading ? paidEuroCents(reading) : null;
  const cost = shown && (again && reading ? againEuroCents(reading, again, shown) : shown);
  const ceiling = cost && shown ? readCeiling(launch.typed, cost.ceilingEuroCents, (paid ?? 0) + 1, shown.maxCeilingEuroCents) : null;
  async function send() {
    if (step.at !== "price" || !shown || !ceiling?.cents) return;
    setChosen(undefined);
    if (!again) return launch.launch(ceiling.cents, step.over);
    const done = await following.command({ ...again, payment: { expectedConnectionId: shown.connectionId, ceilingEuroCents: ceiling.cents } }, book.settle);
    if (done) setAsked((now) => (now === step ? null : now));
  }
  /** What was masked meanwhile is saved first. At its ceiling, or with a key refused, a reading goes on only once a new price is confirmed. */
  const askAgain = (what: AskedAgain) => (reading?.stopReason === "BUDGET_EXHAUSTED" || reading?.stopReason === "KEY_REFUSED" ? price(what) : void following.command({ ...what, payment: null }, book.settle));

  const progress = reading ? readingProgress(reading) : null;
  function showUnread() {
    const zones = progress?.unread ?? [], next = zones[(zones.findIndex(({ tile }) => tile === looked) + 1) % zones.length];
    if (!next) return;
    const [x0, y0, x1, y1] = next.frame;
    setLooked(next.tile);
    plan.pageFrame?.bring({ x0, y0, x1, y1 }, { share: PLAN_BRING.zoneShare });
  }

  const counted = book.book?.kinds.filter(({ enabled }) => enabled) ?? [], bare = counted.filter(({ examples }) => examples.length === 0).length;
  const linking = book.unsaved && !book.failure ? reading?.kinds.find(({ key, itemId }) => book.book?.kinds.some((entry) => entry.key === key && entry.itemId !== null && entry.itemId !== itemId))?.key : undefined;
  const opening = !book.book && !book.unread || following.opening;
  const most = ceiling?.cents ? `, ${euroInputFromCents(ceiling.cents)} € au plus` : "";
  const stop = <Button key="stop" size="lg" variant={running && reading.state === "interrupted" && reading.mine ? "ghost" : "outline"} className={reading?.state === "interrupted" && reading.mine ? ASIDE : FOOT}
    loading={following.sent === "stop"} onClick={() => void following.command({ action: "stop" })}>Arrêter</Button>;
  const back = () => go({ at: again ? "result" : "book" });
  // What the book holds back comes first: its « Réessayer » is then the one black button.
  const bookFailure = book.failure ?? book.unread;
  const footer = opening || drawing || readOnly ? null : step.at === "price" ? (
    <>
      {/* The amount needs the room; without one, the way back says its name. */}
      {(launch.refusal ?? bookFailure) && !ceiling ? <Button variant="outline" size="lg" className={FOOT} disabled={waits} onClick={back}>Retour</Button>
        : <IconButton label="Retour" size="icon-lg" className="pointer-coarse:size-11" icon={<ArrowLeft aria-hidden="true" />} disabled={waits} onClick={back} />}
      {ceiling ? <Button size="lg" className={FOOT} disabled={ceiling.cents === null} loading={waits} onClick={() => void send()}>{again === null ? "Lancer" : again.action === "resume" ? "Reprendre" : "Relire"}{most}</Button> : null}
    </>
  ) : step.at === "kind" ? <Button size="lg" variant={kind?.examples.length ? "primary" : "outline"} className={FOOT} onClick={() => go({ at: "book" })}>Terminé</Button>
    : step.at === "book" ? running || !book.book ? null : (
      // Without a picture, showing one comes first.
      <Button size="lg" variant={counted.length > bare && !bookFailure ? "primary" : "outline"} className={FOOT} disabled={counted.length === 0} onClick={() => price()}>{reading ? "Relire la feuille" : "Lire la feuille"}</Button>
    ) : !reading || !progress ? null : reading.state === "reading" ? stop : running || reading.state === "stopped" && progress.done < progress.total && reading.mine ? (
      <>
        {running ? stop : null}
        {!reading.mine ? null : (
          <Button size="lg" variant={bookFailure || reading.stopReason === "KEY_REFUSED" || reading.stopReason === "BUDGET_EXHAUSTED" ? "outline" : "primary"} className={FOOT} loading={following.sent === "resume"}
            onClick={() => askAgain({ action: "resume" })}>{reading.stopReason === "BUDGET_EXHAUSTED" ? "Relever le plafond" : "Reprendre"}</Button>
        )}
      </>
    ) : reading.nothing ? <Button size="lg" className={FOOT} onClick={() => go({ at: "book" })}>Voir le carnet</Button> : null;

  const launchFailure = step.at === "price" && !dimension ? launch.refusal : null;
  const refused = following.refused?.action === "resume" || following.refused?.action === "reread" ? following.refused : null;
  const title = step.at === "kind" ? kind?.label ?? "" : step.at === "price" ? "Prix" : step.at === "result" ? reading?.state === "reading" ? "Lecture" : "Résultat" : "Carnet";
  return (
    <Workspace canvasLabel="Plan" className="min-h-0 flex-1" sizesKey="compter-objets" onNarrowChange={setNarrow}
      top={narrow ? <WorkspaceStrip><Breadcrumbs items={[trail[2], { label: sheet.name }]} /></WorkspaceStrip> : null}
      topEnd={(plan.pageCount ?? 1) > 1 ? <WorkspaceStrip><ItemDetailPlanPages plan={plan} /></WorkspaceStrip> : null}
      notice={plan.message ? <WorkspaceNote tone="warning"><ItemDetailPlanMessage plan={plan} /></WorkspaceNote> : null}
      canvas={<div ref={freeArea} className="h-full"><ItemDetailPlanFrame plan={plan} className="h-full" layer={layer} /></div>}
      bottom={
        <WorkspaceToolbar label="Outils du plan">
          <WorkspaceToolButton label="Zoom arrière" icon={<Minus />} onClick={plan.zoomOut} />
          <WorkspaceToolButton label="Zoom avant" icon={<Plus />} onClick={plan.zoomIn} />
          <WorkspaceToolButton label="Ajuster" icon={plan.rendering ? <Spinner aria-label="Rendu du plan" className="size-4" /> : <Maximize2 />} onClick={plan.fit} />
          {readOnly || !book.book || drawing !== "mask" && (step.at === "price" ? again !== null || waits : step.at !== "book" || reading?.state === "reading") ? null : (
            <>
              <WorkspaceToolbarSeparator />
              <WorkspaceToolAction icon={<EyeOff aria-hidden="true" />} pressed={drawing === "mask"} onClick={() => (drawing === "mask" ? stopDrawing() : draw("mask"))}>Masquer une zone</WorkspaceToolAction>
            </>
          )}
        </WorkspaceToolbar>
      }
      end={
        <WorkspacePanel title={title} control={control} bodyClassName={workspaceContent.body} footer={footer}
          actions={!opening && reading && (step.at === "book" || step.at === "result") ? (
            <Button variant="ghost" size="sm" className="pointer-coarse:min-h-11" onClick={() => go({ at: step.at === "book" ? "result" : "book" })}>{step.at === "book" ? "Résultat" : "Carnet"}</Button>
          ) : undefined}>
          <div ref={body} tabIndex={-1} className="flex min-w-0 flex-col gap-4 outline-none">
            <p role="status" className="sr-only">{!reading ? "" : reading.state === "reading" ? "Lecture en cours." : reading.state === "done" ? `Lecture terminée : ${reading.objects.length} objets.` : ""}</p>
            {bookFailure === launchFailure || bookFailure === following.refusal ? null : refusal(bookFailure, book.unread ? () => void book.reload() : book.retry)}
            {book.refused ? <p role="alert" className="text-sm text-danger">{book.refused}</p> : null}
            {refusal(following.refusal, () => void following.retry(), refused)}
            {dimension && plan.pageFrame ? <SheetScaleForm projectId={projectId} plan={{ logicalId: recorded.key, planFileId, contentSha256: sha256 }} page={page} frame={plan.pageFrame}
              dimension={dimension} onPosed={() => { if (shownPage.current === page) price(); }} /> : refusal(launchFailure, () => (launch.preview ? void send() : askPrice(again)), again)}
            {opening ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden="true" />Ouverture…</p>
              : step.at === "price" ? shown && cost && ceiling ? (
                <ObjectLaunchPanel preview={shown} estimateEuroCents={cost.estimateEuroCents} paid={paid} ceiling={ceiling} bare={bare} disabled={waits} onType={launch.type} onBook={() => go({ at: "book" })} />
              ) : launch.busy === "price" ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden="true" />Calcul du prix…</p> : outdated && isDrawing ? <p className="text-sm text-muted-foreground">Le prix sera recalculé.</p> : null
                : step.at === "kind" && kind ? (
                  <ObjectKindEditor key={kind.key} projectId={projectId} jobId={jobId} kind={kind} postes={postes} picture={pictures.of} readOnly={readOnly}
                    onChange={(over) => changeKind(kind.key, over)} onFrame={() => draw({ exampleOf: kind.key })}
                    onRemove={() => { book.change((now) => ({ ...now, kinds: now.kinds.filter(({ key }) => key !== kind.key) })); go({ at: "book" }); }} />
                ) : step.at === "result" && reading ? (
                  <ObjectResultPanel projectId={projectId} jobId={jobId} status={reading} signs={signs} chosen={chosen} postes={postes} readOnly={readOnly}
                    busy={linking ? { linking } : following.sent === "publish" || following.sent === "reread" ? following.sent : null}
                    posteHref={posteHref} onChoose={choose} onLink={(key, itemId) => changeKind(key, () => ({ itemId }))} onUnread={showUnread}
                    onReread={(tiles) => askAgain({ action: "reread", tiles })} onPropose={(key, over) => void following.command({ action: "publish", again: over ? [key] : [] })} />
                ) : book.book ? (
                  <ObjectBookPanel book={book.book} posteLabel={postes.label} picture={pictures.of} readOnly={readOnly} lit={lit} onLit={setLit} onChange={book.change}
                    onOpen={(key) => go({ at: "kind", key })} onFrame={(key) => draw({ exampleOf: key })} />
                ) : null}
          </div>
        </WorkspacePanel>
      } />
  );
}
