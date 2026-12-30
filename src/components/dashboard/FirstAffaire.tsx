"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRef, useState } from "react";
import { CalendarClock, FileSpreadsheet, FileText, Ruler, UploadCloud } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { AFFAIRE_INTAKE_ALLOWED_EXTENSIONS, affaireSelectionError } from "@/lib/affaires/intake";

const CreateAffaire = dynamic(() => import("@/components/affaires/AffaireOnboardingClient").then((m) => m.AffaireOnboardingClient));
const examples = [
  [CalendarClock, "Règlement", "Date de remise"],
  [FileText, "CCTP", "Prestations"],
  [Ruler, "Plans", "Mesures"],
  [FileSpreadsheet, "DPGF", "Postes et quantités"],
] as const;

// A server action can refresh the dashboard before the browser finishes
// uploading. Keep this boundary mounted until the new affaire opens.
export function FirstAffaire({ head, empty, engineer, children }: {
  /** The page's head, left out during a creation, which brings its own title. */
  head?: React.ReactNode;
  empty: boolean; engineer: boolean; children: React.ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState("");
  function choose(list: FileList | null) {
    const selection = Array.from(list ?? []);
    const invalid = affaireSelectionError(selection);
    setError(invalid);
    if (invalid) return;
    setFiles(selection);
  }
  if (files.length) return <CreateAffaire files={files} onCancel={() => setFiles([])} />;
  if (!empty) return <>{head}{children}</>;
  return <>
    {head}
    <section className="max-w-4xl rounded-card border border-border bg-surface p-6 sm:p-8"
      onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); choose(event.dataTransfer.files); }}>
      <h2 className="text-lg font-semibold">Préparer votre première affaire</h2>
      {engineer && <p className="mt-2 text-sm text-muted-foreground">Aucune affaire ne vous est affectée. Demandez l&apos;affectation à un administrateur.</p>}
      <ul className="my-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
        {examples.map(([Icon, name, purpose]) => (
          <li key={name} className="min-w-0 text-sm">
            <Icon aria-hidden="true" className="mb-2 size-6 text-primary" />
            <strong className="block">{name}</strong>
            <span className="text-muted-foreground">{purpose}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-4 rounded-control border border-dashed border-border-strong bg-surface-subtle p-4">
        <input hidden ref={input} type="file" multiple accept={AFFAIRE_INTAKE_ALLOWED_EXTENSIONS.map(ext => "." + ext).join(",")}
          onChange={event => { choose(event.target.files); event.target.value = ""; }} />
        <Button onClick={() => input.current?.click()}><UploadCloud aria-hidden="true" />Déposer les pièces</Button>
        <span className="text-sm text-muted-foreground">ou glissez vos fichiers ici - 50 Mo par fichier</span>
        <Link prefetch={false} href="/dashboard/affaires/new" className={buttonVariants({ variant: "outline" })}>Créer sans fichier</Link>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
    </section>
  </>;
}
