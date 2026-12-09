"use client";

import { useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";

import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import {
  EMPTY_SHARED_BANDS,
  exclusionZones,
  SHARED_BAND_LIMITS,
  sharedBandSheetKey,
  sharedBandsHere,
  sharedBandsToPlace,
  type SharedBand,
} from "@/lib/takeoff/shared-bands/bands";
import { bandOutlineProblem, rectangleOutline } from "@/lib/takeoff/shared-bands/geometry";
import { readSharedBands, subscribeSharedBands, writeSharedBands } from "@/lib/takeoff/shared-bands/store";

import {
  SharedBandsContext,
  zonesOfPage,
  type SharedBandDrawing,
  type SharedBandDrawn,
  type SharedBandsContextValue,
  type SharedBandsNotice,
} from "./sharedBandsContext";

export { useSharedBands, useHandBandExclusion } from "./sharedBandsContext";

/**
 * The shared bands of the sheet shown (« bande commune », lib/takeoff/shared-bands/bands.ts): read from this browser's
 * store for the affaire, drawn by the metreur on the plan (two opposite corners, or the vertices of a polygon), declared
 * with the other sheet of the level that draws the same part and the sheet that counts it, placed on that other sheet
 * when they open it. Nothing here writes a quantity: the hand measures' total and « Retenir cette longueur » read the
 * bands to leave out, and say, what the sheet does not count; the counted marks inside a band are only removed by the
 * member's own gesture and save.
 */

const NOT_KEPT = "Le navigateur n’a pas gardé la bande (stockage local refusé ou plein) : rien n’a changé.";
const SAME_SHEET = "L’autre feuille doit porter un autre nom que celle-ci.";

const subscribe = (listener: () => void) => subscribeSharedBands(listener);

export function SharedBandsScope({ projectId, sheet, suggestedName, canEdit, children }: {
  projectId: string;
  /** The exact copy of the plan shown and its page; null where the screen shows no sealed copy. */
  sheet: { planContentSha256: string; page: number } | null;
  /** The name the plan's file gives the sheet, offered until the metreur names it. */
  suggestedName: string;
  canEdit: boolean;
  children: ReactNode;
}) {
  const state = useSyncExternalStore(subscribe, () => readSharedBands(projectId), () => EMPTY_SHARED_BANDS);
  const [size, setSize] = useState<PlanPageSize | null>(null);
  const [drawing, setDrawing] = useState<SharedBandDrawing | null>(null);
  const [drawn, setDrawn] = useState<SharedBandDrawn | null>(null);
  const [hover, setHover] = useState<PlanTracePoint | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<SharedBandsNotice | null>(null);
  const key = sheet ? sharedBandSheetKey(sheet.planContentSha256, sheet.page) : null;
  // A page turned leaves the band drawn on the one before.
  const [shownKey, setShownKey] = useState(key);
  if (shownKey !== key) {
    setShownKey(key);
    setDrawing(null);
    setDrawn(null);
    setHover(null);
    setSelectedId(null);
  }

  const planContentSha256 = sheet?.planContentSha256 ?? null;
  const zonesOf = useMemo(() => (planContentSha256 ? zonesOfPage(state.bands, planContentSha256) : () => []), [planContentSha256, state.bands]);

  const write = useCallback((change: Parameters<typeof writeSharedBands>[1]) => {
    const kept = writeSharedBands(projectId, change);
    if (!kept) setNotice({ text: NOT_KEPT, tone: "warning" });
    return kept;
  }, [projectId]);

  const outlineOf = useCallback((current: SharedBandDrawing, closing: boolean): PlanTracePoint[] | null => {
    if (current.mode === "rectangle") return current.points.length === 2 ? rectangleOutline(current.points[0]!, current.points[1]!) : null;
    return closing && current.points.length >= 3 ? current.points : null;
  }, []);

  const close = useCallback((current: SharedBandDrawing, closing: boolean) => {
    const outline = outlineOf(current, closing);
    if (!outline) return false;
    const problem = size ? bandOutlineProblem(outline, size) : null;
    if (problem) {
      setNotice({ text: problem, tone: "warning" });
      setDrawing({ ...current, points: current.mode === "rectangle" ? [] : current.points });
      return true;
    }
    setDrawing(null);
    setHover(null);
    setDrawn({ outline, placing: current.placing });
    return true;
  }, [outlineOf, size]);

  const value = useMemo<SharedBandsContextValue | null>(() => {
    if (!sheet || !key) return null;
    const sheetName = state.sheetNames[key] ?? suggestedName;
    const knownNames = [...new Set([...Object.values(state.sheetNames), ...state.bands.flatMap((band) => band.sides.map((side) => side.name))])]
      .filter((name) => name !== sheetName).sort((a, b) => a.localeCompare(b, "fr"));
    return {
      sheet: { key, planContentSha256: sheet.planContentSha256, page: sheet.page },
      sheetName, knownNames, bands: state.bands,
      here: sharedBandsHere(state.bands, key), toPlace: sharedBandsToPlace(state.bands, key),
      zones: exclusionZones(state.bands, key), zonesOf,
      size, setSize, canEdit, drawing, drawn, hover,
      start: (mode, placing = null) => {
        if (!canEdit) return;
        setDrawn(null);
        setSelectedId(null);
        setNotice(null);
        setDrawing({ mode, points: [], placing });
      },
      setMode: (mode) => setDrawing((current) => (current ? { ...current, mode, points: [] } : current)),
      act: (point) => {
        if (!drawing) return;
        const points = [...drawing.points, point];
        const next = { ...drawing, points };
        if (drawing.mode === "rectangle") {
          if (points.length === 2) close(next, true);
          else setDrawing(next);
          return;
        }
        // A tap on the first vertex closes the polygon.
        const first = drawing.points[0];
        const scale = size ? Math.max(size.width, size.height) : 1;
        if (first && drawing.points.length >= 3 && Math.hypot((point.x - first.x) * scale, (point.y - first.y) * scale) < scale * 0.006) {
          close(drawing, true);
          return;
        }
        if (points.length > SHARED_BAND_LIMITS.outlinePoints) return;
        setDrawing(next);
      },
      hoverAt: (point) => setHover(drawing ? point : null),
      finish: () => {
        if (drawing && !close(drawing, true)) setNotice({ text: drawing.mode === "rectangle"
          ? "Touchez deux coins opposés de la bande." : "Il faut au moins trois sommets pour fermer la bande.", tone: "warning" });
      },
      undoPoint: () => setDrawing((current) => (current ? { ...current, points: current.points.slice(0, -1) } : current)),
      cancel: () => {
        setDrawing(null);
        setDrawn(null);
        setHover(null);
      },
      declare: ({ here, other, countedHere }) => {
        if (!drawn || drawn.placing) return null;
        const hereName = here.trim().slice(0, SHARED_BAND_LIMITS.name), otherName = other.trim().slice(0, SHARED_BAND_LIMITS.name);
        if (!hereName || !otherName) return "Nommez les deux feuilles de la bande.";
        if (hereName.toLocaleLowerCase("fr") === otherName.toLocaleLowerCase("fr")) return SAME_SHEET;
        // Each sheet draws the strip where its own layout puts it: the other side waits for its own outline, drawn there.
        const band: SharedBand = { id: crypto.randomUUID(), counted: countedHere ? 0 : 1, createdAt: new Date().toISOString(),
          sides: [{ name: hereName, key, outline: drawn.outline }, { name: otherName, key: null, outline: null }] };
        if (!write((current) => ({ ...current, bands: [...current.bands, band], sheetNames: { ...current.sheetNames, [key]: hereName } }))) return NOT_KEPT;
        setDrawn(null);
        setNotice({ text: `Bande commune enregistrée : comptée ${countedHere ? "ici" : `sur ${otherName}`}. Ouvrez ${otherName} pour l’y placer.`, tone: "neutral" });
        return null;
      },
      place: () => {
        const placing = drawn?.placing ? state.bands.find((band) => band.id === drawn.placing) : null;
        if (!drawn || !placing) return "Cette bande n’existe plus.";
        if (placing.sides[0].key === key) return "La bande a été déclarée sur cette feuille : placez-la sur l’autre.";
        const name = placing.sides[1].name;
        // Checked again against the bands as stored: another tab may have placed it meanwhile, its outline is never replaced.
        let refused = null as string | null;
        const kept = write((current) => {
          const stored = current.bands.find((band) => band.id === placing.id);
          if (!stored) refused = "Cette bande n’existe plus.";
          else if (stored.sides[1].key !== null) refused = `Cette bande a déjà été placée sur ${stored.sides[1].name}, dans un autre onglet : rien n’est remplacé.`;
          return refused ? current : { ...current,
            bands: current.bands.map((band) => (band.id === placing.id ? { ...band, sides: [band.sides[0], { name, key, outline: drawn.outline }] } : band)),
            sheetNames: { ...current.sheetNames, [key]: name } };
        });
        if (refused) {
          // The drawing has nothing left to place: it closes, and the bar says why.
          setDrawn(null);
          setNotice({ text: refused, tone: "warning" });
          return null;
        }
        if (!kept) return NOT_KEPT;
        setDrawn(null);
        setNotice({ text: `Bande placée sur ${name} : comptée ${placing.counted === 1 ? "ici" : `sur ${placing.sides[0].name}`}.`, tone: "neutral" });
        return null;
      },
      setCounted: (bandId, counted) => {
        if (canEdit) write((current) => ({ ...current, bands: current.bands.map((band) => (band.id === bandId ? { ...band, counted } : band)) }));
      },
      remove: (bandId) => {
        const band = state.bands.find((entry) => entry.id === bandId);
        if (!canEdit || !band) return;
        if (!write((current) => ({ ...current, bands: current.bands.filter((entry) => entry.id !== bandId) }))) return;
        setSelectedId(null);
        setNotice({ text: "Bande commune retirée : les tracés de la feuille comptent à nouveau en entier.", tone: "neutral", restore: band });
      },
      selectedId, select: setSelectedId,
      notice, dismissNotice: () => setNotice(null),
      restore: () => {
        const band = notice?.restore;
        if (!band) return;
        if (write((current) => ({ ...current, bands: current.bands.some((entry) => entry.id === band.id) ? current.bands : [...current.bands, band] }))) {
          setNotice({ text: "Bande commune rétablie.", tone: "neutral" });
        }
      },
    };
  }, [canEdit, close, drawing, drawn, hover, key, notice, selectedId, sheet, size, state, suggestedName, write, zonesOf]);

  return <SharedBandsContext.Provider value={value}>{children}</SharedBandsContext.Provider>;
}
