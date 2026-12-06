import { headers } from "next/headers";

import LoginForm from "./login-form";
import { localAccountsEnabled, localLoginOrigin, readLocalAccounts } from "./local-accounts";

export default async function LoginPage() {
  const showLocalAccounts = localAccountsEnabled() && Boolean(localLoginOrigin(await headers()) && readLocalAccounts());
  return <LoginForm showLocalAccounts={showLocalAccounts} />;
}
