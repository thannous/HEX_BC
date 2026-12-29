"use client";

import { onPricingNoteAppend } from "./pricing-note-updates";
import { LockKeyhole, NotebookPen } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { readAffaireNotesAction, saveAffaireNotesAction, type AffaireNotes, type NoteKind } from "@/app/dashboard/affaires/_actions/notes";
import { Button } from "@/components/ui/button";
import { InfoPopover } from "@/components/ui/info-popover";
import { RegisterCard } from "@/components/ui/register-card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import type { BriefNotesReceipt } from "@/lib/affaires/intake";
import { isSaveShortcutKey, useAutoSave, type AutoSaveResult } from "@/hooks/useAutoSave";
import { useAutoSaveNavigationGuard } from "@/hooks/useAutoSaveNavigationGuard";

export type NotesExit = (navigate: () => void) => Promise<void>;
type Props = {
  projectId: string;
  viewerId: string;
  canEdit: boolean;
  registerExit?: (exit: NotesExit | null) => void;
  onPricingSaved?: () => void;
  onOpenBrief?: () => void;
  briefNotes?: BriefNotesReceipt;
  generatedAt?: string | null;
};

const labels = { pricing: "Notes de chiffrage", internal: "Notes internes" };

export function AffaireNotesCard({ registerExit, ...props }: Props) {
  const [tab, setTab] = useState<{ kind: NoteKind; addition?: string }>({ kind: "internal" });
  const exit = useRef<NotesExit | null>(null);
  const register = useCallback((guard: NotesExit | null) => {
    exit.current = guard;
    registerExit?.(guard);
  }, [registerExit]);

  function switchTo(kind: NoteKind, addition?: string) {
    if (kind === tab.kind) return;
    const change = () => setTab({ kind, addition });
    if (exit.current) void exit.current(change);
    else change();
  }

  return (
    <RegisterCard title="Notes" fact={!props.canEdit ? "Lecture seule" : undefined}>
      <Tabs value={tab.kind} onValueChange={value => switchTo(value as NoteKind)}>
        <TabsList aria-label="Rubriques des notes" className="max-w-full group-data-horizontal/tabs:h-auto">
          <TabsTrigger value="pricing" aria-label={labels.pricing}><NotebookPen aria-hidden className="hidden size-4 sm:inline" />Chiffrage</TabsTrigger>
          <TabsTrigger value="internal" aria-label={labels.internal}><LockKeyhole aria-hidden className="hidden size-4 sm:inline" />Internes</TabsTrigger>
        </TabsList>
        {(["pricing", "internal"] as const).map(kind => (
          <TabsContent key={kind} value={kind}>
            {tab.kind === kind && <NotesPanel {...props} {...tab} registerExit={register}
              onCopy={selection => switchTo("pricing", selection)} />}
          </TabsContent>
        ))}
      </Tabs>
    </RegisterCard>
  );
}

type PanelProps = Props & { kind: NoteKind; addition?: string; onCopy: (text: string) => void };

function NotesPanel(props: PanelProps) {
  const { projectId, viewerId, canEdit, kind } = props;
  const descriptionId = useId();
  const [initial, setInitial] = useState<AffaireNotes | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    async function load() {
      try {
        const result = await readAffaireNotesAction({ projectId, viewerId, kind });
        if (!current) return;
        if (result.status === "ok") setInitial(result.notes);
        else setFailed(true);
      } catch {
        if (current) setFailed(true);
      }
    }
    void load();
    return () => { current = false; };
  }, [projectId, viewerId, kind, attempt]);

  return (
    <div className="grid min-w-0 gap-4 pt-1">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <p id={descriptionId}>
          {kind === "pricing" ? "Reprises dans le brief, après votre relecture."
            : "Partagées avec l'équipe. Exclues de l'IA, du brief, des métrés, du devis et des exports."}
        </p>
        {kind === "pricing" && <InfoPopover size="sm" label="Usage des notes de chiffrage" title="Notes de chiffrage">
          L&apos;IA en tire votre consigne de chiffrage à la préparation du brief. Les règles de prix et les contradictions passent en points de vigilance.
        </InfoPopover>}
      </div>
      {!initial ? (
        <div className="flex items-center gap-2">
          <p className="text-sm text-muted-foreground" role="status">{failed ? "Impossible de charger les notes." : "Chargement des notes…"}</p>
          {failed && <Button variant="outline" size="sm" onClick={() => {
            setFailed(false);
            setAttempt(value => value + 1);
          }}>Réessayer</Button>}
        </div>
      ) : canEdit ? (
        <NotesEditor {...props} initial={initial} descriptionId={descriptionId} />
      ) : (
        <>
          <p className="whitespace-pre-wrap wrap-anywhere text-sm">{initial.body || "Aucune note pour cette affaire."}</p>
          {kind === "pricing" && <BriefStatus {...props} notes={initial} />}
        </>
      )}
    </div>
  );
}

function BriefStatus({ briefNotes, generatedAt, notes, onOpenBrief }: Props & { notes: AffaireNotes }) {
  if (!notes.body.trim() && !briefNotes) return null;
  const date = generatedAt && new Date(generatedAt);
  const stamp = date && Number.isFinite(date.getTime())
    ? " le " + date.toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Paris" }) : "";
  const status = briefNotes && briefNotes.revision === notes.revision
    ? briefNotes.analyzed ? "Notes analysées pour le brief" + stamp : "Brief préparé sans analyse IA des notes. Vérification manuelle nécessaire."
    : generatedAt ? "Brief à actualiser" : "En attente de préparation du brief";
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
      <span>{status}</span>
      {onOpenBrief && <Button size="sm" variant="outline" onClick={onOpenBrief}>Ouvrir le dossier</Button>}
    </div>
  );
}

function NotesEditor(props: PanelProps & { initial: AffaireNotes; descriptionId: string }) {
  const { projectId, viewerId, initial, registerExit, kind, addition, onCopy, onPricingSaved } = props;
  const combined = addition ? [initial.body, addition].filter(Boolean).join("\n\n") : initial.body;
  const tooLong = combined.length > 20000;
  const [selection, setSelection] = useState("");
  const router = useRouter();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(tooLong ? initial.body : combined);
  const [conflict, setConflict] = useState<AffaireNotes | null>(null);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const confirmed = useRef(initial.body);
  const leavingDraft = useRef<string | null>(null);
  const inFlight = useRef<Promise<AutoSaveResult> | null>(null);
  const dirty = draft !== saved.body;
  const { flushNow, scheduleSave, isSaving, isOnline, status } = useAutoSave({
    enabled: !conflict,
    hasPendingChanges: dirty || !!conflict,
    debounceMs: 900,
    maxWaitMs: 5000,
    enableShortcut: false,
    maxAutomaticRetries: 0,
    onSave() {
      const pending = save().finally(() => { inFlight.current = null; });
      inFlight.current = pending;
      return pending;
    },
  });

  useEffect(() => {
    if (kind !== "pricing") return;
    return onPricingNoteAppend(update => {
      if (update.projectId !== projectId || update.viewerId !== viewerId || inFlight.current ||
        conflict || field.current?.value !== confirmed.current || leavingDraft.current !== null) return;
      confirmed.current = update.notes.body;
      setDraft(update.notes.body);
      setSaved(update.notes);
      setError(null);
    });
  }, [kind, projectId, viewerId, conflict]);

  async function save(body = draft, revision = saved.revision): Promise<AutoSaveResult> {
    try {
      const result = await saveAffaireNotesAction({ projectId, viewerId, kind, body, revision });
      if (result.status === "error") {
        setError(result.message);
        return "error";
      }
      setError(null);
      if (result.status === "conflict") {
        setConflict(result.notes);
        return "blocked";
      }
      // A later keystroke can already be on screen. Only advance the saved base.
      confirmed.current = result.notes.body;
      setSaved(result.notes);
      if (kind === "pricing") onPricingSaved?.();
      const requested = leavingDraft.current;
      if (requested !== null && requested !== body && requested === field.current?.value) {
        return save(requested, result.notes.revision);
      }
      return "saved";
    } catch {
      setError("Enregistrement impossible. Votre saisie reste à l'écran.");
      return "error";
    }
  }

  useEffect(() => {
    // Restart the debounce on each edit, including edits made during a save.
    if (!isSaving && dirty && !error && !conflict) scheduleSave();
  }, [draft, dirty, isSaving, error, conflict, scheduleSave]);

  // A link click usually follows a blur. Wait for that write, then check
  // whether the user has already typed a newer draft.
  const canLeave = useCallback(async () => {
    if (conflict || !field.current || leavingDraft.current !== null) return false;
    leavingDraft.current = field.current.value;
    try {
      if (inFlight.current) {
        if (await inFlight.current !== "saved") return false;
      } else {
        await flushNow();
      }
      return field.current?.value === confirmed.current;
    } finally {
      leavingDraft.current = null;
    }
  }, [conflict, flushNow]);
  const pending = dirty || isSaving || !!conflict;
  useEffect(() => {
    if (!pending || !registerExit) return;
    registerExit(async navigate => {
      if (await canLeave()) navigate();
      else field.current?.focus();
    });
    return () => registerExit(null);
  }, [registerExit, pending, canLeave]);

  useAutoSaveNavigationGuard({
    enabled: true,
    hasPendingChanges: dirty || !!conflict,
    isSaving,
    onBeforeNavigation: canLeave,
    onNavigate: href => router.push(href),
    onBlockedNavigation: () => field.current?.focus(),
  });

  const label = conflict ? null : isSaving ? "Enregistrement…"
    : dirty ? (!isOnline ? "Hors ligne" : "Non enregistré")
      : status === "saved" ? "Enregistré" : "Enregistrement automatique";

  return (
    <>
      {tooLong && <p role="alert" className="text-sm text-danger">Sélection non copiée. Les notes de chiffrage dépasseraient 20 000 caractères.</p>}
      <Textarea ref={field} aria-label={labels[kind]} aria-describedby={props.descriptionId} value={draft} maxLength={20000} rows={6}
        className="min-h-36 max-h-96 resize-y text-sm leading-relaxed"
        placeholder={kind === "pricing" ? "Coller les précisions du client, le périmètre, les exclusions ou les règles de prix…"
          : "Ajouter un rappel, une décision ou une question pour l'équipe…"}
        onSelect={event => {
          if (kind !== "internal") return;
          const { value, selectionStart, selectionEnd } = event.currentTarget;
          setSelection(value.slice(selectionStart, selectionEnd));
        }}
        onChange={event => { setDraft(event.target.value); setError(null); setSelection(""); }}
        onBlur={() => { if (dirty && !isSaving && !conflict && !error) void flushNow(); }}
        onKeyDown={event => {
          if (!isSaveShortcutKey(event)) return;
          event.preventDefault();
          if (!conflict) void flushNow();
        }} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="typo-meta" role="status">{label}</span>
        {dirty && !conflict && !isSaving && (error || !isOnline) && <>
          <Button size="sm" variant="ghost" onClick={() => { setDraft(saved.body); setError(null); setSelection(""); }}>Annuler ma saisie</Button>
          {isOnline && <Button size="sm" variant="outline" onClick={() => void flushNow()}>Réessayer</Button>}
        </>}
        {kind === "internal" && selection.trim() && !conflict && <Button variant="outline" size="sm" className="h-auto whitespace-normal"
          onMouseDown={event => event.preventDefault()}
          onClick={() => {
            const box = field.current;
            if (box && box.value.slice(box.selectionStart, box.selectionEnd) === selection) onCopy(selection);
          }}>Copier la sélection vers les notes de chiffrage</Button>}
      </div>
      {kind === "pricing" && !pending && <BriefStatus {...props} notes={saved} />}
      {error && dirty && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      {conflict && <div className="mt-4 grid gap-2 text-sm">
        <p role="alert">Les notes ont changé ailleurs. Votre saisie est conservée ci-dessus. Voici la version enregistrée.</p>
        <p className="max-h-48 overflow-auto rounded-control bg-surface-subtle p-4 whitespace-pre-wrap wrap-anywhere">
          {conflict.body || "Les notes ont été effacées."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => {
            confirmed.current = conflict.body;
            setSaved(conflict);
            setDraft(conflict.body);
            setSelection("");
            if (kind === "pricing") onPricingSaved?.();
            setConflict(null);
          }}>Utiliser la version enregistrée</Button>
          <Button size="sm" variant="outline" onClick={() => {
            confirmed.current = conflict.body;
            setSaved(conflict);
            setConflict(null);
          }}>Remplacer par ma saisie</Button>
        </div>
      </div>}
    </>
  );
}
