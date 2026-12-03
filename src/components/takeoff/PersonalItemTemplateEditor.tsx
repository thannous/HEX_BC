"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { deletePersonalTemplateAction, savePersonalTemplateAction } from "@/app/dashboard/takeoff/gabarits/actions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { type ItemTemplateDefinition, itemTemplateDefinitionSchema } from "@/lib/takeoff/item-template";
import { ItemTemplateFamilies } from "./ItemTemplateFamilies";

const path = "/dashboard/takeoff/gabarits";

export function PersonalItemTemplateEditor({ tenantId, target, initialDefinition }: {
  tenantId: string;
  target: { id: string; revision: number } | null;
  initialDefinition: ItemTemplateDefinition;
}) {
  const router = useRouter();
  const [definition, setDefinition] = useState(initialDefinition);
  const creationIntent = useRef<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const validation = itemTemplateDefinitionSchema.safeParse(definition);
  const dirty = !target || JSON.stringify(initialDefinition) !== JSON.stringify(definition);

  function submit(operation: "save" | "delete") {
    setError(null);
    if (!target && !creationIntent.current) creationIntent.current = crypto.randomUUID();
    startTransition(async () => {
      try {
        const result = operation === "delete"
          ? await deletePersonalTemplateAction(tenantId, target)
          : await savePersonalTemplateAction(tenantId, target, definition, creationIntent.current);
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        router.replace(path);
      } catch {
        setError("Impossible de joindre le serveur. Rechargez vos gabarits pour vérifier l’enregistrement.");
      }
    });
  }

  return (
    <section aria-label="Édition du gabarit personnel" className="space-y-5">
      <fieldset disabled={pending} className="min-w-0 space-y-5">
        <Field>
          <FieldLabel htmlFor="personal-template-title">Nom du gabarit</FieldLabel>
          <Input id="personal-template-title" value={definition.title} maxLength={120} required
            onChange={event => setDefinition({ ...definition, title: event.target.value })} />
        </Field>
        <ItemTemplateFamilies definition={definition} setDefinition={setDefinition} />
      </fieldset>
      {!validation.success && definition.title.trim() && <p className="text-sm text-muted-foreground" role="status">
        {validation.error.issues[0]?.message}
      </p>}
      {error && <Alert variant="danger"><AlertDescription>{error}</AlertDescription></Alert>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={pending || !dirty || !validation.success || confirmDelete}
          onClick={() => submit("save")}>Enregistrer mon gabarit</Button>
        <Link href={path} className={buttonVariants({ variant: "ghost" })}>Annuler</Link>
        {target && !confirmDelete && <Button type="button" variant="danger" disabled={pending}
          onClick={() => setConfirmDelete(true)}>Supprimer mon gabarit</Button>}
      </div>
      {confirmDelete && <section aria-label="Confirmer la suppression du gabarit" className="space-y-3 rounded-control border p-4">
        <p>Supprimer « {initialDefinition.title} » de vos gabarits ? Les listes déjà créées dans les affaires conservent leurs postes.</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="danger-solid" disabled={pending} onClick={() => submit("delete")}>Confirmer la suppression</Button>
          <Button type="button" variant="outline" disabled={pending} onClick={() => setConfirmDelete(false)}>Conserver le gabarit</Button>
        </div>
      </section>}
    </section>
  );
}
