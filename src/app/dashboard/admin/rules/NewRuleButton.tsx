"use client";

import { useState, useTransition, type FormEvent } from "react";
import { PlusIcon } from "lucide-react";

import { FormDialog } from "@/components/admin/FormDialog";
import { useToast } from "@/components/feedback/toast-provider";
import { Button } from "@/components/ui/button";
import { OUTCOME_UNKNOWN_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";

import { RuleFields, type RuleOptions, type RuleValues } from "./RuleFields";

/** « Nouvelle règle » of the page's header, and the form it opens. */
export function NewRuleButton({ defaults, options, createAction }: Readonly<{
  defaults: RuleValues;
  options: RuleOptions;
  createAction: (formData: FormData) => Promise<void>;
}>) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function close() {
    setOpen(false);
    setError(null);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      try {
        await createAction(data);
        close();
        toast.success({ title: "Règle ajoutée." });
      } catch (failure) {
        setError(userErrorMessage(failure, "Impossible d’ajouter la règle.", OUTCOME_UNKNOWN_MESSAGE));
      }
    });
  }

  return (
    <>
      <Button leftIcon={<PlusIcon aria-hidden="true" />} onClick={() => setOpen(true)}>Nouvelle règle</Button>
      <FormDialog open={open} onClose={close} title="Nouvelle règle" submitLabel="Ajouter la règle" pending={pending}
        error={error} onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <RuleFields values={defaults} options={options} />
      </FormDialog>
    </>
  );
}
