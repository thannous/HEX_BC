"use client";

import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { useId, useState } from "react";

import { saveTakeoffPreparationProfileAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { buttonVariants } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  applyTakeoffPreparationProfile, createTakeoffPreparationProfile,
  type TakeoffPreparation, type TakeoffPreparationProfile,
} from "@/lib/takeoff/preparation";

/** `profiles` and `loadError` come from the panel, read when it opens (TI-720); a saved profile goes back through `onSaved`. */
export function TakeoffPreparationProfiles({ draft, onChange, profiles, loadError, onSaved }: {
  draft: TakeoffPreparation;
  onChange: (draft: TakeoffPreparation) => void;
  profiles: TakeoffPreparationProfile[];
  loadError: string | null;
  onSaved: (profile: TakeoffPreparationProfile) => void;
}) {
  const id = useId();
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  async function saveProfile() {
    setBusy(true);
    setMessage(null);
    try {
      const profile = createTakeoffPreparationProfile({ preparation: draft, id: crypto.randomUUID(), name: name.trim(), version: 1 });
      const saved = unwrapTakeoffActionResult(await saveTakeoffPreparationProfileAction({ profile, expectedVersion: null }));
      onSaved(saved);
      setSelected(saved.id);
      setName("");
      setMessage("Profil enregistré, sans les sources, zones et confirmations de cette affaire.");
    } catch (cause) { setMessage(cause instanceof TakeoffActionError ? cause.message : "Impossible d'enregistrer ce profil."); }
    finally { setBusy(false); }
  }
  return <Disclosure label="Réutiliser un profil métier">
    <div className="space-y-4 text-sm">
      <p className="text-xs text-muted-foreground">Reprend l’objectif, les lots, les réseaux et les conventions, à confirmer ensuite.</p>
      <label htmlFor={`${id}-profile`} className="block space-y-1"><span>Profil métier</span><NativeSelect id={`${id}-profile`} value={selected} onChange={(event) => setSelected(event.target.value)}><option value="">Choisir un profil enregistré</option>{profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name} · version {profile.version}</option>)}</NativeSelect></label>
      <button type="button" className={buttonVariants({ variant: "outline", size: "sm" })} disabled={!selected || busy} onClick={() => { const profile = profiles.find((item) => item.id === selected); if (profile) { onChange(applyTakeoffPreparationProfile(draft, profile)); setMessage("Profil repris dans le brouillon. Vérifiez et confirmez les champs modifiés."); } }}>Appliquer le profil au brouillon</button>
      <label htmlFor={`${id}-name`} className="block space-y-1"><span>Nom du nouveau profil</span><Input id={`${id}-name`} value={name} maxLength={120} onChange={(event) => setName(event.target.value)} /></label>
      <button type="button" className={buttonVariants({ variant: "outline", size: "sm" })} disabled={!name.trim() || busy} onClick={() => void saveProfile()}>{busy ? "Enregistrement du profil…" : "Enregistrer ce cadrage comme profil"}</button>
      {(message ?? loadError) && <p role="status" className="text-xs text-muted-foreground">{message ?? loadError}</p>}
    </div>
  </Disclosure>;
}
