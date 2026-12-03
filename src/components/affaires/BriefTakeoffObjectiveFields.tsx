import { useId } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { BriefTakeoffChoice } from "@/lib/takeoff/brief-takeoff-framing";
import {
  getTakeoffObjectives, TAKEOFF_OBJECTIVE_DETAILS, TAKEOFF_OBJECTIVE_QUALIFICATIONS, TAKEOFF_PREPARATION_OBJECTIVES,
  TAKEOFF_SPECIFIC_OBJECTIVES, type TakeoffObjective,
} from "@/lib/takeoff/preparation";

export function BriefTakeoffObjectiveFields({ choice, onChange, approval, onApproval, status }: {
  choice: BriefTakeoffChoice | null;
  onChange: (choice: BriefTakeoffChoice | null) => void;
  approval: boolean;
  onApproval: (approval: boolean) => void;
  status: { ready: true } | { ready: false; messages: string[] } | null;
}) {
  const id = useId();
  const objective = choice?.objective ?? null;
  const selected = getTakeoffObjectives(objective);
  const asksForGeometry = selected.includes("measure_length") || selected.includes("measure_area");
  const asksForUnit = objective === "extract_quantities" || objective === "compare_dpgf"
    || objective === "prepare_purchase" || objective === "estimate";
  function choose(next: TakeoffObjective) {
    onChange(next ? { objective: next, ...(asksForGeometry && choice?.explicitDimensions && { explicitDimensions: true }) } : null);
  }

  return (
    <fieldset className="space-y-3 rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">Objectifs du métré</legend>
      <div className="flex flex-wrap gap-2">
        {(["measure_all", "estimate"] as const).map((value) => (
          <Button key={value} type="button" size="sm" variant={value === objective ? "secondary" : "outline"}
            aria-pressed={value === objective} title={TAKEOFF_OBJECTIVE_DETAILS[value]} onClick={() => choose(value)}>
            {TAKEOFF_PREPARATION_OBJECTIVES[value]}
          </Button>
        ))}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {TAKEOFF_SPECIFIC_OBJECTIVES.map((value) => (
          <label key={value} className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 shrink-0" checked={selected.includes(value)}
              aria-labelledby={`${id}-${value}`} aria-describedby={`${id}-${value}-detail`} onChange={(event) => {
                const next = TAKEOFF_SPECIFIC_OBJECTIVES.filter((candidate) =>
                  candidate === value ? event.target.checked : selected.includes(candidate));
                choose(next.length > 1 ? next : next[0] ?? null);
              }} />
            <span>
              <span id={`${id}-${value}`} className="block font-medium">{TAKEOFF_PREPARATION_OBJECTIVES[value]}</span>
              <span id={`${id}-${value}-detail`} className="block text-xs text-muted-foreground">
                <span className="block">{TAKEOFF_OBJECTIVE_DETAILS[value]}</span>
                {TAKEOFF_OBJECTIVE_QUALIFICATIONS[value] && (
                  <span className="block font-medium">{TAKEOFF_OBJECTIVE_QUALIFICATIONS[value]}</span>
                )}
              </span>
            </span>
          </label>
        ))}
      </div>
      {choice && asksForGeometry && <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5 size-4 shrink-0" checked={choice.explicitDimensions ?? false}
          onChange={(event) => onChange({ ...choice, explicitDimensions: event.target.checked })} />
        Les plans portent des cotes utilisables pour ces mesures
      </label>}
      {choice && asksForUnit && <label className="block space-y-1 text-sm">
        <span className="font-medium">Unité de restitution</span>
        <Input value={choice.unit ?? ""} onChange={(event) => onChange({ ...choice, unit: event.target.value || undefined })} />
      </label>}
      {choice && !status && <p role="status" className="text-sm text-muted-foreground">Vérification des objectifs…</p>}
      {choice && status?.ready === false && <ul aria-label="Points à compléter" className="space-y-1 text-sm">
        {status.messages.map((message) => <li key={message}>{message}</li>)}
      </ul>}
      {choice && status?.ready && <label className="flex items-start gap-2 text-sm font-medium">
        <input type="checkbox" className="mt-0.5 size-4 shrink-0" checked={approval}
          onChange={(event) => onApproval(event.target.checked)} />
        Je valide les objectifs du métré
      </label>}
    </fieldset>
  );
}
