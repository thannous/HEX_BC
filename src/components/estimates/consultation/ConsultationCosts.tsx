"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { formatEUR as money } from "@/lib/money";
import { formatDecimalInput } from "@/lib/numeric-input/parsers";
import type { Batch } from "@/lib/estimates/consultation/drafts";
import { consultationCosts, costPatches, costTotals } from "@/lib/estimates/consultation/costs";
import type { Item, Need } from "@/lib/estimates/consultation/needs";
import { displayUnit } from "@/lib/units/display";
import { plural } from "@/lib/text/plural";

export type ApplyCosts = (entries: NonNullable<ReturnType<typeof costPatches>>) => Promise<boolean | void>;
type Props = {
  numbers: Readonly<Record<string, string>>;
  batch: Batch; needs: Need[]; items: readonly Item[]; versionId: string; maxOperations: number;
  editable: boolean; inline?: boolean; today: string; ready: () => Promise<boolean>;
  apply?: ApplyCosts; onClose: () => void;
};

export function ConsultationCosts(props: Props) {
  const { batch } = props;
  const [supplier, choose] = useState(() => {
    if (props.inline) return 0;
    const params = new URLSearchParams(window.location.search);
    const index = Number(params.get("fournisseur"));
    return params.get("reprise") === batch.created && batch.recipients[index] ? index : 0;
  });
  return <section className="space-y-4 text-sm">
    <label className="block">Offre à examiner
      <NativeSelect value={supplier} onChange={event => choose(Number(event.target.value))}>
        {batch.recipients.map((r, i) => <option key={r.supplier} value={i}>{r.supplier} {r.reference}</option>)}
      </NativeSelect>
    </label>
    <CostReview key={supplier} {...props} supplier={supplier} />
  </section>;
}

function CostReview({ batch, numbers, supplier, needs, items, versionId, maxOperations, today, ready, editable, apply, inline, onClose }: Props & { supplier: number }) {
  const [transport, setTransport] = useState<string>(batch.recipients[supplier].transport ?? "");
  const { rows, errors } = consultationCosts(batch, supplier, needs, today, transport);
  const [choices, change] = useState(new Map<string, boolean>());
  const [pending, setPending] = useState(false);
  const [error, report] = useState("");
  const busy = useRef(false);
  const router = useRouter();
  const r = batch.recipients[supplier];
  const byKit = Map.groupBy(rows, row => row.target.kit?.id ?? "");
  const selected = new Set(rows.filter(row => !row.identical && (choices.get(row.target.identity) ?? !row.protected)).map(row => row.target.id));
  const overLimit = selected.size > maxOperations;
  const totals = costTotals(rows, selected);
  const [confirmation, setConfirmation] = useState("");
  const basis = JSON.stringify([batch, supplier, rows, [...selected], transport]);
  const confirming = confirmation === basis && editable;
  async function confirm(reviewOnly = false) {
    if (busy.current || !editable || (!inline && (!selected.size || overLimit))) return;
    busy.current = true;
    setPending(true);
    report("");
    try {
      if (!await ready()) { setConfirmation(""); return; }
      if (inline) {
        router.push("/dashboard/estimates/" + encodeURIComponent(versionId) +
          "/edit?consultation=1&reprise=" + encodeURIComponent(batch.created) + "&fournisseur=" + supplier + (reviewOnly ? "&ecarts=1" : ""));
        return;
      }
      if (!confirming || !apply) return;
      const entries = costPatches(rows, selected, items, versionId, batch, supplier,
        transport === "" ? null : transport === "included");
      if (!entries || !await apply(entries)) {
        report("Reprise impossible. Vérifiez les lignes tarifables et relisez les sources.");
        setConfirmation("");
        return;
      }
      onClose();
    } catch { report("Reprise impossible. Vérifiez l'enregistrement du devis avant de réessayer."); }
    finally { busy.current = false; setPending(false); }
  }
  return <fieldset className="min-w-0 space-y-4" disabled={pending}>
    {r.conditions && <p>Conditions - {r.conditions}</p>}
    {!!errors.length && <div role="status" className="rounded-control bg-surface-subtle p-4">
      <strong>Hors reprise automatique</strong>
      {errors.map((message, i) => <p key={i}>{message}</p>)}
    </div>}
    {!!rows.length && <>
      <p>Achats HT avant coefficients, hors transport et pose. Les prix manuels ou sans origine confirmée sont conservés par défaut.</p>
      {[...byKit].map(([id, group]) => {
        const kit = group[0].target.kit;
        const total = costTotals(group, selected);
        return <div key={id} className="rounded-card border border-border p-4">
          <div className="flex flex-wrap justify-between gap-2">
            <strong>{kit ? formatDecimalInput(kit.quantity) + " × " + kit.title : "Articles hors kit"}</strong>
            <span className="tabular-nums">{money(total.before)} → {money(total.after)}</span>
          </div>
          {group.map(({ target, marker, price, old, identical, protected: manual, proof }) =>
            <label className="mt-2 flex flex-wrap items-start gap-2 border-t border-border pt-2" key={target.id}>
              {!inline && <input type="checkbox" disabled={confirming || identical || !editable}
                checked={selected.has(target.id)} onChange={e => change(new Map(choices).set(target.identity, e.target.checked))} />}
              <span className="min-w-36 flex-1 break-words">
                <small className="block text-muted-foreground">{[numbers[target.id], ...target.path].filter(Boolean).join(" › ")}</small>
                {target.title} - {formatDecimalInput(target.quantity)} {displayUnit(target.unit)}
                <small className="block text-muted-foreground">{proof || marker}{kit && " - " + formatDecimalInput(target.coefficient) + " par kit"}</small>
                {identical ? "Même fournisseur, date et prix" : manual && (selected.has(target.id) ? "Remplacement du prix manuel" : "Prix manuel conservé")}
              </span>
              <span className="tabular-nums">{money(old)} → {money(price)} / {displayUnit(target.unit)}</span>
            </label>)}
        </div>;
      })}
      <p className="font-semibold">Fournitures HT - {money(totals.before)} → {money(totals.after)} - Écart {money(totals.delta)}</p>
      {inline ? <Button type="button" disabled={!editable} onClick={() => void confirm()}>Ouvrir le chiffrage pour valider</Button> : <>
        <label className="block">Transport
          <NativeSelect disabled={confirming} value={transport} onChange={e => setTransport(e.target.value)}>
            <option value="">Non précisé</option><option value="included">Inclus</option><option value="excluded">Hors transport</option>
          </NativeSelect>
        </label>
        {confirming ? <div className="space-y-2 rounded-card border border-border p-4">
          <p>Remplacer les coûts de {plural(selected.size, "ligne")} par les prix de {r.supplier} ?
            Vérifiez conditionnement, remises et volume. Le catalogue ne change pas.</p>
          <Button type="button" variant="outline" onClick={() => setConfirmation("")}>Annuler</Button>
          <Button type="button" onClick={() => void confirm()}>Confirmer la reprise</Button>
        </div> : <Button type="button" disabled={!editable || !apply || !selected.size || overLimit}
          onClick={() => setConfirmation(basis)}>Intégrer au chiffrage ({selected.size})</Button>}
      </>}
    </>}
    {inline && errors.length > 0 && <Button type="button" variant="outline" disabled={!editable}
      onClick={() => void confirm(true)}>Examiner les écarts dans le chiffrage</Button>}
    {!inline && overLimit && <p role="alert">{maxOperations} lignes au plus par reprise : décochez-en {selected.size - maxOperations}.</p>}
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}
