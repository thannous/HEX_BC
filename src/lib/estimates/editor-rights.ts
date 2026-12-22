import { canWriteEstimateWorkflows } from "@/lib/estimates/write-role";
import type { UserProfile } from "@/lib/auth/user-context";

/** `role` is held on the platform, `tenant_role` in the active company: the server checks writes on the second. */
type EditorProfile = Pick<UserProfile, "role" | "tenant_role">;

/**
 * What the editor offers a member, from the same role as the answer they would get from the server.
 * It opens nothing: the routes and the database decide again on every request.
 */
export function estimateEditorRights(profile: EditorProfile | null | undefined) {
  const isCompanyAdmin = profile?.tenant_role === "admin";
  return {
    /** The server refuses their writes: they consult, without tools and without the draft lock. */
    isConsultationOnly: profile ? !canWriteEstimateWorkflows(profile.tenant_role) : false,
    /** Taking the lock from someone else, or sending in spite of the blockers. */
    isCompanyAdmin,
    /** The journal is read under its own policy, which also accepts the platform's administrators. */
    canReadJournal: isCompanyAdmin || profile?.role === "admin",
  };
}
