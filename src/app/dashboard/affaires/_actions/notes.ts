"use server";

import { z } from "zod";
import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { inScope, policyOf } from "@/lib/auth/role-policy";

const scope = z.object({ projectId: z.string().uuid(), viewerId: z.string().uuid(), kind: z.enum(["internal", "pricing"]).optional() });
const update = scope.extend({ body: z.string().max(20_000), revision: z.string().uuid().nullable() });
export type AffaireNotes = { body: string; revision: string | null };
type Result = { status: "ok" | "conflict"; notes: AffaireNotes } | { status: "error"; message: string };

export type NoteKind = NonNullable<z.infer<typeof scope>["kind"]>;

// Older clients can only read and update the original internal notes.
function notesTable(kind?: NoteKind) {
  return kind === "pricing" ? "affaire_pricing_notes" : "affaire_notes";
}

async function availableNotes({ context, project }: AffaireAccess, kind?: NoteKind): Promise<AffaireNotes> {
  const { data, error } = await context.supabase.from(notesTable(kind)).select("body, revision")
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).maybeSingle();
  if (error) throw error;
  return data ?? { body: "", revision: null };
}

export async function readAffaireNotesAction(input: z.infer<typeof scope>): Promise<Result> {
  const parsed = scope.safeParse(input);
  const failure = { status: "error", message: "Impossible de charger les notes de cette affaire." } as const;
  if (!parsed.success) return failure;
  try {
    const access = await requireAffaireAccess(parsed.data.projectId, "read");
    if (access.context.userId !== parsed.data.viewerId) return failure;
    return { status: "ok", notes: await availableNotes(access, parsed.data.kind) };
  } catch {
    return failure;
  }
}

export async function saveAffaireNotesAction(input: z.infer<typeof update>): Promise<Result> {
  const parsed = update.safeParse(input);
  if (!parsed.success) return { status: "error", message: "Notes invalides. Vérifiez la limite de 20 000 caractères." };
  const { projectId, viewerId, revision, body, kind } = parsed.data;
  const failure = { status: "error", message: "Enregistrement impossible. Votre saisie reste à l’écran." } as const;
  try {
    // Like the fiche, the edit can be delegated even when the estimate is read-only.
    const access = await requireAffaireAccess(projectId, "read");
    const { context, project } = access;
    if (context.userId !== viewerId || !inScope(policyOf(context)[context.tenantRole].edit, project.user_id === context.userId)) {
      return { status: "error", message: "Votre accès a changé. Copiez votre saisie avant de recharger l’affaire." };
    }
    const table = context.supabase.from(notesTable(kind));
    const write = revision === null
      ? table.insert({ tenant_id: context.tenantId, project_id: projectId, body })
      : table.update({ body }).eq("tenant_id", context.tenantId).eq("project_id", projectId).eq("revision", revision);
    const { data, error } = await write.select("body, revision").maybeSingle();
    if (error && error.code !== "23505") return failure;
    if (data) return { status: "ok", notes: data };

    // Racing first inserts and stale updates both leave the other writer's text intact.
    const latest = await availableNotes(access, kind);
    if (!latest.revision || latest.revision === revision) return failure;
    return { status: latest.body === body ? "ok" : "conflict", notes: latest };
  } catch {
    return failure;
  }
}
