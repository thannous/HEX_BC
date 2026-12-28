"use client";

import { RecentSales } from "../sale-references/RecentSales";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { readStudySales } from "@/app/dashboard/_actions/study-sales";
import { frenchDateOnly } from "@/lib/date-only";
import { QUANTITY_FORMAT } from "@/lib/format/fr";
import { saleComparison, type HistoryResult } from "@/lib/estimates/review/sales-history";
import type { StudySubject } from "@/lib/estimates/review/study";
import { displayUnit } from "@/lib/units/display";
import type { ReviewSession } from "./useBeforeSendReview";
import { plural } from "@/lib/text/plural";
import { InfoPopover } from "@/components/ui/info-popover";

type Props = { session: ReviewSession; subjects: StudySubject[]; selected: string; choose(id: string): void;
  money(cents: number): string; focus(id: string): void; disabled: boolean };

function References({ session, subject, status, money, disabled }: Pick<Props, "session" | "money" | "disabled"> & {
  subject: StudySubject; status: "accepted" | "sent";
}) {
  const [result, setResult] = useState<HistoryResult | null>();
  const [loading, setLoading] = useState(false);
  const { projectId, versionId, owner, token } = session;
  const accepted = status === "accepted";
  async function compare() {
    setLoading(true);
    setResult(undefined);
    try {
      setResult(await readStudySales({ projectId, versionId, owner, token, subjectId: subject.id, status }));
    } catch {
      setResult(null);
    } finally {
      setLoading(false);
    }
  }
  const refs = result?.references ?? [];
  const comparison = !result?.partial && saleComparison(refs, subject.cents);
  const perUnit = (value: number) => money(value) + "/" + displayUnit(subject.unit);
  return <div className="grid gap-2">
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-surface-subtle p-2">
      <div><strong>{subject.title}</strong> - {QUANTITY_FORMAT.format(subject.quantity)} {displayUnit(subject.unit)}
        <p>PU actuel - {subject.cents == null ? "Chiffrage à compléter" : perUnit(subject.cents)}</p>
      </div>
      <Button type="button" onClick={compare} disabled={disabled || loading}>
        {loading ? "Recherche en cours…" : "Comparer les prix de vente"}
      </Button>
    </div>
    {result === null && <p role="alert">Historique indisponible. Vérifiez l&apos;accès et actualisez la revue.</p>}
    {result?.partial && <p role="status" className="text-warning">Recherche partielle. Les statistiques sont suspendues.</p>}
    {result && !refs.length && !result.partial && <p role="status">Aucune référence {accepted ? "acceptée" : "envoyée"} strictement identique et exploitable.</p>}
    {comparison && <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
      {[
        [accepted ? "Devis accepté le plus récent" : "Devis envoyé le plus récent", perUnit(refs[0].cents)],
        [refs.length === 1 ? "Référence unique" : "Médiane", perUnit(comparison.median)],
        ["Écart à la référence", comparison.delta == null ? "Non calculable" :
          (comparison.delta > 0 ? "+" : "") + perUnit(comparison.delta) + " (" +
          comparison.percent!.toLocaleString("fr-FR", { signDisplay: "exceptZero", maximumFractionDigits: 1 }) + " %)"],
        ["Affaires distinctes", String(refs.length)],
      ].map(([title, value]) => <div className="rounded-control border border-border p-2" key={title}>
        <span className="text-xs text-muted-foreground">{title}</span>
        <strong className="block text-base tabular-nums">{value}</strong>
      </div>)}
    </div>}
    <RecentSales rows={refs}>{ref => <div key={ref.version} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border py-2">
      <a className="mr-auto text-primary underline underline-offset-2" target="_blank" rel="noreferrer"
        href={"/dashboard/estimates/" + ref.version + "/edit?focusItemId=" + encodeURIComponent(ref.lineId)}>
        {ref.project} - V{ref.number}
      </a>
      <span>Devis du {frenchDateOnly(ref.date)}</span>
      <span>{QUANTITY_FORMAT.format(ref.quantity)} {displayUnit(subject.unit)} - {plural(ref.occurrences, "poste")}</span>
      <strong className="tabular-nums">{perUnit(ref.cents)}</strong>
    </div>}</RecentSales>
  </div>;
}

export function StudySales({ subjects, selected, choose, ...props }: Props) {
  const [status, setStatus] = useState<"accepted" | "sent">("accepted");
  const target = selected ? subjects.find(s => s.id === selected) : subjects[0];
  return <section className="grid gap-2">
    <div>
      <div className="flex items-center gap-2">
        <h3 className="font-semibold">Historique des prix de vente HT</h3>
        <InfoPopover label="Aide : prix comparés" title="Prix comparés">
          <p>Même article du catalogue ou même kit de composition identique, dans la même devise. Un libellé seul ou un kit
            sans quantité ni unité prouvées ne suffit pas.</p>
          <p>Une référence par affaire, hors affaire en cours. Aucune reprise automatique.</p>
          <p>PU du kit = somme de ses composants ÷ nombre de kits.</p>
        </InfoPopover>
      </div>
      <p className="text-xs text-muted-foreground">Prix figés, avant remise générale.</p>
    </div>
    {selected && !target ? <div><p>Ce poste n&apos;est plus comparable.</p>
      <Button type="button" variant="outline" onClick={() => choose("")}>Revenir à la liste</Button></div> :
      !target ? <p>Aucun article ou kit identifié avec certitude dans cette sélection.</p> : <>
      <div className="flex flex-wrap gap-2">
        <label className="grid min-w-0 flex-1 basis-64 gap-1">Article ou ouvrage
          <NativeSelect value={target.id} onChange={e => choose(e.target.value)}>
            {subjects.map((s, i) => <option key={s.id} value={s.id}>{i + 1} - {s.kit ? "Kit" : "Article"} - {s.title} - {s.quantity} {s.unit}</option>)}
          </NativeSelect>
        </label>
        <label className="grid gap-1">Historique
          <NativeSelect value={status} onChange={e => setStatus(e.target.value === "sent" ? "sent" : "accepted")}>
            <option value="accepted">Devis acceptés</option><option value="sent">Devis seulement envoyés</option>
          </NativeSelect>
        </label>
      </div>
      <References key={target.id + status + props.session.token} {...props} subject={target} status={status} />
      <Button type="button" className="justify-self-start" variant="link" onClick={() => props.focus(target.lines[0])}>
        Retrouver le poste dans le devis
      </Button>
    </>}
  </section>;
}
