"use client";

import { Palette } from "lucide-react";
import {
  useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent,
} from "react";

import { useHandMeasures, type HandMeasurePrefill } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { formatHandFigure, formatHandQuantity, quantityInUnit } from "@/lib/takeoff/plan-traces/hand-measures";
import {
  EMPTY_SHARED_BANDS, exclusionZones, joinNames, noteWithBandSentence, segmentsShareInBands, sharedBandSheetKey, zonesCrossedBySegments,
  type SharedBandsState,
} from "@/lib/takeoff/shared-bands/bands";
import { readSharedBands, subscribeSharedBands } from "@/lib/takeoff/shared-bands/store";
import { PLAN_POINTER_SLOP, planPointer, sheetPointIn } from "@/lib/takeoff/plan-pointer-arbitration";
import { isAirNetwork, NETWORKS, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { networkChoiceLabel, USER_CORRESPONDENCE_LIMITS, USER_CORRESPONDENCE_NETWORKS } from "@/lib/takeoff/vectors/user-correspondence";
import {
  DISMISSED_PEN,
  userCorrespondenceAnswerSchema,
  userCorrespondenceListSchema,
  userCorrespondenceNote,
  type UserCorrespondenceCommand,
  type UserCorrespondencePreviewView,
  type UserCorrespondenceRow,
} from "@/lib/takeoff/vectors/user-correspondence-contracts";
import { networksNamedAnywhere } from "@/lib/takeoff/vectors/vocabulary";
import { cn } from "@/lib/utils";

import { vectorReading } from "./ItemDetailPlanAim";
import type { ItemDetailPageFrame } from "./ItemDetailPlanPane";

/**
 * « Couleur du réseau » in the « Poste » window: on a page whose legend cannot be read and whose pipes carry no label,
 * the member says which network a pen draws (« ce bleu est l’EF ») and sees the length the vector reading then measures
 * on the page before anything is kept (user-correspondence.ts):
 * 1. « Toucher une couleur » arms the plan: the next tap on a stroke picks its pen (a drag still moves the plan);
 * 2. the server reads the page again with that pen as the network chosen, and the network's runs are drawn on the plan
 *    with their length; nothing is kept yet;
 * 3. « Retenir … pour ce poste » keeps the correspondence (the server reads the same length again, else refuses) and
 *    opens the poste's entry prefilled (« Calcul documenté », this plan, a note that says a member made the
 *    correspondence), which the member confirms, changes or cancels: the length reaches the estimate only through it;
 *    « Annuler » keeps nothing.
 * The plan page's kept correspondences of the network chosen (the poste's own to start with) are listed with who said them
 * (« vous » or « un membre ») and « Retirer »: the page's other answers are the « Questions » of its review. A
 * correspondence touches its plan page only: the job's stored reading and other pages are left as they are. On a sheet
 * that does not count a shared band the runs cross, the entry opens at the length less their share inside it, its note
 * saying what was left out (as « Retenir cette longueur »).
 */

export type ColorNetworkTarget = {
  viewer: string;
  /** The poste: a preview or a save asked for one poste never opens another's entry. */
  itemId: string;
  projectId: string;
  jobId: string;
  planFileId: string;
  /** The plan's content, for the shared bands of its sheets; none: no band applies. */
  planContentSha256: string | null;
  /** The reading measured the poste already: the panel shows only while the page shown keeps correspondences, to withdraw them. */
  keptOnly: boolean;
  /** The poste's unit, a metric length (the tool is offered only there). */
  unit: string;
  /** The poste's words, whose one network preselects the choice. */
  designation: string;
};

type Preview = { page: number; pageId: string; result: UserCorrespondencePreviewView };
type State = { kind: "idle" } | { kind: "picking" } | { kind: "reading"; page: number }
  | { kind: "preview"; preview: Preview; saving?: boolean }
  /** A refusal; after a tap the plan stays armed for another tap. */
  | { kind: "refused"; message: string; armed: boolean };
/** Whether the plan's next tap picks a pen. */
const isArmed = (state: State) => state.kind === "picking" || (state.kind === "refused" && state.armed);
type Kept = { page: number; pageId: string; rows: UserCorrespondenceRow[] };

export const COLOR_NETWORK_SENTENCES = {
  how: "La lecture mesure les traits de la couleur touchée.",
  pick: "Touchez un trait de la couleur du réseau sur le plan.",
  noPage: "Cette page n'a pas de lecture vectorielle : tracez la longueur à la main.",
  failed: "La lecture de la page n'a pas abouti. Réessayez.",
} as const;

/** The pen as the window names it: its colour swatch and its width. */
function PenSwatch({ colors, width }: { colors: readonly string[]; width: number }) {
  return (
    <span className="inline-flex items-center gap-1 align-middle">
      {colors.slice(0, 3).map((color) => (
        <span key={color} aria-hidden="true" className="inline-block h-3 w-5 rounded-tag border border-border-subtle" style={{ backgroundColor: color }} />
      ))}
      <span className="typo-data text-foreground-secondary">{colors.slice(0, 3).join(", ")} - {formatHandFigure(width)} pt</span>
    </span>
  );
}

async function post(jobId: string, pageId: string, command: UserCorrespondenceCommand) {
  const response = await fetch(`/api/takeoff/jobs/${encodeURIComponent(jobId)}/vector-pages/${encodeURIComponent(pageId)}/correspondences`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(command), cache: "no-store",
  });
  const body = await response.json().catch(() => null) as { data?: unknown; error?: { message?: unknown } } | null;
  if (!response.ok) {
    const message = typeof body?.error?.message === "string" ? body.error.message : COLOR_NETWORK_SENTENCES.failed;
    return { action: "refused" as const, message };
  }
  const parsed = userCorrespondenceAnswerSchema.safeParse(body?.data);
  return parsed.success ? parsed.data : { action: "refused" as const, message: COLOR_NETWORK_SENTENCES.failed };
}

async function readKept(jobId: string, pageId: string) {
  const response = await fetch(`/api/takeoff/jobs/${encodeURIComponent(jobId)}/vector-pages/${encodeURIComponent(pageId)}/correspondences`,
    { cache: "no-store" });
  if (!response.ok) return null;
  const parsed = userCorrespondenceListSchema.safeParse(((await response.json().catch(() => null)) as { data?: unknown } | null)?.data);
  return parsed.success ? parsed.data.correspondences : null;
}

/** The job's vector page of this plan's page, when its reading kept one. */
async function vectorPageId(target: ColorNetworkTarget, page: number) {
  const places = await vectorReading(target.viewer, target.jobId);
  return places?.find((entry) => entry.plan_file_id === target.planFileId && entry.source_page === page)?.id ?? null;
}

/**
 * The share of the preview's runs inside the shared bands this sheet does not count, as the entry's length and note say
 * it. Where the drawing leaves runs out (segments_cut) on a sheet with such a band, the share cannot be measured: no
 * length is proposed (quantity null), the sentence says to trace it by hand.
 */
export function colorNetworkBand(bands: SharedBandsState["bands"], planContentSha256: string | null, page: number,
  result: Pick<UserCorrespondencePreviewView, "segments" | "segments_cut" | "page_size_pt">, quantity: number, unit: string):
  { quantity: number | null; sentence: string } | null {
  if (!planContentSha256) return null;
  const zones = exclusionZones(bands, sharedBandSheetKey(planContentSha256, page));
  if (zones.length && result.segments_cut) {
    return { quantity: null, sentence: `Trop de traits pour mesurer la part dans la bande commune comptée sur ${
      joinNames(zones.map((zone) => zone.countedOn))} : tracez la longueur à la main` };
  }
  const segments = result.segments.map(([x0, y0, x1, y1]) => ({ x0, y0, x1, y1 }));
  const size = { width: result.page_size_pt[0], height: result.page_size_pt[1] };
  const share = segmentsShareInBands(segments, zones, size);
  if (!(share > 0)) return null;
  const left = Math.round(quantity * (1 - share) * 100) / 100;
  const out = Math.round((quantity - left) * 100) / 100;
  const crossed = zonesCrossedBySegments(segments, zones, size);
  return { quantity: left, sentence: `${formatHandQuantity(out, unit)} exclus : bande commune comptée sur ${joinNames(crossed.map((zone) => zone.countedOn))}` };
}

const defaultNetwork = (designation: string): NetworkCode | null => {
  // A pipe's network only: an air duct's colour is no member's to say yet (USER_CORRESPONDENCE_NETWORKS).
  const named = networksNamedAnywhere(designation).filter((code) => !isAirNetwork(code));
  return named.length === 1 ? named[0]! : null;
};

export function useColorNetwork(target: ColorNetworkTarget | null, onRetain: (prefill: HandMeasurePrefill) => void) {
  const key = target ? `${target.viewer}|${target.itemId}|${target.jobId}|${target.planFileId}|${target.designation}` : null;
  const bands = useSyncExternalStore(subscribeSharedBands, () => readSharedBands(target?.projectId ?? ""), () => EMPTY_SHARED_BANDS).bands;
  const [network, setNetwork] = useState<{ key: string | null; value: NetworkCode | null }>({ key, value: target ? defaultNetwork(target.designation) : null });
  const [state, setState] = useState<{ key: string | null; value: State }>({ key, value: { kind: "idle" } });
  const [kept, setKept] = useState<{ key: string | null; value: Kept | null }>({ key, value: null });
  const [shownPage, setShownPage] = useState<number | null>(null);
  // Each request names the target and its turn: an answer for another poste, plan or a later tap is dropped.
  const turn = useRef(0);
  const removing = useRef(false);
  const latest = useRef({ key, onRetain });
  latest.current = { key, onRetain };
  const chosen = network.key === key ? network.value : target ? defaultNetwork(target.designation) : null;
  const current = useMemo<State>(() => (state.key === key ? state.value : { kind: "idle" }), [key, state]);
  const keptNow = kept.key === key ? kept.value : null;
  const set = useCallback((value: State) => setState({ key: latest.current.key, value }), []);

  const keptTurn = useRef(0);
  const refreshKept = useCallback(async (page: number) => {
    if (!target) return;
    const asked = key, mine = ++keptTurn.current;
    const pageId = await vectorPageId(target, page);
    const rows = pageId ? await readKept(target.jobId, pageId) : null;
    // Only the last list asked is shown: a page turned meanwhile never shows the former page's list.
    if (latest.current.key !== asked || keptTurn.current !== mine) return;
    setKept({ key: asked, value: pageId && rows ? { page, pageId, rows } : null });
  }, [key, target]);

  useEffect(() => {
    if (target && shownPage !== null) void refreshKept(shownPage);
  }, [refreshKept, shownPage, target]);

  const preview = useCallback(async (page: number, command: Omit<Extract<UserCorrespondenceCommand, { action: "preview" }>, "action" | "network">,
    pick: NetworkCode) => {
    if (!target || isAirNetwork(pick)) return;
    const mine = ++turn.current, asked = key;
    set({ kind: "reading", page });
    const pageId = await vectorPageId(target, page);
    if (turn.current !== mine || latest.current.key !== asked) return;
    const armed = "point" in command;
    if (!pageId) return set({ kind: "refused", message: COLOR_NETWORK_SENTENCES.noPage, armed });
    const answer = await post(target.jobId, pageId, { action: "preview", network: pick, ...command });
    if (turn.current !== mine || latest.current.key !== asked) return;
    if (answer.action === "preview") set({ kind: "preview", preview: { page, pageId, result: answer } });
    else set({ kind: "refused", message: answer.action === "refused" ? answer.message : COLOR_NETWORK_SENTENCES.failed, armed });
  }, [key, set, target]);

  const tap = useCallback((page: number, point: { x: number; y: number }, tolerancePt: number) => {
    if (!chosen) return;
    void preview(page, { point, tolerance_pt: Math.min(USER_CORRESPONDENCE_LIMITS.toleranceMaxPt,
      Math.max(USER_CORRESPONDENCE_LIMITS.toleranceMinPt, tolerancePt)) }, chosen);
  }, [chosen, preview]);

  const retain = useCallback(async () => {
    if (!target || current.kind !== "preview" || current.saving || removing.current) return;
    const { preview: shown } = current;
    // A length whose share in a shared band cannot be measured is never kept nor proposed.
    const shownQuantity = quantityInUnit(shown.result.length_m, target.unit);
    if (shownQuantity !== null
      && colorNetworkBand(bands, target.planContentSha256, shown.page, shown.result, shownQuantity, target.unit.trim())?.quantity === null) return;
    const mine = ++turn.current, asked = key;
    set({ kind: "preview", preview: shown, saving: true });
    const answer = await post(target.jobId, shown.pageId, { action: "save", network: shown.result.network, group_id: shown.result.pen.group_id,
      expected_length_m: shown.result.length_m, ...(shown.result.previous === DISMISSED_PEN && { dismissed: true as const }) });
    if (turn.current !== mine || latest.current.key !== asked) return;
    if (answer.action !== "saved") {
      set({ kind: "refused", message: answer.action === "refused" ? answer.message : COLOR_NETWORK_SENTENCES.failed, armed: false });
      return;
    }
    set({ kind: "idle" });
    void refreshKept(shown.page);
    const quantity = quantityInUnit(answer.length_m, target.unit);
    if (quantity === null) return;
    const length = formatHandQuantity(answer.length_m, "m");
    const band = colorNetworkBand(bands, target.planContentSha256, shown.page, shown.result, quantity, target.unit.trim());
    const note = userCorrespondenceNote({ network: shown.result.network, page: shown.page, colors: shown.result.pen.colors, length,
      scaleDenominator: shown.result.scale_denominator });
    if (band?.quantity === null) return;
    latest.current.onRetain({
      quantity: formatHandFigure(band?.quantity ?? quantity), unit: target.unit.trim(),
      note: band ? noteWithBandSentence(note, band.sentence) : note,
      origin: `Longueur du réseau ${shown.result.network} sur la page ${shown.page}, lue avec la couleur associée, surlignée sur le plan.`,
    });
  }, [bands, current, key, refreshKept, set, target]);

  const remove = useCallback(async (row: UserCorrespondenceRow) => {
    // One change at a time: a withdrawal never supersedes a save still waiting for its answer.
    if (!target || !keptNow || removing.current || (current.kind === "preview" && current.saving)) return;
    removing.current = true;
    const mine = ++turn.current, asked = key;
    try {
      const answer = await post(target.jobId, keptNow.pageId, { action: "remove", id: row.id });
      if (latest.current.key !== asked) return;
      void refreshKept(keptNow.page);
      if (turn.current !== mine) return;
      if (answer.action === "refused") set({ kind: "refused", message: answer.message, armed: false });
      else if (current.kind === "preview" && current.preview.result.pen.group_id === row.group_id) set({ kind: "idle" });
    } finally {
      removing.current = false;
    }
  }, [current, key, keptNow, refreshKept, set, target]);

  const show = useCallback((row: UserCorrespondenceRow) => {
    if (!keptNow) return;
    void preview(keptNow.page, { group_id: row.group_id }, row.network);
  }, [keptNow, preview]);

  const cancel = useCallback(() => {
    turn.current += 1;
    set({ kind: "idle" });
  }, [set]);

  const arm = useCallback(() => {
    turn.current += 1;
    set(isArmed(current) ? { kind: "idle" } : { kind: "picking" });
  }, [current, set]);
  const disarm = useCallback(() => {
    if (!isArmed(current)) return;
    turn.current += 1;
    set({ kind: "idle" });
  }, [current, set]);
  // The plan answers the tool only while its panel is on screen (the panel leaves once the poste has hand tracés).
  const [panelShown, setPanelShown] = useState(false);
  const planContentSha256 = target?.planContentSha256 ?? null;
  const unit = target?.unit ?? null;
  const band = useMemo(() => {
    if (unit === null || current.kind !== "preview") return null;
    const shownQuantity = quantityInUnit(current.preview.result.length_m, unit);
    return shownQuantity === null ? null
      : colorNetworkBand(bands, planContentSha256, current.preview.page, current.preview.result, shownQuantity, unit.trim());
  }, [bands, current, planContentSha256, unit]);

  const pickNetwork = useCallback((value: NetworkCode | null) => {
    setNetwork({ key: latest.current.key, value });
    // A preview is of one network: choosing another asks again on the same pen.
    if (value && current.kind === "preview") void preview(current.preview.page, { group_id: current.preview.result.pen.group_id }, value);
  }, [current, preview]);

  if (!target) return { panel: null, layer: () => null };
  // A poste the reading measured shows the panel only to withdraw what the plan page keeps of its network (or what it is showing).
  const own = defaultNetwork(target.designation);
  const visible = !target.keptOnly || Boolean(keptNow?.rows.some((row) => row.network === own || row.network === chosen)) || current.kind !== "idle";
  return {
    panel: visible ? <ColorNetworkPanel state={current} network={chosen} kept={keptNow} unit={target.unit} band={band} onShown={setPanelShown}
      onNetwork={pickNetwork} onArm={arm} onRetain={() => void retain()} onCancel={cancel} onRemove={(row) => void remove(row)} onShow={show} />
      : null,
    layer: (frame: ItemDetailPageFrame) => <ColorNetworkLayer frame={frame} state={current} active={panelShown} onPage={setShownPage}
      onDisarm={disarm} onTap={(point, tolerance) => tap(frame.page, point, tolerance)} />,
  };
}

/**
 * Over the page in its own frame, while the panel is on screen: armed, a tap (not a drag) picks the stroke under it; a
 * preview's runs drawn. A hand tool taking the plan disarms it: one tap never serves both.
 */
export function ColorNetworkLayer({ frame, state, active, onTap, onPage, onDisarm }: { frame: ItemDetailPageFrame; state: State;
  active: boolean; onTap: (point: { x: number; y: number }, tolerancePt: number) => void; onPage: (page: number) => void;
  onDisarm: () => void }) {
  useEffect(() => onPage(frame.page), [frame.page, onPage]);
  const handTool = useHandMeasures()?.tool ?? null;
  const armed = isArmed(state);
  useEffect(() => {
    if (armed && (handTool || !active)) onDisarm();
  }, [active, armed, handTool, onDisarm]);
  const down = useRef<{ x: number; y: number } | null>(null);
  const width = frame.size.width * frame.scale, height = frame.size.height * frame.scale;
  const picking = active && armed && !handTool;
  const shown = active && state.kind === "preview" && state.preview.page === frame.page ? state.preview.result : null;
  const onDown = (event: ReactPointerEvent<HTMLDivElement>) => { down.current = { x: event.clientX, y: event.clientY }; };
  const onUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = down.current;
    down.current = null;
    // A drag moves the plan; only a tap picks (as the hand measures tell a tap from a drag: 4 px, 8 px for a finger).
    if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > PLAN_POINTER_SLOP[planPointer(event.pointerType)]) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return;
    onTap(sheetPointIn(box, event),
      (event.pointerType === "touch" ? 12 : 6) * frame.size.width / box.width);
  };
  const path = useMemo(() => (shown
    ? shown.segments.map(([x0, y0, x1, y1]) => `M${x0 * width} ${y0 * height}L${x1 * width} ${y1 * height}`).join("") : ""), [height, shown, width]);
  return (
    <>
      {shown ? (
        <svg role="img" aria-label={`Réseau ${shown.network} lu avec la couleur choisie, surligné sur le plan`} data-testid="couleur-reseau-traits"
          className="pointer-events-none absolute left-0 top-0 overflow-visible" width={width} height={height}>
          <path d={path} fill="none" stroke="var(--paper)" strokeOpacity={0.85} strokeWidth={9} strokeLinecap="round" strokeLinejoin="round" />
          <path d={path} fill="none" stroke="var(--brand-accent)" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : null}
      {picking ? (
        <div data-testid="couleur-reseau-plan" aria-hidden="true" className="absolute left-0 top-0 cursor-crosshair"
          style={{ width, height }} onPointerDown={onDown} onPointerUp={onUp} />
      ) : null}
    </>
  );
}

function ColorNetworkPanel({ state, network, kept, unit, band, onShown, onNetwork, onArm, onRetain, onCancel, onRemove, onShow }: {
  state: State; network: NetworkCode | null; kept: Kept | null; unit: string; band: { quantity: number | null; sentence: string } | null;
  onShown: (shown: boolean) => void;
  onNetwork: (network: NetworkCode | null) => void; onArm: () => void; onRetain: () => void; onCancel: () => void;
  onRemove: (row: UserCorrespondenceRow) => void; onShow: (row: UserCorrespondenceRow) => void;
}) {
  const headingId = useId(), selectId = useId(), howId = useId();
  const hand = useHandMeasures();
  useEffect(() => {
    onShown(true);
    return () => onShown(false);
  }, [onShown]);
  const picking = isArmed(state);
  const shown = state.kind === "preview" ? state.preview : null;
  const measured = shown ? quantityInUnit(shown.result.length_m, unit) : null;
  const quantity = measured === null || band?.quantity === null ? null : band?.quantity ?? measured;
  const saving = state.kind === "preview" && state.saving === true;
  const rows = kept?.rows.filter((row) => row.network === network) ?? [];
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2" data-testid="couleur-reseau">
      <h3 id={headingId} className="typo-meta">Couleur du réseau</h3>
      {picking ? null : <p id={howId} className="text-xs text-foreground-secondary">{COLOR_NETWORK_SENTENCES.how}</p>}
      <div className="flex flex-col items-start gap-2">
        <div className="flex w-full flex-col gap-1">
          <label htmlFor={selectId} className="text-xs text-foreground-secondary">Réseau</label>
          <NativeSelect id={selectId} size="sm" wrapperClassName="w-full" value={network ?? ""}
            onChange={(event) => onNetwork(event.target.value ? event.target.value as NetworkCode : null)}>
            <option value="">Choisir le réseau</option>
            {USER_CORRESPONDENCE_NETWORKS.map((code) => <option key={code} value={code}>{networkChoiceLabel(code)}</option>)}
          </NativeSelect>
        </div>
        <Button size="sm" variant="outline" aria-pressed={picking} aria-describedby={picking ? undefined : howId}
          disabled={!network} onClick={() => { hand?.setTool(null); onArm(); }}>
          <Palette aria-hidden="true" />Toucher une couleur
        </Button>
      </div>
      {picking ? (
        <div className="flex items-center gap-2">
          <p role="status" className="min-w-0 flex-1 text-xs text-foreground-secondary">{COLOR_NETWORK_SENTENCES.pick}</p>
          <Button size="xs" variant="ghost" className="pointer-coarse:h-11" onClick={onCancel}>Annuler</Button>
        </div>
      ) : null}
      {state.kind === "refused" ? <p role="alert" className="text-xs text-warning" data-testid="couleur-reseau-refus">{state.message}</p> : null}
      {state.kind === "reading" ? <p role="status" className="text-xs text-foreground-secondary">Lecture de la page {state.page} avec cette couleur…</p> : null}
      {shown ? (
        <div className="flex flex-col gap-1 rounded-control bg-surface-subtle px-2 py-2 text-xs" data-testid="couleur-reseau-apercu">
          <p><PenSwatch colors={shown.result.pen.colors} width={shown.result.pen.width} />
            {shown.result.pen.layer_name ? ` - calque ${shown.result.pen.layer_name}` : ""}</p>
          <p className="font-medium text-foreground">
            {shown.result.network} sur la page {shown.page} : {formatHandQuantity(shown.result.length_m, "m")}
            {shown.result.added_m < shown.result.length_m ? `, dont ${formatHandQuantity(shown.result.added_m, "m")} de cette couleur` : ""}
            {` - échelle 1/${Math.round(shown.result.scale_denominator)}`}
          </p>
          {shown.result.background_m ? <p className="text-foreground-secondary">
            {formatHandQuantity(shown.result.background_m, "m")} à vérifier, non comptés{shown.result.length_m > 0 ? "" : "\u00a0: tracez la longueur à la main"}.</p> : null}
          {shown.result.kept ? <p className="text-foreground-secondary">
            Couleur déjà associée à {NETWORKS[shown.result.network].label.toLowerCase()} par {shown.result.kept.mine ? "vous" : "un membre"}.</p> : null}
          {shown.result.previous ? <p role="note" className="text-warning">{shown.result.previous === DISMISSED_PEN
            ? "Un membre a choisi de ne pas compter ces traits\u00a0: retenir cette longueur remplace sa réponse."
            : `Lue jusqu'ici comme ${shown.result.previous} : cette couleur la quitte sur cette page.`}</p> : null}
          {band ? <p className="text-foreground-secondary" data-testid="couleur-reseau-bande">{band.sentence}.</p> : null}
          {shown.result.segments_cut ? <p className="text-foreground-secondary">Une partie des traits n&apos;est pas dessinée ; la longueur les compte tous.</p> : null}
          <div className="flex gap-2 pt-1">
            {quantity ? (
              <Button size="sm" variant="primary" className={cn("min-w-0 flex-1", "pointer-coarse:h-11")} disabled={state.kind === "preview" && state.saving}
                onClick={onRetain} data-testid="couleur-reseau-retenir">
                Retenir {formatHandQuantity(quantity, unit)} pour ce poste
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={onCancel}>Annuler</Button>
          </div>
        </div>
      ) : null}
      {kept && rows.length ? (
        <div className="flex flex-col gap-1" data-testid="couleur-reseau-associees">
          <h4 className="typo-meta">Couleurs associées - page {kept.page}</h4>
          <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="min-w-0 flex-1">
                  {isLayer(row.group_id) ? <span className="text-foreground-secondary">calque</span> : <PenSwatch colors={penColors(row.group_id)} width={penWidth(row.group_id)} />} = {row.network}
                  <span className="text-foreground-secondary"> - saisi par {row.mine ? "vous" : "un membre"} le {formatDay(row.created_at)}</span>
                </span>
                <Button size="xs" variant="ghost" disabled={saving} onClick={() => onShow(row)}>Voir</Button>
                <Button size="xs" variant="ghost" disabled={saving} onClick={() => onRemove(row)}>Retirer</Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

/** The colour and width a colour group's id names (page-model.ts groupId); a layer names neither. */
const isLayer = (groupId: string) => groupId.startsWith("oc:");
function penColors(groupId: string) {
  const colour = /^c:(#[0-9a-f]{3,8})\|/i.exec(groupId)?.[1];
  return colour ? [colour] : [];
}
function penWidth(groupId: string) {
  const width = Number(/\|w:([0-9.]+)\|/.exec(groupId)?.[1]);
  return Number.isFinite(width) ? width : 0;
}

function formatDay(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "-" : date.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });
}
