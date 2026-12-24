"use client";

import { useState, useTransition } from "react";
import { CheckIcon, LockKeyholeIcon, RotateCcwIcon } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  ACTION_KEYS, ACTIONS, available, canOpen, changes, DEFAULT_ROLES, eligible, nameIssue,
  ROLES, SCOPE_NAMES, SCOPES, withScope,
  type PolicySnapshot, type Rights, type Role, type RolePolicy, type Scope,
} from "@/lib/auth/role-policy";
import type { PolicyHistory } from "@/lib/auth/role-policy-server";
import { saveRoles } from "./actions";

const labelCell = "py-2 font-medium whitespace-normal";
const scopeRows = [["open", "Ouvrir les fiches"], ["edit", "Modifier la fiche"]] as const;

function History({ entries }: { entries: PolicyHistory }) {
  if (!entries.length) return null;
  return <Disclosure className="text-sm" label="Historique des modifications">
    <ol className="divide-y divide-border">
      {entries.slice(0, 10).map((entry, index) => {
        const previous = entries[index + 1]?.roles ?? DEFAULT_ROLES;
        return <li key={entry.revision} className="py-2">
          <div className="font-medium">{entry.by} · {new Date(entry.at).toLocaleString("fr-FR", {
            dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Paris",
          })}</div>
          <ul className="mt-1 text-muted-foreground">
            {changes(previous, entry.roles).map((line) => <li key={line}>{line}</li>)}
          </ul>
        </li>;
      })}
    </ol>
  </Disclosure>;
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
    {!policy.installed && <Alert variant="info">Aperçu seulement : l’enregistrement attend la mise à jour de la base.</Alert>}
    <section className="rounded-card border border-border bg-surface">
      <label className="block border-b border-border p-4 text-sm font-medium md:hidden">
        Profil à modifier
        <NativeSelect wrapperClassName="mt-1" value={mobileRole} onChange={(e) => setMobileRole(e.target.value as Role)}>
          {ROLES.map((role) => <option key={role} value={role}>
            {draft[role].name || DEFAULT_ROLES[role].name}
          </option>)}
        </NativeSelect>
      </label>
      <div role="region" aria-labelledby="permissions-title" tabIndex={0} className="overflow-x-auto rounded-t-card focus-visible:outline-ring">
        <table className="register-table table-fixed md:min-w-[54rem]" data-register="synthese">
          <caption id="permissions-title" className="sr-only">Droits sur les affaires par profil</caption>
          <thead>
            <tr>
              <th scope="col" data-sticky="start" className="w-[46%] whitespace-normal md:w-[26%]">Nom du profil</th>
              {ROLES.map((role) => <th key={role} scope="col" className={column(role) + " py-2"}>
                <label className="block">
                  {draft[role].name !== DEFAULT_ROLES[role].name &&
                    <span className="mb-1 block font-sans text-xs font-normal tracking-normal text-muted-foreground normal-case">{DEFAULT_ROLES[role].name}</span>}
                  <Input size="sm" className="font-sans font-medium tracking-normal" value={draft[role].name} maxLength={80} disabled={pending}
                    aria-label={"Nom du profil " + DEFAULT_ROLES[role].name}
                    onChange={(e) => patch(role, { name: e.target.value })}
                    onBlur={(e) => { if (e.target.value !== e.target.value.trim()) patch(role, { name: e.target.value.trim() }); }} />
                </label>
              </th>)}
            </tr>
          </thead>
          <tbody>
            {scopeRows.map(([key, title]) => <tr key={key}>
              <th scope="row" data-sticky="start" className={labelCell}>{title}</th>
              {ROLES.map((role) => {
                const row = draft[role];
                return <td key={role} className={column(role)}>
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
            {ACTION_KEYS.map((key) => <tr key={key}>
              <th scope="row" data-sticky="start" className={labelCell}>{ACTIONS[key]}</th>
              {ROLES.map((role) => {
                const row = draft[role];
                const why = !eligible(role, key) ? "Action réservée à d’autres profils"
                  : row.open === "none" ? "Autorisez d’abord l’ouverture des affaires"
                  : "Nécessite l’accès à toutes les affaires";
                return <td key={role} className={column(role)}>
                  {available(role, row, key) ? <label className="flex min-h-11 cursor-pointer items-center justify-center">
                    <input type="checkbox" checked={row[key]}
                      disabled={pending} aria-label={ACTIONS[key] + " · " + (row.name || DEFAULT_ROLES[role].name)}
                      onChange={(e) => patch(role, { [key]: e.target.checked })} />
                  </label> : <span className="flex min-h-11 items-center justify-center text-muted-foreground" title={why}>
                    <LockKeyholeIcon aria-hidden="true" size={14} /><span className="sr-only">{why}</span>
                  </span>}
                </td>;
              })}
            </tr>)}
          </tbody>
        </table>
      </div>
      <div className="space-y-1 border-t border-border-subtle px-6 py-2 text-xs leading-relaxed text-muted-foreground">
        <p>« Mes affaires » : celles dont le membre est responsable.</p>
        <Disclosure label="Cadenas et limites d’accès">
          <p>Un cadenas : action réservée à d’autres profils, ou à un accès plus large. Métrés, achats et coûts ont leurs propres accès. Les dépôts comprennent le tri des originaux.</p>
          <p>« Affecter » permet de changer le responsable. Seul le profil administrateur gère ces réglages, même renommé.</p>
        </Disclosure>
      </div>
      {confirm && <div role="status" className="border-t border-border-subtle px-6 py-4 text-sm">
        <h2 className="font-semibold">{policy.installed ? "Confirmer les changements pour toute l’organisation" : "Aperçu des changements"}</h2>
        <ul className="mt-2 list-disc space-y-1 pl-6">
          {diff.map((line) => <li key={line}>{line}</li>)}
        </ul>
      </div>}
      {(error || issue) && <Alert variant="danger" className="mx-6 mb-4 w-auto">{error || issue}</Alert>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle px-6 py-4">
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
