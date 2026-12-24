"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import { z } from "zod";
import { PageSection } from "@/components/layout/page-section";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  driveConnectionStateSchema,
  driveGrantReleaseSchema,
  driveRemovalNotice,
  DRIVE_OAUTH_OUTCOMES,
  type DriveOAuthOutcome,
  type DriveConnectionRequest,
} from "@/lib/affaires/google-drive/contracts";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { openGooglePicker } from "./google-picker";

type State = z.infer<typeof driveConnectionStateSchema>;
const endpoint = "/api/google-drive/connection";
async function result(response: Response) {
  const payload = z
    .object({
      ok: z.boolean(),
      data: z.unknown().optional(),
      error: z.object({ message: z.string() }).passthrough().optional(),
    })
    .parse(await response.json());
  if (!response.ok || !payload.ok)
    throw new Error(
      payload.error?.message ?? "La demande Google Drive a échoué.",
    );
  return payload.data;
}
export function GoogleDriveConnectionCard() {
  const id = useId();
  const [state, setState] = useState<State>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [file, setFile] = useState<{ id: string; name: string }>();
  const [content, setContent] = useState("");
  const [newName, setNewName] = useState("");
  const lifetime = useRef<AbortController | undefined>(undefined);
  const loadedGrant = useRef<string | undefined>(undefined);
  const draftFileId = useRef<string | undefined>(undefined);
  const load = useCallback(async (signal?: AbortSignal) => {
    const data = driveConnectionStateSchema.parse(
      await result(await fetch(endpoint, { cache: "no-store", signal })),
    );
    if (!signal?.aborted) {
      setState(data);
      const grant = data.connection ? `${data.connection.id}:${data.connection.grantVersion}` : undefined;
      if (loadedGrant.current !== grant) {
        setFile(undefined);
      }
      loadedGrant.current = grant;
    }
    return data;
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get("drive");
    if (outcome && outcome in DRIVE_OAUTH_OUTCOMES) {
      setNotice(DRIVE_OAUTH_OUTCOMES[outcome as DriveOAuthOutcome]);
      params.delete("drive");
      params.delete("driveConnection");
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${params.size ? `?${params}` : ""}`,
      );
    }
    void load(controller.signal).catch((cause) => {
      if (!controller.signal.aborted)
        setError(userErrorMessage(cause, "Impossible de lire la connexion Drive."));
    });
    return () => controller.abort();
  }, [load]);
  async function post(body: DriveConnectionRequest) {
    return result(
      await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: lifetime.current?.signal,
      }),
    );
  }
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
    } catch (cause) {
      if (!lifetime.current?.signal.aborted) {
        setError(userErrorMessage(cause, "Action interrompue."));
        await load(lifetime.current?.signal).catch(() => undefined);
      }
    } finally {
      if (!lifetime.current?.signal.aborted) setBusy(false);
    }
  }
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const account = state?.connection;
  const grant = account && `${account.id}:${account.grantVersion}`;
  const pickerRead = state?.pickerRead === true;
  const writingEnabled = Boolean(account?.writeEnabled && !pickerRead);
  const own = account
    ? { connectionId: account.id, grantVersion: account.grantVersion }
    : undefined;
  const connect = (purpose: "read" | "write") =>
    `/api/google-drive/oauth/start?returnTo=%2Fdashboard%2Fprofile&purpose=${purpose}`;
  async function selectFile() {
    if (!own) return;
    const picker = z
      .object({
        accessToken: z.string(),
        apiKey: z.string(),
        projectNumber: z.string(),
      })
      .parse(await post({ action: "picker", ...own }));
    const files = await openGooglePicker({
      ...picker,
      signal: lifetime.current?.signal,
    });
    if (files.length > 1)
      throw new Error("Choisissez un seul fichier pour cette opération.");
    if (!files[0]) return;
    setFile(files[0]);
    if (draftFileId.current !== files[0].id) {
      setContent("");
      setNewName(files[0].name);
    }
    draftFileId.current = files[0].id;
  }
  async function write(action: "comment" | "rename") {
    if (!own || !file) return;
    try {
      await post(
      action === "comment"
        ? { action, ...own, fileId: file.id, content }
        : { action, ...own, fileId: file.id, name: newName },
      );
    } catch (cause) {
      throw new Error(
        `${userErrorMessage(cause, "Réponse interrompue.", "Réponse interrompue.")} Vérifiez le fichier dans Google Drive avant de réessayer.`,
        { cause },
      );
    }
    if (action === "rename") setFile({ ...file, name: newName.trim() });
    setNotice("Opération enregistrée dans Google Drive.");
    if (action === "comment") setContent("");
  }
  return (
    <PageSection
      title="Google Drive"
      actions={
        state && (
          <IconButton
            label="Actualiser"
            icon={<RefreshCwIcon aria-hidden="true" />}
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await load(lifetime.current?.signal);
              })
            }
          />
        )
      }
    >
      {error && <Alert variant="danger" className="mb-4">{error}</Alert>}
      {state?.enabled && (
        <p className="mb-4 text-sm leading-normal text-muted-foreground">
          {pickerRead
            ? "Google autorise la gestion des fichiers que vous ouvrez avec MergeOne. Dans ce mode, MergeOne les consulte et les lie à vos affaires."
            : "La lecture autorisée par Google porte sur tout le Drive accessible au compte."}{" "}
          Les pièces choisies peuvent être partagées avec les membres de l’affaire, copiées pour l’import ou le
          métré, et analysées par le fournisseur d’IA configuré.{" "}
          <a className="text-primary underline" href="/confidentialite">Politique de confidentialité</a>{" · "}
          <a className="text-primary underline" href="/suppression-des-donnees">Options de suppression</a>
        </p>
      )}
      {notice && (
        <p role="status" className="mb-4 text-sm text-foreground">
          {notice}
        </p>
      )}
      {!state ? (
        <p role="status">Chargement de la connexion…</p>
      ) : (
        <>
          {!state.enabled && (
            <p className="mb-4 text-sm text-muted-foreground">
              Google Drive n’est pas encore configuré. Contactez un administrateur.
            </p>
          )}
          {!account ? (
            state.enabled && (
              <a
                className={buttonVariants({ variant: "outline" })}
                href={connect("read")}
              >
                Connecter Google Drive
              </a>
            )
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="break-all text-sm font-medium">{account.email}</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {account.status === "reconnect_required"
                      ? "À reconnecter"
                      : pickerRead
                        ? "Fichiers sélectionnés"
                        : writingEnabled
                          ? "Lecture et écriture"
                          : "Lecture seule"}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Connecté le{" "}
                    {new Date(account.connectedAt).toLocaleDateString("fr-FR")}
                  </p>
                </div>
                <AlertDialog open={removeTarget === grant} onOpenChange={open => setRemoveTarget(open ? grant! : null)}>
                  <AlertDialogTrigger render={<Button variant="ghost" size="sm" className="text-danger hover:text-danger" disabled={busy} />}>
                    Retirer le compte Google
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Retirer ce compte de toutes les affaires ?</AlertDialogTitle>
                      <AlertDialogDescription>
                        Les pièces liées avec {account.email} ne pourront plus être lues depuis Drive, y compris par vos collègues.
                        Les liens et les copies restent dans les affaires. Il faudra sélectionner à nouveau les fichiers pour les rattacher.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Annuler</AlertDialogCancel>
                      <AlertDialogAction variant="danger-solid" disabled={busy} onClick={() => {
                        setRemoveTarget(null);
                        void run(async () => {
                          const release = driveGrantReleaseSchema.parse(await post({ action: "disconnect", ...own! }));
                          await load(lifetime.current?.signal);
                          setNotice(`${driveRemovalNotice(`Compte ${account.email}`, release)} Les liens et copies restent dans les affaires.`);
                        });
                      }}>
                        Confirmer le retrait
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
              {!pickerRead && (
                <p className="text-sm text-muted-foreground">
                  Avec l’écriture, Google autorise aussi à modifier et supprimer les fichiers choisis, selon vos
                  droits. MergeOne se limite à les commenter et à les renommer.
                </p>
              )}
              {writingEnabled && (
                <p className="text-sm text-muted-foreground">
                  Se reconnecter conserve l’écriture.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {state.enabled && (
                  <a
                    className={buttonVariants({ variant: "outline" })}
                    aria-disabled={busy}
                    href={busy ? undefined : connect("read")}
                  >
                    {pickerRead ? "Reconnecter Google Drive" : "Reconnecter la lecture"}
                  </a>
                )}
                {writingEnabled ? (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await post({ action: "disable_write", ...own! });
                        await load(lifetime.current?.signal);
                        setNotice(
                          "Écriture désactivée dans MergeOne. La lecture reste disponible.",
                        );
                      })
                    }
                  >
                    Revenir à la lecture seule
                  </Button>
                ) : (
                  state.writingAvailable &&
                  account.status === "active" && (
                    <a
                      className={buttonVariants({ variant: "outline" })}
                      aria-disabled={busy}
                      href={busy ? undefined : connect("write")}
                    >
                      Activer l’écriture
                    </a>
                  )
                )}
              </div>
              {!pickerRead && !writingEnabled && !state.writingAvailable && (
                <p className="text-sm text-muted-foreground">
                  L’écriture n’est pas encore configurée.
                </p>
              )}
              {writingEnabled && state.enabled && (
                <div className="space-y-4 border-t border-border-subtle pt-4">
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => void run(selectFile)}
                  >
                    Choisir un fichier à modifier
                  </Button>
                  {file && (
                    <>
                      <p className="break-all font-medium">{file.name}</p>
                      <div className="space-y-2">
                        <FieldLabel htmlFor={`${id}-comment`}>Commentaire</FieldLabel>
                        <Textarea
                          id={`${id}-comment`}
                          value={content}
                          maxLength={4000}
                          onChange={(event) => setContent(event.target.value)}
                          disabled={busy}
                        />
                      </div>
                      <Button
                        variant="outline"
                        disabled={busy || !content.trim()}
                        onClick={() => void run(() => write("comment"))}
                      >
                        Ajouter le commentaire
                      </Button>
                      <div className="space-y-2">
                        <FieldLabel htmlFor={`${id}-name`}>Nouveau nom</FieldLabel>
                        <Input
                          id={`${id}-name`}
                          value={newName}
                          maxLength={255}
                          onChange={(event) => setNewName(event.target.value)}
                          disabled={busy}
                        />
                      </div>
                      <Button
                        variant="outline"
                        disabled={
                          busy || !newName.trim() || newName === file.name
                        }
                        onClick={() => void run(() => write("rename"))}
                      >
                        Renommer dans Drive
                      </Button>
                    </>
                  )}
                </div>
              )}
              <a
                className="text-sm text-primary underline"
                href="https://myaccount.google.com/permissions"
                target="_blank"
                rel="noreferrer"
              >
                Gérer les autorisations dans Google
              </a>
              <p className="text-xs text-muted-foreground">Révoquer MergeOne dans Google peut aussi couper les autres connexions de ce compte à l’application.</p>
            </div>
          )}
        </>
      )}
    </PageSection>
  );
}
