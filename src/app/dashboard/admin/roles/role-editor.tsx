"use client";

import { useState, useTransition } from "react";
import { CheckIcon, LockKeyholeIcon, RotateCcwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  ACTION_KEYS, ACTIONS, available, canOpen, changes, DEFAULT_ROLES, eligible, nameIssue,
  ROLES, SCOPE_NAMES, SCOPES, withScope,
  type PolicySnapshot, type Rights, type Role, type RolePolicy, type Scope,
} from "@/lib/auth/role-policy";
import type { PolicyHistory } from "@/lib/auth/role-policy-server";
import { saveRoles } from "./actions";

const labelCell = "sticky left-0 z-10 bg-surface px-4 py-3 text-left font-medium";
const scopeRows = [["open", "Ouvrir les fiches"], ["edit", "Modifier la fiche"]] as const;

function History({ entries }: { entries: PolicyHistory }) {
  if (!entries.length) return null;
  return <details className="text-sm">
    <summary className="cursor-pointer text-muted-foreground">Historique des modifications</summary>
    <ol className="divide-y divide-border">
      {entries.slice(0, 10).map((entry, index) => {
        const previous = entries[index + 1]?.roles ?? DEFAULT_ROLES;
        return <li key={entry.revision} className="py-3">
          <div className="font-medium">{entry.by} · {new Date(entry.at).toLocaleString("fr-FR", {
            dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Paris",
          })}</div>
          <ul className="mt-1 text-muted-foreground">
            {changes(previous, entry.roles).map((line) => <li key={line}>{line}</li>)}
          </ul>
        </li>;
      })}
    </ol>
  </details>;
}

export function RoleEditor({ tenantId, policy, history }: {
  tenantId: string;
  policy: PolicySnapshot & { installed: boolean };
  history: PolicyHistory;
}) {
  const [draft, setDraft] = useState(policy.roles);
  const [mobileRole, setMobileRole] = useState<Role>("admin");
  const column = (role: Role) => role === mobileRole ? "" : "hidden md:table-cell";
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const diff = changes(policy.roles, draft);
  const issue = nameIssue(draft);
  const disabled = pending || (confirm && !policy.installed) || !!issue || !diff.length;

  function change(next: RolePolicy) {
    setDraft(next);
    setConfirm(false);
    setError(null);
  }
  function patch(role: Role, rights: Partial<Rights>) {
    change({ ...draft, [role]: { ...draft[role], ...rights } });
  }
  function save() {
    if (disabled) return;
    if (!confirm) return setConfirm(true);
    startTransition(async () => {
      try {
        const result = await saveRoles(tenantId, policy.revision, draft);
        setError(result.error);
      } catch {
        setError("Enregistrement non confirmé. Rechargez la page pour vérifier vos réglages.");
      }
    });
  }

  return <div className="space-y-4">
    {!policy.installed && <p role="status" className="rounded-control bg-secondary px-4 py-3 text-sm">
      Aperçu des réglages. Vous pouvez examiner vos changements. L’enregistrement sera disponible après la mise à jour de la base.
    </p>}
    <section className="rounded-card border border-border bg-surface shadow-card">
      <label className="block border-b border-border p-3 text-sm font-medium md:hidden">
        Profil à modifier
        <NativeSelect wrapperClassName="mt-1" value={mobileRole} onChange={(e) => setMobileRole(e.target.value as Role)}>
          {ROLES.map((role) => <option key={role} value={role}>
            {draft[role].name || DEFAULT_ROLES[role].name}
          </option>)}
        </NativeSelect>
      </label>
      <div role="region" aria-labelledby="permissions-title" tabIndex={0} className="overflow-x-auto rounded-t-card focus-visible:outline-ring">
        <table className="w-full table-fixed text-sm md:min-w-[54rem]">
          <caption id="permissions-title" className="sr-only">Droits sur les affaires par profil</caption>
          <thead>
            <tr className="align-bottom">
              <th scope="col" className={labelCell + " w-[46%] md:w-[26%]"}>Nom du profil</th>
              {ROLES.map((role) => <th key={role} scope="col" className={column(role) + " px-2 py-4 text-left"}>
                <label className="block">
                  {draft[role].name !== DEFAULT_ROLES[role].name &&
                    <span className="mb-1.5 block text-xs font-normal text-muted-foreground">{DEFAULT_ROLES[role].name}</span>}
                  <Input value={draft[role].name} maxLength={80} disabled={pending}
                    aria-label={"Nom du profil " + DEFAULT_ROLES[role].name}
                    onChange={(e) => patch(role, { name: e.target.value })}
                    onBlur={(e) => { if (e.target.value !== e.target.value.trim()) patch(role, { name: e.target.value.trim() }); }} />
                </label>
              </th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-border border-t border-border">
            {scopeRows.map(([key, title]) => <tr key={key}>
              <th scope="row" className={labelCell}>{title}</th>
              {ROLES.map((role) => {
                const row = draft[role];
                return <td key={role} className={column(role) + " p-2"}>
                  <NativeSelect size="sm" aria-label={title + " · " + (row.name || DEFAULT_ROLES[role].name)}
                    disabled={pending || (key === "edit" && row.open === "none")} value={row[key]}
                    onChange={(e) => {
                      const value = e.target.value as Scope;
                      patch(role, key === "open" ? withScope(role, row, value) : { edit: value });
                    }}>
                    {SCOPES.map((value, i) => <option key={value} value={value}
                      disabled={key === "open" ? !canOpen(role, value) : i > SCOPES.indexOf(row.open)}>{SCOPE_NAMES[value]}</option>)}
                  </NativeSelect>
                </td>;
              })}
            </tr>)}
            {ACTION_KEYS.map((key) => <tr key={key} className="hover:bg-surface-subtle">
              <th scope="row" className={labelCell}>{ACTIONS[key]}</th>
              {ROLES.map((role) => {
                const row = draft[role];
                const why = !eligible(role, key) ? "Action réservée à d’autres profils"
                  : row.open === "none" ? "Autorisez d’abord l’ouverture des affaires"
                  : "Nécessite l’accès à toutes les affaires";
                return <td key={role} className={column(role) + " text-center"}>
                  {available(role, row, key) ? <label className="flex min-h-11 cursor-pointer items-center justify-center">
                    <input type="checkbox" className="size-4 cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" checked={row[key]}
                      disabled={pending} aria-label={ACTIONS[key] + " · " + (row.name || DEFAULT_ROLES[role].name)}
                      onChange={(e) => patch(role, { [key]: e.target.checked })} />
                  </label> : <span className="inline-flex text-muted-foreground" title={why}>
                    <LockKeyholeIcon aria-hidden="true" size={14} /><span className="sr-only">{why}</span>
                  </span>}
                </td>;
              })}
            </tr>)}
          </tbody>
        </table>
      </div>
      <div className="space-y-1 border-t border-border bg-surface-subtle px-4 py-3 text-xs leading-relaxed text-muted-foreground">
        <p>« Mes affaires » désigne les fiches dont le membre est responsable. Les dépôts comprennent le tri des originaux.</p>
        <details>
          <summary className="cursor-pointer">Que signifient les cadenas et les limites d’accès ?</summary>
          <p className="mt-2">Les cadenas indiquent les actions réservées à certains profils. Le droit d’ouvrir une fiche concerne le registre des affaires. Les accès propres aux métrés, aux achats et aux coûts restent distincts.</p>
          <p>L’affectation permet de changer le responsable. Seul le profil administrateur gère ces réglages, même après un changement de nom.</p>
        </details>
      </div>
      {confirm && <div role="status" className="border-t border-border p-4 text-sm">
        <h2 className="font-semibold">{policy.installed ? "Confirmer les changements pour toute l’organisation" : "Aperçu des changements"}</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          {diff.map((line) => <li key={line}>{line}</li>)}
        </ul>
      </div>}
      {(error || issue) && <p className="px-4 pt-3 text-sm text-destructive" role="alert">{error || issue}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border p-3">
        <Button size="sm" variant="ghost" disabled={pending || !changes(draft, DEFAULT_ROLES).length}
          onClick={() => change(DEFAULT_ROLES)}><RotateCcwIcon /> Rétablir les valeurs par défaut</Button>
        <div className="flex flex-wrap items-center gap-2">
          {diff.length > 0 ? <Button variant="ghost" size="sm" disabled={pending}
            onClick={() => confirm ? setConfirm(false) : change(policy.roles)}>
            {confirm ? "Revenir au tableau" : "Annuler"}
          </Button> : policy.revision > 0 && <span role="status" className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <CheckIcon size={15} className="text-success" /> Réglages enregistrés
          </span>}
          <Button size="sm" disabled={disabled} onClick={save}>
            {pending ? "Enregistrement…" : confirm ? "Confirmer les changements" : "Voir les changements"}
          </Button>
        </div>
      </div>
    </section>
    <History entries={history} />
  </div>;
}
