import { DEFAULT_ROLES, type Action, type Role } from "@/lib/auth/role-policy";

// Existing workflow fixtures represent organisations without a customised
// policy. Keep their RPC transcripts specific to the business call under test.
export async function readRolePolicy() {
  return { installed: true, revision: 0, roles: DEFAULT_ROLES };
}

export async function roleAllows(context: { tenantRole: Role }, action: Action) {
  return DEFAULT_ROLES[context.tenantRole][action];
}
