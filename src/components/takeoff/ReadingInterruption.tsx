import Link from "next/link";
import { CircleAlert, CircleCheck, RotateCw } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { affaireTakeoffZoneHref, planReadingHref } from "@/lib/affaires/hub-panels";
import { QUANTITY_FORMAT } from "@/lib/format/fr";
import type { InterruptedControl } from "@/lib/takeoff/estimate-outline";
import { retainedReading } from "@/lib/takeoff/reading-interruption";
import type { ReadingLine } from "@/lib/takeoff/reading-progress";
import { recoveryLabel, type ReadingRecovery } from "@/lib/takeoff/reading-recovery";

type Props = {
  line: ReadingLine;
  projectId?: string;
  activityHref?: string;
  diagnostic?: InterruptedControl;
  otherPlansRunning?: boolean;
  onNavigate?: () => void;
  onResume?: (reading: ReadingRecovery) => void;
};

const guidance = {
  document: "Vérifiez le fichier dans le dossier avant de préparer une nouvelle lecture.",
  changed: "Vérifiez la version du plan et les réglages avant toute nouvelle lecture.",
  access: "Faites vérifier l'accès au dossier et à la source IA avant de poursuivre.",
  uncertain: "Vérifiez le résultat et la consommation avant toute nouvelle demande.",
  budget: "Vérifiez le plafond avant de confirmer la suite.",
  host: "Vérifiez que le poste qui a lancé le métré est disponible.",
  wait: "Attendez que le service accepte de nouvelles demandes.",
  unavailable: "Impossible de vérifier le relevé enregistré. Actualisez le suivi avant de relancer.",
  control: null, retry: null,
};

function failureTitle(line: ReadingLine) {
  const stage = line.steps?.find(step => step.state === "stopped")?.title;
  if (!stage || stage === line.label) return line.issue === "control" ? "Contrôle indépendant interrompu" : line.label;
  const [name, part] = stage.split(/ [·-] /u);
  const stopped = name === "Contrôle indépendant" ? "Contrôle indépendant interrompu"
    : name === "Identification et mesure IA" ? "Mesure interrompue"
    : name === "Préparation du plan" ? "Préparation interrompue"
    : name === "Consolidation des résultats" ? "Consolidation interrompue" : name;
  return part ? stopped + " - " + part : stopped;
}

/** The last stage explains the stop. Only an authorized, contiguous saved prefix determines the next action. */
export function ReadingInterruption({ line, projectId, diagnostic, activityHref, onNavigate, onResume, otherPlansRunning }: Props) {
  const { issue = "retry", recovery, rereadJobId } = line;
  const blocked = ["document", "changed", "uncertain", "access", "unavailable"].includes(issue);
  const saved = !blocked && recovery;
  const retained = saved && retainedReading(saved);
  const job = recovery?.jobId ?? rereadJobId;
  const control = issue === "control" && diagnostic?.job === job ? diagnostic : undefined;
  const amount = control?.canResume && saved && saved.mode === "automatic" && saved.calls % 2 === 1
    ? control.measurement : undefined;
  const detail = control?.reason === "Ouvrage absent du contrôle" && control.work
    ? <>Le contrôle n&apos;a renvoyé aucun résultat pour <strong>{control.work}</strong>.</>
    : control?.reason ? [control.work, control.reason].filter(Boolean).join(" - ") : line.reason;
  const editDocument = projectId && issue === "document";
  const editPlan = projectId && issue === "changed";
  const href = editDocument ? `/dashboard/affaires/${projectId}?view=dossier`
    : editPlan ? affaireTakeoffZoneHref(projectId, { openOptions: true })
    : activityHref && !saved ? activityHref
    : projectId && job && !blocked
      ? planReadingHref(projectId, job, Boolean(saved)) : activityHref;
  const label = editDocument ? "Vérifier le document" : editPlan ? "Vérifier les réglages"
    : blocked || !job ? "Voir le suivi du métré" : saved ? recoveryLabel(saved)
    : activityHref ? "Vérifier le plan" : "Relire ce plan";
  const style = "h-auto min-h-11 w-full whitespace-normal py-2 text-center";
  return <div className="mt-2 space-y-2 text-sm leading-normal">
    <p className="flex items-start gap-2 font-semibold text-danger">
      <CircleAlert aria-hidden className="mt-1 size-4 shrink-0" />{failureTitle(line)}
    </p>
    {detail && <p>{control?.page && <span className="font-medium">Page {control.page} - </span>}{detail}</p>}
    {retained && <div className="flex items-start gap-2 rounded-control bg-success-subtle p-2 text-success">
      <CircleCheck aria-hidden className="mt-1 size-4 shrink-0" />
      <div>
        <p className="font-semibold">{retained.title}{amount && <> - {QUANTITY_FORMAT.format(amount.quantity)} {amount.unit === "ml" ? "m linéaires" : amount.unit}</>}</p>
        <p className="text-xs">{amount ? "Quantité à valider après le contrôle." : "Les quantités restent à valider."}</p>
      </div>
    </div>}
    {/* A document or settings to check: the button under it says so. */}
    {guidance[issue] && !editDocument && !editPlan && <p>{guidance[issue]}</p>}
    {otherPlansRunning && <p>Les autres plans continuent.{saved && " Vous pourrez reprendre ce plan à la fin de l'analyse en cours."}</p>}
    {retained ? !otherPlansRunning && <p>{retained.next}</p> : !blocked && rereadJobId && issue !== "host" && <p className="text-muted-foreground">
      Une nouvelle lecture recommencera au début de ce plan.
    </p>}
    {saved && otherPlansRunning ? null : saved && onResume ? <Button type="button" className={style} onClick={() => onResume(saved)}>
      <RotateCw aria-hidden />{label}
    </Button> : href && <Link prefetch={false} onClick={onNavigate}
      className={buttonVariants({ variant: saved ? "primary" : "outline", className: style })} href={href}>{label}</Link>}
  </div>;
}
