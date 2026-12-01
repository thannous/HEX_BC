import { headers } from "next/headers";

import LoginForm from "./login-form";
import { localAccountsEnabled, localLoginHost, readLocalAccounts } from "./local-accounts";

export default async function LoginPage() {
  const showLocalAccounts = localAccountsEnabled() && Boolean(localLoginHost(await headers()) && readLocalAccounts());
  return <LoginForm showLocalAccounts={showLocalAccounts} />;
}
