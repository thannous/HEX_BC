"use client";

import { useEffect, useId, useState } from "react";

import { AiAccessApiError, aiAccessErrorMessage, claudeKeyApi } from "@/components/ai/ai-access-api";
import { KEY_REMOVED, KeyField, KeyOutcome, KeySaveActions, ProviderLink, SavedKeyActions, useKeyRequest } from "@/components/ai/KeyEntryParts";
import { currentPageUrl, isKeyEntryPage } from "@/components/ai/page-address";
import { PageSection } from "@/components/layout/page-section";
import { Alert } from "@/components/ui/alert";
import type { ClaudeKeyView } from "@/lib/ai/access/claude-key-offer";

// « Clé API Claude » in « Mon profil › Accès IA », under the OpenAI key and under the same rules (ApiKeyAccessEntry). The page
// mounts it only for a company that reads with Claude, or for a key left once that is closed: it then offers the removal alone.

const CLAUDE_KEYS_URL = "https://platform.claude.com/keys/api-keys";
const TITLE_ID = "section-cle-api-claude";
/** The usual sentence sends the member here, to replace a key that may be the one in service. */
const REFUSED = "Claude a refusé cette clé. Vérifiez qu’elle est copiée en entier et toujours active.";

export function ClaudeKeyEntry({ className, saidAbove = null }: { className?: string; /** Why the OpenAI entry cannot be used, if so. */ saidAbove?: string | null }) {
  const id = useId();
  const [state, setState] = useState<ClaudeKeyView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [candidate, setCandidate] = useState("");
  const [replacing, setReplacing] = useState(false);
  const { busy, error, message, setMessage, clear, run, focusNext } = useKeyRequest((cause) => {
    if (cause instanceof AiAccessApiError && cause.code === "AI_KEY_REFUSED") return REFUSED;
  });

  useEffect(() => {
    void claudeKeyApi.state().then(setState).catch((cause: unknown) => {
      // 404: closed since the page was served. Nothing is drawn.
      if (!(cause instanceof AiAccessApiError && cause.status === 404)) setLoadError(aiAccessErrorMessage(cause));
    });
  }, []);

  const section = { variant: "plain", headingLevel: 3, id: TITLE_ID, title: "Clé API Claude", className } as const;
  if (loadError) return <PageSection {...section}><Alert variant="danger">{loadError}</Alert></PageSection>;
  if (!state) return null;
  if (state.status === "unavailable") {
    if (state.message === saidAbove) return null;
    return <PageSection {...section}><p className="text-sm text-muted-foreground">{state.message}</p></PageSection>;
  }

  const saved = state.status === "saved" ? state.connection : null;
  // Drawn once the state is read, so in the browser only.
  const mayType = !state.closed && isKeyEntryPage(currentPageUrl());
  // The OpenAI entry, just above, already says where to open MergeOne to type a key.
  if (!saved && !mayType && !message) return null;
  const typing = mayType && (!saved || replacing);

  function save() {
    void run(async () => {
      setState(await claudeKeyApi.save(candidate));
      setCandidate("");
      setReplacing(false);
      focusNext(`${id}-saved`);
    }, `${id}-key`);
  }

  return (
    <PageSection {...section}>
      {state.status === "empty" && state.notice ? <Alert variant="warning">{state.notice}</Alert> : null}

      {saved ? (
        <div className="space-y-2 text-sm">
          <p id={`${id}-saved`} tabIndex={-1} role="status" className="w-fit rounded-tag text-foreground">{`Clé •••• ${saved.suffix} vérifiée et enregistrée sur cette machine.`}</p>
          {state.closed ? <p className="text-muted-foreground">Cette clé ne sert plus : la lecture par Claude est fermée pour votre entreprise.</p> : null}
        </div>
      ) : null}

      {typing ? (
        <div className="mt-4 space-y-4">
          <KeyField id={`${id}-key`} name="claude-api-key" label={replacing ? "Nouvelle clé" : null} titleId={TITLE_ID} placeholder="sk-ant-…"
            value={candidate} disabled={busy} error={error} onEnter={save} onChange={(event) => setCandidate(event.target.value)}
            help={replacing ? "La clé actuelle reste en service tant que la nouvelle n’est pas vérifiée."
              : "Sert à la lecture des plans par Claude, facturée sur votre compte Claude. Créez une clé dans la console Claude, limitée à un espace de travail avec un plafond de dépense. La vérification est gratuite."} />
          <KeySaveActions busy={busy} typed={Boolean(candidate.trim())} onSave={save}
            // With its refusal, which would now seem to be about the saved key.
            onCancel={replacing ? () => { setReplacing(false); setCandidate(""); clear(); focusNext(`${id}-replace`); } : null} />
        </div>
      ) : null}

      {saved && !replacing ? (
        <div className="mt-4">
          <SavedKeyActions provider="Claude" replaceId={`${id}-replace`} busy={busy}
            onReplace={mayType ? () => { setReplacing(true); clear(); focusNext(`${id}-key`); } : null}
            onRemove={() => void run(async () => {
              setState(await claudeKeyApi.remove());
              setMessage(KEY_REMOVED);
              focusNext(`${id}-outcome`);
            })} />
        </div>
      ) : null}

      <KeyOutcome id={`${id}-outcome`} error={typing ? null : error} message={message} provider="Claude" keysUrl={CLAUDE_KEYS_URL} />

      {message?.revoke ? null : <ProviderLink href={CLAUDE_KEYS_URL} className="mt-2">Ouvrir la console Claude</ProviderLink>}
    </PageSection>
  );
}
