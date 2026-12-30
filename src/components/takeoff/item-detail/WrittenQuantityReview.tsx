import { Disclosure } from "@/components/ui/disclosure";
import { Button } from "@/components/ui/button";
import type { ItemDetailLine } from "@/lib/takeoff/item-detail";
import { formatItemQuantity } from "@/lib/takeoff/item-table-labels";
import { QUANTITY_ENTRY_NOTE_MAX } from "@/lib/takeoff/quantity-entry";
import { entryReadingReason } from "@/lib/takeoff/item-entry-choice";
import { writtenQuantityChecks, type QuantityProof, type QuantityCheck } from "@/lib/takeoff/written-quantity-comparison";
import type { HandMeasurePrefill } from "../hand-measures/handMeasuresContext";

const methods: Record<string, string> = {
  table_reading: "Tableau", annotation: "Annotation", scaled_measure: "Mesure", symbol_count: "Comptage",
  vector_reading: "Tracé vectoriel", verified_count: "Comptage vérifié",
};
const figure = (value: QuantityCheck["printed"]) => value ? formatItemQuantity(value.quantity, value.unit) : "-";
const location = (proof: QuantityProof) => proof.planName + (proof.page ? " - p. " + proof.page : "");
function proofNote(which: string, check: QuantityCheck) {
  const proof = check.drawing[0];
  const header = "Contrôle écrit / plan - " + which + " proposé. Écrit " + figure(check.printed)
    + " - Relevé " + figure(check.measured) + " - " + check.label + " - p. " + proof.page + " - ";
  return Array.from(header + proof.planName).slice(0, QUANTITY_ENTRY_NOTE_MAX).join("");
}

export function WrittenQuantityReview({ line, onShow, onChoose, onManual, marksPlan }: {
  onManual?: () => void;
  line: ItemDetailLine;
  onShow: (source: QuantityProof) => void;
  onChoose?: (entry: HandMeasurePrefill & { planKey?: string }) => void;
  marksPlan?: string;
}) {
  const checks = writtenQuantityChecks(line, marksPlan ?? null);
  if (!checks.length) return null;
  const needsManual = checks.some(c => !c.gap || c.caution);
  return <section aria-label="Quantités écrites et relevées" className="grid gap-2 text-xs">
    {checks.map(check => {
      const { measured, printed, gap, written, drawing } = check;
      const reading = line.readings.find(r => r.planKey === check.planKey);
      const choose = onChoose && reading && !reading.sent && !reading.decision && !reading.entry
        && !line.entry && !line.wholeEntry && !entryReadingReason(reading)
        && line.coverage.inFlight === 0 && !line.readings.some(r => r.sent || r.attempt?.unit === "running" || r.attempt?.unit === "queued");
      function propose(which: "Écrit" | "Relevé") {
        const value = which === "Écrit" ? printed : measured;
        if (!choose || !value || !reading) return;
        const origin = which + " proposé après comparaison. Vérifiez la quantité et la portée avant de confirmer.";
        onChoose?.({ quantity: String(value.quantity), unit: value.unit, planKey: reading.planKey, origin,
          note: proofNote(which, check) });
      }
      return <div key={check.planKey + "/" + check.page} className="grid min-w-0 gap-2 rounded-control border border-border p-2">
        {(checks.length > 1 || check.page !== null) && <p className="wrap-anywhere font-medium">
          {reading?.planName}{check.page ? " - p. " + check.page : ""}
        </p>}
        <div className="grid grid-cols-2 gap-2">
          <div>Écrit<strong className="block tabular-nums">{figure(printed)}</strong></div>
          <div>Relevé sur plan<strong className="block tabular-nums">{figure(measured)}</strong></div>
        </div>
        <p className={gap?.quantity === 0 && !check.caution ? "font-medium" : "font-medium text-warning"}>
          {check.label}{gap && gap.quantity !== 0 ? " - relevé moins écrit" : ""}
        </p>
        {check.caution && <p>{check.caution}</p>}
        {written.length + drawing.length > 0 && <Disclosure label="Voir les sources" count={written.length + drawing.length}>
          <ul className="mt-1 grid gap-2">
            {[...written, ...drawing].map(s => <li key={s.answerId + "/" + (s.observationId ?? s.method)} className="wrap-anywhere">
              <span className="block font-medium">{methods[s.method]} - {formatItemQuantity(s.quantity, s.unit)}{s.control && " - référence"}</span>
              {s.page ? <Button type="button" variant="link" size="xs" className="text-left wrap-anywhere whitespace-normal underline underline-offset-2"
                onClick={() => onShow(s)}>{location(s)}</Button> : location(s)}
              {s.evidence && <p className="text-muted-foreground">{s.evidence}</p>}
            </li>)}
          </ul>
        </Disclosure>}
        {choose && gap && !check.caution && <div className="flex flex-wrap gap-1">
          {gap.quantity !== 0 && <Button type="button" size="xs" variant="outline" onClick={() => propose("Écrit")}>Choisir l&apos;écrit</Button>}
          <Button type="button" size="xs" variant="outline" onClick={() => propose("Relevé")}>
            {gap.quantity === 0 ? "Vérifier et retenir" : "Choisir le relevé"}
          </Button>
        </div>}
        {reading?.entry && <p>Saisie sur ce plan - {formatItemQuantity(reading.entry.quantity, reading.entry.unit)}</p>}
      </div>;
    })}
    {needsManual && onManual && !line.entry && !line.wholeEntry && !line.coverage.inFlight &&
      !line.readings.some(r => r.sent || r.entry || r.decision || r.attempt?.unit === "running" || r.attempt?.unit === "queued") &&
      <Button type="button" size="xs" variant="outline" onClick={onManual}>Saisir une quantité justifiée</Button>}
  </section>;
}
