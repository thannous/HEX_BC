"use client";

import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { ExternalLinkIcon } from "lucide-react";

import { aiAccessErrorMessage } from "@/components/ai/ai-access-api";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

// What the key entries of « Mon profil › Accès IA » share, whoever the key's provider is: one request at a time and what
// came of it, the masked field, « Vérifier et enregistrer », « Remplacer », « Retirer ».

export const keyLinkClass = "inline-flex min-h-11 items-center gap-2 rounded-tag text-sm font-medium text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** A page of the provider, in another tab. */
export function ProviderLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={cn(keyLinkClass, className)}>
      {children}
      <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
    </a>
  );
}

/** `revoke`: the key has just been removed, and stays valid at its provider. */
export type KeyMessage = { text: string; revoke?: boolean };

/** `onFailure` may say the failure in its own words. */
export function useKeyRequest(onFailure?: (cause: unknown) => string | void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<KeyMessage | null>(null);
  /** The button just used is disabled, or gone: the focus goes to `next` once it is drawn and enabled, by default back to it. */
  const used = useRef<HTMLElement | null>(null);
  const next = useRef<string | null>(null);
  useEffect(() => {
    const target = next.current ? document.getElementById(next.current) : used.current;
    if (!target || target.matches(":disabled")) return;
    const held = document.activeElement;
    // Unless the member went elsewhere in the meantime.
    if (!held || held === document.body || held === used.current) target.focus();
    used.current = null;
    next.current = null;
  });

  function focusNext(id: string) {
    used.current ??= document.activeElement as HTMLElement | null;
    next.current = id;
  }

  function clear() {
    setError(null);
    setMessage(null);
  }

  /** A failure gives the focus to `retryId`, or back to the button used. */
  async function run(effect: () => Promise<void>, retryId?: string) {
    used.current = document.activeElement as HTMLElement | null;
    next.current = null;
    setBusy(true);
    clear();
    try {
      await effect();
    } catch (cause) {
      setError(onFailure?.(cause) ?? aiAccessErrorMessage(cause));
      if (retryId) focusNext(retryId);
    } finally {
      setBusy(false);
    }
  }

  return { busy, error, message, setMessage, clear, run, focusNext };
}

/** With `scroll-mb-20`: clear of the bottom bar of a small screen. */
const reveal = (refusal: HTMLElement | null) => refusal?.scrollIntoView({ block: "nearest" });

/** The key to type: never filled by the page, nor kept by the browser. Without a label, the entry's title names it. */
export function KeyField({ id, label, titleId, error, help, onEnter, ...props }: Omit<ComponentProps<typeof Input>, "id"> & {
  id: string; label: string | null; titleId: string; error: string | null; help: ReactNode; /** Only for what costs nothing. */ onEnter?: () => void;
}) {
  return (
    <div className="space-y-2">
      {label ? <FieldLabel htmlFor={id}>{label}</FieldLabel> : null}
      <Input id={id} type="password" autoComplete="off" spellCheck={false} aria-labelledby={label ? undefined : titleId}
        aria-describedby={error ? `${id}-error ${id}-help` : `${id}-help`}
        onKeyDown={(event) => { if (event.key === "Enter" && event.currentTarget.value.trim()) onEnter?.(); }} {...props} />
      {error ? <Alert id={`${id}-error`} ref={reveal} variant="danger" className="scroll-mb-20">{error}</Alert> : null}
      <p id={`${id}-help`} className="text-xs text-muted-foreground">{help}</p>
    </div>
  );
}

export function KeySaveActions({ busy, typed, onSave, onCancel }: { busy: boolean; typed: boolean; onSave: () => void; onCancel: (() => void) | null }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" disabled={busy || !typed} loading={busy} onClick={onSave}>Vérifier et enregistrer</Button>
      {onCancel ? <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>Annuler</Button> : null}
    </div>
  );
}

/** What can be done with a saved key; `children` come first. A removal is asked twice. */
export function SavedKeyActions({ provider, replaceId, busy, onReplace, onRemove, children }: {
  provider: string; replaceId: string; busy: boolean; onReplace: (() => void) | null; onRemove: () => void; children?: ReactNode;
}) {
  /** Null until asked: « Retirer » takes the focus only when it comes back. */
  const [confirming, setConfirming] = useState<boolean | null>(null);
  if (confirming) {
    return (
      <Alert variant="warning">
        <div className="space-y-2">
          <p>{`Retirer la clé de MergeOne ? Aucun nouvel appel ne l’utilisera. Elle restera valable chez ${provider} tant que vous ne l’y révoquez pas.`}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="danger" disabled={busy} onClick={onRemove}>Retirer la clé</Button>
            <Button type="button" variant="ghost" autoFocus disabled={busy} onClick={() => setConfirming(false)}>Annuler</Button>
          </div>
        </div>
      </Alert>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      {children}
      {onReplace ? <Button id={replaceId} type="button" variant="outline" disabled={busy} onClick={onReplace}>Remplacer</Button> : null}
      {/* Alone, without a frame, it would look indented. */}
      <Button type="button" variant={onReplace || children ? "ghost" : "outline"} className="text-danger hover:text-danger" disabled={busy}
        autoFocus={confirming === false} onClick={() => setConfirming(true)}>Retirer</Button>
    </div>
  );
}

/** Once a removal is done. */
export const KEY_REMOVED: KeyMessage = { text: "Clé retirée de MergeOne. Un appel déjà envoyé peut encore être facturé.", revoke: true };

export function KeyOutcome({ id, error, message, provider, keysUrl }: {
  id: string; error: string | null; message: KeyMessage | null; provider: string; keysUrl: string;
}) {
  return (
    <>
      {error ? <Alert variant="danger" className="mt-4">{error}</Alert> : null}
      {message ? (
        <Alert id={id} tabIndex={-1} variant="info" className="mt-4">
          <div className="space-y-1">
            <p>{message.text}</p>
            {message.revoke ? <ProviderLink href={keysUrl}>{`Révoquer la clé chez ${provider}`}</ProviderLink> : null}
          </div>
        </Alert>
      ) : null}
    </>
  );
}
