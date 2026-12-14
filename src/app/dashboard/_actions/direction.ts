"use server";

import { z } from "zod";
import { ROLES } from "@/lib/auth/role-policy";
import { revalidatePath } from "next/cache";

import {
  assignDirectionProjectOwner,
  listDirectionOwnerOptions,
  updateDirectionAlertStatus,
} from "@/lib/direction/server";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { ApiError } from "@/lib/http/api-error";
import { UUID_PATTERN } from "@/lib/value-guards";
import type { TakeoffRiskStatus } from "@/lib/takeoff/types";

export async function readDirectionProjectOwnerAction(projectId: string) {
  if (!UUID_PATTERN.test(projectId)) throw new Error("Affaire introuvable.");
  const { project, context } = await requireAffaireAccess(projectId, "read");
  if (context.rolePolicy) {
    const { data, error } = await context.supabase.rpc("read_affaire_assignment", {
      p_tenant_id: context.tenantId, p_project_id: projectId,
    });
    if (error) throw new Error("Responsable indisponible.");
    const member = z.object({ userId: z.string().uuid(), label: z.string(), role: z.enum(ROLES) });
    const details = z.object({
      current: member.extend({ role: z.enum(ROLES).nullable() }),
      candidates: z.array(member),
    }).parse(data);
    return { projectName: project.name, ...details };
  }
  if (context.tenantRole !== "admin" && context.tenantRole !== "director") {
    throw new Error("Affectation réservée à la direction et aux administrateurs.");
  }
  if (context.tenantRole === "director") {
    const { data } = await context.supabase.from("profiles").select("full_name").eq("id", project.user_id).maybeSingle();
    return {
      projectName: project.name,
      current: { userId: project.user_id, label: data?.full_name ?? "Responsable indisponible", role: null },
      candidates: [],
    };
  }
  const members = await listDirectionOwnerOptions();
  return {
    projectName: project.name,
    current: members.find((member) => member.userId === project.user_id) ?? {
      userId: project.user_id, label: "Responsable indisponible", role: null,
    },
    candidates: members.filter((member) => member.userId !== project.user_id &&
      (member.role === "engineer" || member.role === "admin")),
  };
}

export async function assignDirectionProjectOwnerAction(input: {
  projectId: string;
  ownerUserId: string;
  expectedOwnerUserId: string;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  if (![input.projectId, input.ownerUserId, input.expectedOwnerUserId].every((id) =>
    typeof id === "string" && UUID_PATTERN.test(id))) throw new Error("Affectation invalide.");
  try {
    await assignDirectionProjectOwner(input.projectId, input.ownerUserId, input.expectedOwnerUserId);
  } catch (error) {
    if (error instanceof ApiError && ["OWNER_LABOR_ROLE_MISMATCH", "OWNER_CHANGED"].includes(error.code)) {
      return { ok: false, message: error.message };
    }
    return { ok: false, message: "Affectation non confirmée. Vérifiez le responsable et vos droits avant de réessayer." };
  }
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/direction");
  revalidatePath("/dashboard/affaires");
  revalidatePath("/dashboard/estimates/list");
  revalidatePath(`/dashboard/affaires/${input.projectId}`);
  revalidatePath("/dashboard/approvals");
  return { ok: true };
}

export async function updateDirectionAlertStatusAction(input: {
  projectId: string;
  versionId: string;
  jobId: string;
  alertIds: string[];
  status: TakeoffRiskStatus;
  reviewNote?: string | null;
}): Promise<{ ok: true }> {
  await updateDirectionAlertStatus({
    jobId: input.jobId,
    versionId: input.versionId,
    alertIds: input.alertIds,
    status: input.status,
    reviewNote: input.reviewNote ?? null,
  });
  revalidatePath("/dashboard/direction");
  revalidatePath("/dashboard/approvals");
  revalidatePath(`/dashboard/affaires/${input.projectId}`);
  return { ok: true };
}
