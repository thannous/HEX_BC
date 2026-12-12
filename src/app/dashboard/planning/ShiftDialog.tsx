import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { type Person, type Site, type changeShift, days, keys, sites, parse, notation, h, hours } from "./model";

export type Change = Parameters<typeof changeShift>[3];

export function ShiftDialog({
  person,
  day,
  plan,
  close,
  submit,
}: {
  person: Person;
  day: number;
  plan: boolean;
  close: () => void;
  submit: (action: Change) => void;
}) {
  const shift = person.shifts[day];
  const existing = plan ? shift.plan : shift.parts;
  const expected = plan ? hours(shift.plan) : shift.present;
  const [rows, setRows] = useState(() =>
    (existing.length ? existing : shift.plan).map((p) => ({
      site: p.site,
      value: String(p.hours).replace(".", ","),
    })),
  );
  const parts = rows.every((p) => /^\d+(?:[.,]\d{1,2})?$/.test(p.value.trim()))
    ? parse(rows.map((p) => p.value.trim() + p.site).join(" "), expected)
    : "Saisissez une durée numérique par affaire.";
  const canEdit = !person.supplier && expected > 0;
  const changed = Array.isArray(parts) && notation(parts) !== notation(existing);
  const validate = !plan && existing.length > 0 && shift.pending && !changed;
  const next = keys.find((k) => !rows.some((r) => r.site === k));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>
            {person.name} · {days[day]} décembre
          </DialogTitle>
          <DialogDescription>
            {person.team} · Prévu {notation(shift.plan) || "aucun créneau"} · Présence nette {h(shift.present)}
            {shift.absence > 0 && " · Absence " + h(shift.absence)}
          </DialogDescription>
        </DialogHeader>
        {person.supplier ? (
          <p>
            {shift.present
              ? "Intervention en régie sur " +
                sites[shift.parts[0].site].name +
                ". Le bon de régie détermine le coût de la prestation."
              : "Intervention annulée par le prestataire. Aucune absence en paie."}
          </p>
        ) : !canEdit ? (
          <p>Absence confirmée. Aucune saisie attendue.</p>
        ) : (
          <>
            <p>
              {plan
                ? "Modifier les affaires prévues sans changer le relevé réel."
                : !existing.length
                  ? "Saisie manquante. Vérifiez la proposition du planning."
                  : "Répartition du temps travaillé, pauses exclues."}
            </p>
            {rows.map((row, i) => (
              <div className="flex items-center gap-2" key={i}>
                <NativeSelect
                  aria-label={"Affaire " + (i + 1)}
                  value={row.site}
                  onChange={(e) =>
                    setRows(rows.map((item, k) => (k === i ? { ...item, site: e.target.value as Site } : item)))
                  }
                >
                  {keys.map((k) => (
                    <option key={k} value={k}>
                      {sites[k].name}
                    </option>
                  ))}
                </NativeSelect>
                <Input
                  aria-label={"Heures " + (i + 1)}
                  className="w-20"
                  inputMode="decimal"
                  value={row.value}
                  onChange={(e) =>
                    setRows(rows.map((item, k) => (k === i ? { ...item, value: e.target.value } : item)))
                  }
                />
                h
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={"Supprimer la ligne " + (i + 1)}
                  disabled={rows.length === 1}
                  onClick={() => setRows(rows.filter((_, k) => k !== i))}
                >
                  <X />
                </Button>
              </div>
            ))}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                variant="outline"
                disabled={!next}
                onClick={() => next && setRows([...rows, { site: next, value: "" }])}
              >
                <Plus />
                Autre affaire
              </Button>
              <strong>Total attendu · {h(expected)}</strong>
            </div>
            {typeof parts === "string" && (
              <p role="alert" className="text-danger">
                {parts}
              </p>
            )}
            {person.id === "M042" && day === 2 && <p>Pause de 12 h à 13 h exclue du total.</p>}
            {person.id === "M042" && day === 3 && (
              <p>Noé reprend les 3 h de l’après-midi à l’École des Pins dans le scénario initial.</p>
            )}
          </>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {canEdit ? "Annuler" : "Fermer"}
          </Button>
          {canEdit && (
            <Button
              disabled={typeof parts === "string" || (!validate && !changed)}
              onClick={() => {
                if (Array.isArray(parts))
                  submit(validate ? { kind: "approve" } : { kind: plan ? "plan" : "submit", parts });
              }}
            >
              {plan ? "Modifier le planning" : validate ? "Valider le relevé" : "Transmettre au contrôle"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
