import { useState } from "react";
import { ChevronDown, MessageSquareText, Star } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { saveAssemblyReviews, type EstimateAssemblyDetail } from "@/lib/estimates/assemblies-client";
import { awaitingReview, reviewLabels, type AssemblyChecks } from "@/lib/estimates/assembly-review";
import { cn } from "@/lib/utils";

const panels = {
  checks: "Vérifier l’ouvrage",
  score: "Note interne",
  note: "Commentaire interne",
};
const controls = [
  ["composition", "Composition", "Les articles, les quantités et les inclusions sont corrects."],
  ["prices", "Prix d’achat", "Les prix retenus sont adaptés à cet ouvrage."],
  ["time", "Temps de pose", "Les métiers, les heures et les coefficients sont justifiés."],
] as const;

type Props = {
  assembly?: EstimateAssemblyDetail | null;
  dirty: boolean;
  disabled: boolean;
  priceIssue: boolean;
  timeIssue: boolean;
  onShowIssues?: () => void;
  onSaved?: () => Promise<void>;
};

export function AssemblyEditorReview(props: Props) {
  const { assembly, disabled } = props;
  const review = assembly?.review;
  const status = reviewLabels[assembly ? review?.state ?? "legacy" : "draft"];
  const [panel, setPanel] = useState<keyof typeof panels>();
  return (
    <div className="flex shrink-0 items-center gap-1">
      <Button type="button" size="sm" variant="ghost" aria-haspopup="dialog"
        className={cn("bg-muted", review?.state === "validated" && "text-success", review?.state === "review" && "text-warning")}
        disabled={disabled} title="Vérifier l’ouvrage" onClick={() => setPanel("checks")}>
        {status}<ChevronDown aria-hidden="true" />
      </Button>
      <Button type="button" size="sm" variant="ghost" aria-haspopup="dialog"
        disabled={disabled} aria-label={`Note interne sur dix · ${review?.score ?? "sans note"}`}
        title="Note interne sur dix" onClick={() => setPanel("score")}>
        <Star aria-hidden="true" className={review?.score != null ? "fill-current text-warning" : undefined} />
        {review?.score ?? "—"}/10
      </Button>
      <Button type="button" size="icon-sm" variant="ghost" aria-haspopup="dialog" className="relative"
        disabled={disabled} aria-label="Commentaire interne" title={review?.note || "Ajouter un commentaire interne"}
        onClick={() => setPanel("note")}>
        <MessageSquareText aria-hidden="true" />
        {!!review?.note && <span className="absolute top-1 right-1 size-2 rounded-full bg-info ring-2 ring-surface" />}
      </Button>
      {panel && <ReviewPanel {...props} panel={panel} close={() => setPanel(undefined)} />}
    </div>
  );
}

function ReviewPanel({ assembly, dirty, panel, close, priceIssue, timeIssue, onShowIssues, onSaved }: Props & {
  panel: keyof typeof panels;
  close: () => void;
}) {
  const review = assembly?.review;
  const [checks, setChecks] = useState<AssemblyChecks>({
    composition: !!review?.composition, prices: !!review?.prices, time: !!review?.time,
  });
  const [score, setScore] = useState(review?.score ?? null);
  const [note, setNote] = useState(review?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const count = Object.values(checks).filter(Boolean).length;
  const locked = !assembly || dirty ? "Enregistrez d’abord l’ouvrage pour modifier ces informations." :
    !awaitingReview(review) || !onSaved ? "Ces informations sont en lecture seule pour cet ouvrage." : "";
  const issues = review?.issues ?? [];
  const canValidate = !locked && count === 3 && !priceIssue && !timeIssue && !issues.length &&
    !!assembly?.unit?.trim() && !!assembly.name.trim();

  async function save(validate: boolean) {
    if (busy || locked || !assembly || !onSaved || (validate && !canValidate)) return;
    setBusy(true);
    setError("");
    try {
      await saveAssemblyReviews([{ id: assembly.id, updated_at: assembly.updatedAt, checks, score, note }], validate);
      await onSaved();
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Enregistrement impossible.");
      setBusy(false);
    }
  }

  return (
    <Dialog open closeOnOutsidePress={false} onOpenChange={open => { if (!open && !busy) close(); }}>
      <DialogContent size="md" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{panels[panel]}</DialogTitle>
          <DialogDescription>{panel === "checks" ? "Seule la validation autorise l’utilisation en devis." :
            panel === "score" ? "Cette appréciation est indépendante de la validation." : "Cette remarque reste interne à l’équipe."}</DialogDescription>
        </DialogHeader>
        {locked && <p className="text-sm text-muted-foreground">{locked}</p>}
        {panel === "checks" && !dirty && (
          <>
            {!!issues.length && <p className="text-sm text-warning">{issues.join(" · ")}</p>}
            {assembly && !assembly.unit?.trim() && <p className="text-sm text-warning">Unité à renseigner.</p>}
            {onShowIssues && <Button type="button" variant="outline" disabled={busy}
              onClick={() => { close(); onShowIssues(); }}>Voir les lignes à compléter</Button>}
          </>
        )}
        <fieldset disabled={busy || !!locked} className="space-y-4 text-sm">
          {panel === "checks" && <>
            <strong>Contrôles manuels · {count}/3</strong>
            {controls.map(([key, label, hint]) => (
              <label key={key} className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" aria-label={label}
                  disabled={!checks[key] && ((key === "prices" && priceIssue) || (key === "time" && timeIssue))}
                  checked={checks[key]} onChange={e => setChecks({ ...checks, [key]: e.target.checked })} />
                <span><strong>{label}</strong><span className="block text-muted-foreground">{hint}</span></span>
              </label>
            ))}
            {!locked && <p className="text-xs text-muted-foreground">Dès le premier contrôle enregistré, le brouillon passe à « À vérifier ».</p>}
          </>}
          {panel === "note" && <Textarea rows={5} aria-label="Commentaire interne" maxLength={1000}
            value={note} placeholder="Ajouter une remarque…" onChange={e => setNote(e.target.value)} />}
          {panel === "score" && <div className="flex flex-wrap gap-1">
            {Array.from({ length: 11 }, (_, i) => <Button type="button" key={i} size="icon-sm"
              aria-pressed={score === i} variant={score === i ? "primary" : "outline"} onClick={() => setScore(i)}>{i}</Button>)}
            <Button type="button" variant="ghost" aria-pressed={score === null} onClick={() => setScore(null)}>Sans note</Button>
          </div>}
        </fieldset>
        {error && <Alert variant="danger">{error}</Alert>}
        <DialogFooter className="flex-wrap gap-2">
          <Button type="button" variant="ghost" disabled={busy} onClick={close}>{locked ? "Fermer" : "Annuler"}</Button>
          {!locked && <Button type="button" variant={panel === "checks" ? "outline" : "primary"}
            disabled={busy} onClick={() => void save(false)}>
            {panel === "checks" ? "Enregistrer les contrôles" : panel === "score" ? "Enregistrer la note" : "Enregistrer le commentaire"}
          </Button>}
          {!locked && panel === "checks" && <Button type="button" disabled={busy || !canValidate} onClick={() => void save(true)}>Valider le kit</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
