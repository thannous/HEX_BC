"use server";

import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import { pageIdentity, type Page } from "@/lib/takeoff/reperage/model";
import { inspectSheet, pageUrl, readReperage, writeError } from "@/lib/takeoff/reperage/server";
import type { Json } from "@/types/database";

export async function loadReperage(project: string) {
  return runSafeTakeoffAction(() => readReperage(z.uuid().parse(project)));
}
export async function reperagePageUrl(project: string, building: string, page: Page) {
  return runSafeTakeoffAction(() => pageUrl(z.uuid().parse(project), building, pageIdentity.parse(page)));
}
export async function inspectReperageSheet(project: string, building: string, page: Page) {
  return runSafeTakeoffAction(() => inspectSheet(z.uuid().parse(project), building, pageIdentity.parse(page)));
}
export async function writeReperage(
  project: string,
  building: string,
  kind: "marks" | "calages",
  ops: Json[],
  stack: number,
  register: number,
) {
  return runSafeTakeoffAction(async () => {
    const ctx = await getAuthenticatedContext();
    const args = {
      p_project_id: z.uuid().parse(project),
      p_ops: ops,
      p_stack_revision: stack,
      p_register_revision: register,
    };
    const { error } =
      kind === "marks"
        ? await ctx.supabase.rpc("apply_takeoff_vertical_marks", args)
        : await ctx.supabase.rpc("apply_takeoff_page_calages", { ...args, p_building: building });
    if (error) throw writeError(error);
    return readReperage(project, ctx);
  });
}
