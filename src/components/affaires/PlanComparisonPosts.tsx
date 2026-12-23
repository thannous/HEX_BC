"use client";

import { useEffect, useRef, useState } from "react";
import { Download, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { comparisonAmounts, comparisonTotals, MAX_PLAN_COMPARISON_POSTS,
  type ComparisonEstimateLine, type ComparisonFile, type ComparisonProof, type ComparisonRow,
} from "@/lib/affaires/plan-set-comparison";
import { downloadBlob } from "@/lib/browser-download";
import { QUANTITY_FORMAT } from "@/lib/format/fr";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { parseQuantity } from "@/lib/numeric-input/parsers";
import { displayUnit } from "@/lib/units/display";

const quantityText = (value: number | null, unit: string) => value === null ? "—" : `${QUANTITY_FORMAT.format(value)} ${displayUnit(unit)}`;
const signedMoney = (cents: number, currency: SupportedEstimateCurrency) =>
  (cents > 0 ? "+" : "") + formatCurrency(cents, currency);
const decisions = { pending: "À vérifier", retained: "Retenu", excluded: "Écarté" } as const;
type NewPost = Extract<ComparisonRow, { kind: "new" }>;

function samePages(a: ComparisonProof, b: ComparisonProof) {
  return a.before?.fileId === b.before?.fileId && a.before?.page === b.before?.page
    && a.after.fileId === b.after.fileId && a.after.page === b.after.page;
}

function sameProof(a: ComparisonProof, b: ComparisonProof) {
  const left = a.anchors;
  const right = b.anchors;
  return samePages(a, b) && (left === right || (left !== null && right !== null
    && left.every((point, index) => point.x === right[index].x && point.y === right[index].y)));
}

function PostForm({ lines, proof, currentProof, label, rows, newPost, onRow, onClose, onUseProof }: {
  lines: ComparisonEstimateLine[]; proof: ComparisonProof; rows: ComparisonRow[];
  currentProof: ComparisonProof | null; label(side: ComparisonProof["before"]): string;
  newPost?: NewPost;
  onRow(row: ComparisonRow): void; onClose(): void; onUseProof(proof: ComparisonProof): void;
}) {
  const [lineId, setLineId] = useState(!newPost && proof.before && lines.length ? "" : "new");
  const [issue, setIssue] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  const quantityRef = useRef<HTMLInputElement>(null);
  useEffect(() => { formRef.current?.focus(); }, []);
  const editing = Boolean(newPost) || rows.some(row => row.id === lineId);
  const line = lines.find(line => line.id === lineId);
  const proofMatches = currentProof !== null && sameProof(proof, currentProof);
  const needsReference = Boolean(line && currentProof && !currentProof.before);
  return <form ref={formRef} tabIndex={-1} aria-label="Saisie de l’écart" className="grid gap-4 rounded-card border p-4" onSubmit={event => {
    event.preventDefault();
    if (!proofMatches) return;
    const data = new FormData(event.currentTarget);
    const quantity = parseQuantity(data.get("quantity"));
    if (quantity === null || quantity < 0 || quantity > 999_999_999.999 || (lineId === "new" && quantity === 0)) {
      setIssue("Renseignez une quantité valide, avec trois décimales au maximum.");
      return;
    }
    if (!editing && rows.length >= MAX_PLAN_COMPARISON_POSTS) {
      setIssue(`Cette comparaison est limitée à ${MAX_PLAN_COMPARISON_POSTS} postes.`);
      return;
    }
    if (lineId === "new") {
      const title = String(data.get("title") ?? "").trim();
      const unit = String(data.get("unit") ?? "").trim();
      if (!title || !unit) { setIssue("Renseignez le libellé et l’unité du nouveau poste."); return; }
      const decision = newPost && sameProof(newPost.proof, proof)
        && newPost.title === title && newPost.unit === unit && newPost.quantity === quantity
        ? rows.find(row => row.id === newPost.id)?.decision ?? "pending" : "pending";
      onRow({ id: newPost?.id ?? crypto.randomUUID(), kind: "new", title, unit, quantity, proof,
        decision });
    } else if (line && proof.before) {
      onRow({ id: line.id, kind: "existing", quantity, proof, decision: "pending" });
    } else {
      setIssue("Choisissez un poste du devis.");
      return;
    }
    onClose();
  }}>
    <div className="grid gap-1 text-sm">
      <p>Preuve de la saisie · {label(proof.before)} → {label(proof.after)}</p>
      <div role="status" className="text-muted-foreground">
        {!proofMatches && <>
          <p>La preuve affichée a changé.</p>
          {currentProof ? <>
            <p>{samePages(proof, currentProof)
              ? "Les repères de calage des mêmes pages ont changé."
              : <>Pages affichées · {label(currentProof.before)} → {label(currentProof.after)}</>}</p>
            {needsReference && <p>Pour ce poste du devis, confirmez aussi une page de référence.</p>}
          </> : <p>Confirmez les pages et leur calage dans le lecteur pour poursuivre.</p>}
        </>}
      </div>
      {!proofMatches && currentProof && !needsReference && <Button className="justify-self-start" type="button" variant="outline"
        onClick={() => { onUseProof(currentProof); quantityRef.current?.focus(); }}>Utiliser la preuve affichée</Button>}
    </div>
    {line?.referenceSource && <p className="text-sm text-muted-foreground">Source dans le devis · {line.referenceSource}</p>}
    {!newPost ? <label className="grid gap-1 text-sm font-medium">Poste à examiner
      <NativeSelect value={lineId} onChange={event => { setLineId(event.target.value); setIssue(""); }} required>
        <option value="">Choisir un poste</option>
        <option value="new">Nouveau poste</option>
        {proof.before ? lines.map(line => (
          <option key={line.id} value={line.id}>{line.title} · {quantityText(line.quantity, line.unit)}</option>
        )) : null}
      </NativeSelect>
    </label> : null}
    {lineId === "new" ? <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
      <label className="grid gap-1 text-sm font-medium">Libellé<Input name="title" defaultValue={newPost?.title} maxLength={180} required /></label>
      <label className="grid gap-1 text-sm font-medium">Unité<Input name="unit" defaultValue={newPost?.unit} maxLength={24} required /></label>
    </div> : null}
    <label className="grid max-w-xs gap-1 text-sm font-medium">Quantité révisée{line ? ` (${displayUnit(line.unit)})` : ""}
      <Input ref={quantityRef} name="quantity" defaultValue={newPost?.quantity} inputMode="decimal" maxLength={17} required />
    </label>
    {line ? <p className="text-sm text-muted-foreground">Quantité du devis accepté · {quantityText(line.quantity, line.unit)}</p> : null}
    {issue ? <p role="alert" className="text-sm text-danger">{issue}</p> : null}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={!proofMatches}>{editing ? "Mettre à jour le poste" : "Ajouter au tableau"}</Button>
      <Button type="button" variant="outline" onClick={onClose}>Annuler</Button>
    </div>
  </form>;
}

export function PlanComparisonPosts({ rows, lines, files, currency, proof, readOnly, canExport, exportContext, onRow, onProof, onFormDirty }: {
  rows: ComparisonRow[]; lines: ComparisonEstimateLine[]; files: ComparisonFile[]; currency: SupportedEstimateCurrency;
  proof: ComparisonProof | null; readOnly: boolean; canExport: boolean;
  exportContext: { estimate: string; reference: string; revised: string; partial: boolean; unmatched: number };
  onRow(row: ComparisonRow): void; onProof(proof: ComparisonProof): void; onFormDirty(dirty: boolean): void;
}) {
  const [form, setForm] = useState<{ proof: ComparisonProof; newPost?: NewPost } | null>(null);
  const [exportError, setExportError] = useState(false);
  const byLine = new Map(lines.map(line => [line.id, line]));
  const byFile = new Map(files.map(file => [file.id, file.name]));
  const totals = comparisonTotals(rows, byLine);
  const label = (side: ComparisonProof["before"]) => side ? `${byFile.get(side.fileId) ?? "Plan"} · p. ${side.page}` : "—";
  const detail = (row: ComparisonRow) => {
    const line = byLine.get(row.id);
    return {
      title: row.kind === "new" ? row.title : line?.title ?? "Poste du devis",
      unit: row.kind === "new" ? row.unit : line?.unit ?? "",
      ...comparisonAmounts(row, line),
    };
  };
  function openForm(proof: ComparisonProof, newPost?: NewPost) {
    if (newPost) onProof(proof);
    setForm({ proof, newPost });
    onFormDirty(true);
  }
  function closeForm() {
    setForm(null);
    onFormDirty(false);
  }
  async function exportWorkbook() {
    setExportError(false);
    try {
      const xlsx = await import("xlsx");
      const book = xlsx.utils.book_new();
      const retained = rows.filter(row => row.decision === "retained").map(row => {
        const { title, unit, before, delta, impact } = detail(row);
        const line = row.kind === "existing" ? byLine.get(row.id) : undefined;
        return [title, unit, before, row.quantity, delta, impact === null ? "À chiffrer" : impact / 100,
          label(row.proof.before), label(row.proof.after), line?.referenceSource ?? null,
          line?.priceCents == null ? null : line.priceCents / 100];
      });
      xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([
        ["Devis accepté", exportContext.estimate],
        ["Jeu de référence", exportContext.reference],
        ["Jeu révisé", exportContext.revised, exportContext.partial ? "Envoi partiel" : "Jeu complet"],
        ["Feuilles de référence sans correspondance", exportContext.unmatched],
        ["Postes à vérifier", totals.review, "Postes à chiffrer", totals.unpriced],
        [],
        ["Poste", "Unité", "Qté du devis", "Qté révisée", "Écart", `Impact HT (${currency})`, "Plan de référence", "Plan révisé",
          "Source dans le devis", `PU du devis (${currency})`],
        ...retained,
        [],
        ["Solde HT des lignes chiffrées, avant remises du devis", currency, totals.net / 100],
      ]), "Écarts retenus");
      const bytes = xlsx.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
      downloadBlob(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "ecarts-jeux-de-plans.xlsx");
    } catch {
      setExportError(true);
    }
  }
  return <section className="grid min-w-0 gap-4" aria-labelledby="plan-comparison-posts">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 id="plan-comparison-posts" className="text-lg font-semibold">Plus et moins par poste</h2>
        <p className="text-sm text-muted-foreground" aria-live="polite">{totals.review} à vérifier · {totals.unpriced} à chiffrer</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {!readOnly && proof && !form ? <Button variant="outline" onClick={() => openForm(proof)}><Plus aria-hidden="true" />Relever un écart</Button> : null}
        {canExport && rows.some(row => row.decision === "retained") ? (
          <Button variant="outline" onClick={exportWorkbook}><Download aria-hidden="true" />Exporter les écarts (Excel)</Button>
        ) : null}
      </div>
    </div>
    {exportError ? <p role="alert" className="text-danger">Impossible d’exporter les écarts.</p> : null}
    {!readOnly && form ? (
      <PostForm lines={lines} proof={form.proof} currentProof={proof} label={label} rows={rows} newPost={form.newPost}
        onRow={onRow} onClose={closeForm} onUseProof={next => setForm({ ...form, proof: next })} />
    ) : null}
    {rows.length ? (
      <div className="table-scroll">
        <table className="register-table" aria-labelledby="plan-comparison-posts">
          <thead><tr><th scope="col">Poste</th><th scope="col">Réf.</th><th scope="col">Révisé</th><th scope="col">Écart</th>
            <th scope="col">Impact HT</th><th scope="col">Décision</th></tr></thead>
          <tbody>{rows.map(row => {
            const { title, unit, before, delta, impact } = detail(row);
            return <tr key={row.id}>
              <th scope="row">
                <span className="block">{title}</span>
                {row.kind === "existing" && byLine.get(row.id)?.referenceSource &&
                  <small className="block text-muted-foreground">{byLine.get(row.id)?.referenceSource}</small>}
                <Button variant="ghost" size="sm" onClick={() => onProof(row.proof)}
                  aria-label={`Voir la preuve · ${title}`}>Voir les pages</Button>
                {!readOnly && row.kind === "new" ? (
                  <Button variant="ghost" size="sm" disabled={Boolean(form)} onClick={() => openForm(row.proof, row)}
                    aria-label={`Modifier le poste · ${title}`}>Modifier</Button>
                ) : null}
              </th>
              <td className="whitespace-nowrap">{quantityText(before, unit)}</td>
              <td className="whitespace-nowrap">{quantityText(row.quantity, unit)}</td>
              <td className="whitespace-nowrap">{(delta ?? 0) > 0 ? "+" : ""}{quantityText(delta, unit)}</td>
              <td className="whitespace-nowrap">{impact === null ? "À chiffrer" : signedMoney(impact, currency)}</td>
              <td>{readOnly ? decisions[row.decision] : (
                <NativeSelect size="sm" aria-label={`Décision · ${title}`} value={row.decision}
                  onChange={event => onRow({ ...row, decision: event.target.value as ComparisonRow["decision"] })}>
                  {Object.entries(decisions).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </NativeSelect>
              )}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    ) : <p className="text-sm text-muted-foreground">{proof && !readOnly ? "Relevez un écart sur les pages confirmées." : "Aucun écart relevé."}</p>}
    <dl className="grid grid-cols-3 gap-4 rounded-card border bg-muted/40 p-4" aria-live="polite">
      {([
        ["Plus-values retenues", totals.plus], ["Moins-values retenues", totals.minus], ["Solde HT retenu", totals.net],
      ] as const).map(([label, amount]) => <div key={label} className="min-w-0">
        <dt className="text-sm text-muted-foreground">{label}</dt>
        <dd className="break-words font-semibold tabular-nums">{signedMoney(amount, currency)}</dd>
      </div>)}
    </dl>
    <p className="text-sm text-muted-foreground">Aux prix unitaires du devis accepté, avant ses remises globales.</p>
  </section>;
}
