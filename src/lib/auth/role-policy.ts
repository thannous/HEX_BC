import type { Database } from "@/types/database";

export type Role = Database["public"]["Enums"]["tenant_role"];
export const ROLES = ["admin", "director", "engineer", "viewer"] as const;
export const SCOPES = ["none", "own", "all"] as const;
export type Scope = (typeof SCOPES)[number];
export const SCOPE_NAMES = { none: "Aucune", own: "Mes affaires", all: "Toutes" } as const;

export const ACTIONS = {
  assign: "Affecter le chiffrage",
  create: "Créer une affaire",
  remove: "Supprimer une affaire en brouillon",
  dossier: "Gérer les dépôts de dossiers et ZIP",
  approve: "Statuer sur les demandes de validation",
  send: "Envoyer un devis par e-mail",
} as const;
export type Action = keyof typeof ACTIONS;
export const ACTION_KEYS = Object.keys(ACTIONS) as Action[];
export type Rights = Record<Action, boolean> & { name: string; open: Scope; edit: Scope };
export type RolePolicy = Record<Role, Rights>;
export type PolicySnapshot = { revision: number; roles: RolePolicy };
export const DEFAULT_ROLES: RolePolicy = {
  admin: { name: "Administrateur", open: "all", edit: "all", assign: true, create: true, remove: true, dossier: true, approve: true, send: true },
  director: { name: "Directeur", open: "all", edit: "none", assign: false, create: false, remove: false, dossier: false, approve: true, send: false },
  engineer: { name: "Ingénieur", open: "own", edit: "own", assign: false, create: true, remove: true, dossier: true, approve: false, send: true },
  viewer: { name: "Lecteur", open: "own", edit: "none", assign: false, create: false, remove: false, dossier: false, approve: false, send: false },
};

export function inScope(scope: Scope, owner: boolean) {
  return scope === "all" || (owner && scope === "own");
}

// Business workflows retain their native eligibility and their own project checks.
// Delegating metadata edits or allocation must never grant access to prices.
export function canOpen(role: Role, scope: Scope) {
  return SCOPES.indexOf(scope) <= SCOPES.indexOf(DEFAULT_ROLES[role].open);
}

export function eligible(role: Role, action: Action) {
  return action === "assign" ? canOpen(role, "all") : DEFAULT_ROLES[role][action];
}

export function available(role: Role, row: Rights, action: Action) {
  return eligible(role, action) && row.open !== "none" &&
    ((action !== "assign" && action !== "approve") || row.open === "all");
}

export function withScope(role: Role, rights: Rights, open: Scope): Rights {
  if (!canOpen(role, open)) return rights;
  const next = { ...rights, open };
  if (SCOPES.indexOf(next.edit) > SCOPES.indexOf(open)) next.edit = open;
  for (const action of ACTION_KEYS) if (!available(role, next, action)) next[action] = false;
  return next;
}

export function nameIssue(roles: RolePolicy): string | null {
  const names = ROLES.map((k) => roles[k].name.normalize("NFC").trim().toLocaleLowerCase("fr"));
  if (names.some((n) => !n || Array.from(n).length > 40 || /[\p{Cc}\p{Cf}]/u.test(n)))
    return "Chaque profil doit avoir un nom de 1 à 40 caractères visibles.";
  if (new Set(names).size !== names.length) return "Donnez un nom différent à chaque profil.";
  return null;
}

export function changes(previous: RolePolicy, next: RolePolicy) {
  return ROLES.flatMap((role) => {
    const before = previous[role], after = next[role], lines: string[] = [];
    if (before.name !== after.name) lines.push(before.name + " → " + after.name);
    for (const key of ["open", "edit"] as const) {
      if (before[key] !== after[key]) lines.push(after.name + " · " +
        (key === "open" ? "Ouvrir" : "Modifier la fiche") + " · " +
        SCOPE_NAMES[before[key]] + " → " + SCOPE_NAMES[after[key]]);
    }
    for (const key of ACTION_KEYS) {
      if (before[key] !== after[key]) lines.push(after.name + " · " + ACTIONS[key] +
        (after[key] ? " · autorisé" : " · retiré"));
    }
    return lines;
  });
}
export function policyOf(profile?: { rolePolicy?: RolePolicy } | null) {
  return profile?.rolePolicy ?? DEFAULT_ROLES;
}

export function allows(profile: { tenant_role: Role | null; rolePolicy?: RolePolicy } | null | undefined, action: Action) {
  return !!profile?.tenant_role && policyOf(profile)[profile.tenant_role]?.[action] === true;
}
