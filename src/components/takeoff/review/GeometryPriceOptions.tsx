"use client";

import { useEffect, useState } from "react";
import {
  applyGeometryPrice,
  geometryPriceSurfaceLabels,
  geometryPriceTargets,
} from "@/app/dashboard/affaires/_actions/geometry-prices";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { getEstimateDraftLockSessionId } from "@/lib/estimates/draft-lock-session-client";
import { acquireEstimateDraftLock, releaseEstimateDraftLock } from "@/lib/estimates/client-locks";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { priceableTraces } from "@/lib/takeoff/geometry-price";
import type { MetreDxfPage } from "@/lib/takeoff/metre-dxf";
type Targets = Extract<Awaited<ReturnType<typeof geometryPriceTargets>>, { ok: true }>["data"];
const money = (c: number, currency: string) =>
  new Intl.NumberFormat("fr-FR", { style: "currency", currency }).format(c / 100);
export function GeometryPriceOptions({ jobId, page }: { jobId: string; page: MetreDxfPage }) {
  const [boundLabels, setBoundLabels] = useState<Record<string, string> | null>(null);
  const items = page.items.filter(
    (i) => (boundLabels?.[i.takeoff_item_id] || i.dxf_label) && !i.pipe_trace_excluded,
  );
  const [selection, setId] = useState(""),
    [part, setPart] = useState(0),
    [targets, setTargets] = useState<Targets | null>(null);
  const [mode, setMode] = useState<"option" | "deduction">("option"),
    [versionId, setVersionId] = useState(""),
    [lineId, setLineId] = useState(""),
    [price, setPrice] = useState(""),
    [label, setLabel] = useState("");
  const [preview, setPreview] = useState<{
      signature: string;
      after: number;
    } | null>(null),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  useEffect(() => {
    let active = true;
    void geometryPriceSurfaceLabels({ jobId, pageId: page.id })
      .then(unwrapTakeoffActionResult)
      .then((labels) => {
        if (active) setBoundLabels(labels);
      })
      .catch((e) => {
        if (active) setMessage(e instanceof Error ? e.message : "Destinations indisponibles.");
      });
    return () => {
      active = false;
    };
  }, [jobId, page.id]);
  const id = selection || items[0]?.takeoff_item_id || "",
    item = items.find((i) => i.takeoff_item_id === id),
    parts = item ? priceableTraces(item, boundLabels?.[id]) : [],
    target = { jobId, pageId: page.id, itemId: id, part };
  const versions = targets?.versions.filter((v) => Boolean(v.variant_label) === (mode === "option")) ?? [],
    v = versions.find((v) => v.id === versionId);
  function invalidate() {
    setPreview(null);
    setMessage("");
  }
  async function load() {
    setBusy(true);
    invalidate();
    try {
      const found = unwrapTakeoffActionResult(await geometryPriceTargets(target));
      setTargets(found);
      setVersionId("");
      setLineId("");
      if (!found.versions.length)
        setMessage(
          "Aucun brouillon lié à cette analyse. Reprenez l’analyse dans la version de devis souhaitée.",
        );
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Destinations indisponibles.");
    } finally {
      setBusy(false);
    }
  }
  async function save(confirm: boolean) {
    if (!v) return;
    setBusy(true);
    setMessage("");
    let acquired = false;
    try {
      const lock = await acquireEstimateDraftLock(v.id);
      if (!lock.acquired) throw new Error("Un autre chiffreur détient le verrou de ce devis.");
      acquired = true;
      const response = unwrapTakeoffActionResult(
        await applyGeometryPrice({
          ...target,
          draftLockSessionId: getEstimateDraftLockSessionId(v.id),
          versionId: v.id,
          versionToken: v.updated_at,
          label,
          mode,
          priceCents: mode === "option" ? Math.round(Number(price.replace(",", ".")) * 100) : 0,
          lineId: mode === "option" ? null : lineId,
          preview: !confirm,
          signature: confirm ? (preview?.signature ?? null) : null,
        }),
      );
      if (response.done) {
        setPreview(null);
        setTargets(null);
        setMessage("Affectation enregistrée dans le devis.");
      } else setPreview(response);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Affectation impossible.");
    } finally {
      if (acquired) await releaseEstimateDraftLock(v.id).catch(() => {});
      setBusy(false);
    }
  }
  return (
    <section className="space-y-2" aria-label="Variante de prix par tracé">
      <fieldset disabled={busy || !boundLabels} onChange={invalidate}>
        <label>
          Poste mesuré
          <NativeSelect
            value={id}
            onChange={(e) => {
              setId(e.target.value);
              setPart(0);
              setTargets(null);
            }}
          >
            {items.map((i) => (
              <option key={i.takeoff_item_id} value={i.takeoff_item_id}>
                {boundLabels?.[i.takeoff_item_id] || i.dxf_label}
              </option>
            ))}
          </NativeSelect>
        </label>
        <label>
          Tracé ou zone
          <NativeSelect
            value={part}
            onChange={(e) => {
              setPart(+e.target.value);
              setTargets(null);
            }}
          >
            {parts.map((p) => (
              <option key={p.index} value={p.index}>
                {p.index + 1} ·{" "}
                {p.quantity.toLocaleString("fr-FR", {
                  maximumFractionDigits: 3,
                })}{" "}
                {p.unit}
              </option>
            ))}
          </NativeSelect>
        </label>
        <Button size="sm" variant="outline" disabled={!parts.length} onClick={() => void load()}>
          Charger les devis de l’affaire
        </Button>
        {targets && (
          <>
            <label>
              Affectation
              <NativeSelect
                value={mode}
                onChange={(e) => {
                  setMode(e.target.value as typeof mode);
                  setVersionId("");
                  setLineId("");
                }}
              >
                <option value="option">Ajouter à une variante</option>
                <option value="deduction">Déduire du devis de base</option>
              </NativeSelect>
            </label>
            <label>
              Brouillon
              <NativeSelect
                value={versionId}
                onChange={(e) => {
                  setVersionId(e.target.value);
                  setLineId("");
                }}
              >
                <option value="">Choisir un devis</option>
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    V{v.version_number} · {v.variant_label ?? "Base"}
                  </option>
                ))}
              </NativeSelect>
            </label>
            {mode === "deduction" ? (
              <label>
                Ligne de base liée au tracé
                <NativeSelect value={lineId} onChange={(e) => setLineId(e.target.value)}>
                  <option value="">Choisir la ligne</option>
                  {targets.lines
                    .filter((l) => l.version_id === versionId)
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.title} · {l.quantity}
                      </option>
                    ))}
                </NativeSelect>
              </label>
            ) : (
              <label>
                Prix unitaire HT ({v?.currency ?? "EUR"})
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                />
              </label>
            )}
            <label>
              Libellé au devis
              <Input maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} />
            </label>
            <Button
              size="sm"
              variant="outline"
              disabled={!v || !label.trim() || (mode === "option" ? !price.trim() : !lineId)}
              onClick={() => void save(false)}
            >
              Simuler dans le devis
            </Button>
          </>
        )}
      </fieldset>
      {v && preview && (
        <>
          <p>
            Total HT · avant {money(v.total_ht_cents ?? 0, v.currency ?? "EUR")} · après{" "}
            {money(preview.after, v.currency ?? "EUR")}
          </p>
          <Button size="sm" disabled={busy} onClick={() => void save(true)}>
            Confirmer l’affectation du tracé
          </Button>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
