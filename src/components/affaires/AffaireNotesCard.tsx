"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { readAffaireNotesAction, saveAffaireNotesAction, type AffaireNotes } from "@/app/dashboard/affaires/_actions/notes";
import { Button } from "@/components/ui/button";
import { RegisterCard } from "@/components/ui/register-card";
import { Textarea } from "@/components/ui/textarea";
import { isSaveShortcutKey, useAutoSave, type AutoSaveResult } from "@/hooks/useAutoSave";
import { useAutoSaveNavigationGuard } from "@/hooks/useAutoSaveNavigationGuard";

export type NotesExit = (navigate: () => void) => Promise<void>;
type Props = { projectId: string; viewerId: string; canEdit: boolean; registerExit?: (exit: NotesExit | null) => void };

export function AffaireNotesCard(props: Props) {
  const { projectId, viewerId, canEdit } = props;
  const [initial, setInitial] = useState<AffaireNotes | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    async function load() {
      try {
        const result = await readAffaireNotesAction({ projectId, viewerId });
        if (!current) return;
        if (result.status === "ok") setInitial(result.notes);
        else setFailed(true);
      } catch {
        if (current) setFailed(true);
      }
    }
    void load();
    return () => { current = false; };
  }, [projectId, viewerId, attempt]);

  if (!initial) return (
    <RegisterCard title="Notes" actions={failed && <Button variant="outline" size="sm" onClick={() => {
      setFailed(false);
      setAttempt(value => value + 1);
    }}>Réessayer</Button>}>
      <p className="text-sm text-muted-foreground" role="status">{failed ? "Impossible de charger les notes." : "Chargement des notes…"}</p>
    </RegisterCard>
  );
  if (!canEdit) return (
    <RegisterCard title="Notes" fact="Lecture seule">
      <p className="whitespace-pre-wrap wrap-anywhere text-sm">{initial.body || "Aucune note pour cette affaire."}</p>
    </RegisterCard>
  );
  return <NotesEditor projectId={projectId} viewerId={viewerId} initial={initial} registerExit={props.registerExit} />;
}

function NotesEditor({ projectId, viewerId, initial, registerExit }: Omit<Props, "canEdit"> & { initial: AffaireNotes }) {
  const router = useRouter();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial.body);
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

  async function save(body = draft, revision = saved.revision): Promise<AutoSaveResult> {
    try {
      const result = await saveAffaireNotesAction({ projectId, viewerId, body, revision });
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
      const requested = leavingDraft.current;
      if (requested !== null && requested !== body && requested === field.current?.value) {
        return save(requested, result.notes.revision);
      }
      return "saved";
    } catch {
      setError("Enregistrement impossible. Votre saisie reste à l’écran.");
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

  const label = conflict ? "Modifications simultanées" : isSaving ? "Enregistrement…"
    : dirty ? (!isOnline ? "Hors ligne" : "Non enregistré")
      : status === "saved" ? "Enregistré" : "Enregistrement automatique";

  return (
    <RegisterCard title="Notes" fact={<span role="status">{label}</span>}
      actions={dirty && !conflict && !isSaving && (error || !isOnline) && <>
        <Button size="sm" variant="ghost" onClick={() => { setDraft(saved.body); setError(null); }}>Annuler ma saisie</Button>
        {isOnline && <Button size="sm" variant="outline" onClick={() => void flushNow()}>Réessayer</Button>}
      </>}>
      <Textarea ref={field} aria-label="Notes de l’affaire" value={draft} maxLength={20000} rows={6}
        className="min-h-36 max-h-96 resize-y text-sm leading-relaxed"
        placeholder="Ajouter un rappel, une décision ou une question pour l’équipe…"
        onChange={event => { setDraft(event.target.value); setError(null); }}
        onBlur={() => { if (dirty && !isSaving && !conflict && !error) void flushNow(); }}
        onKeyDown={event => {
          if (!isSaveShortcutKey(event)) return;
          event.preventDefault();
          if (!conflict) void flushNow();
        }} />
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
            setConflict(null);
          }}>Utiliser la version enregistrée</Button>
          <Button size="sm" variant="secondary" onClick={() => {
            confirmed.current = conflict.body;
            setSaved(conflict);
            setConflict(null);
          }}>Remplacer par ma saisie</Button>
        </div>
      </div>}
    </RegisterCard>
  );
}
