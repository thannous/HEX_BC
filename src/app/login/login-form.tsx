"use client";

import {uiString} from "@/components/i18n/ui-copy";

import Link from "next/link";
import { LegalLinks } from "@/components/public/legal-links";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition } from "react";
import { motion, AnimatePresence, MotionConfig, useReducedMotion } from "motion/react";
import { FileSpreadsheetIcon, FileUpIcon, ReceiptIcon } from "lucide-react";

import LoginPipeNetwork, { LoginPipeEcho } from "@/components/LoginPipeNetwork";
import { TimaxMark, TimaxWordmark } from "@/components/brand/timax-logo";
import { TENANT_ROLE_LABELS, type TenantRole } from "@/components/memberships/membership-shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useIsHydrated } from "@/hooks/useIsHydrated";
import { askedPage } from "@/lib/auth/asked-page";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { signInAsLocalAccount } from "./local-sign-in";

/* ─── Animation variants ───
   Hidden states are static so the server and client render the same markup; for users who
   prefer reduced motion, MotionConfig reducedMotion="user" skips the slide and keeps the fade. */

const brandPanelVariants = {
  hidden: { opacity: 0, x: -40 },
  visible: {
    opacity: 1,
    x: 0,
    transition: { duration: 0.6, ease: [0.22, 1, 0.36, 1] as const },
  },
};

const brandContentVariants = {
  hidden: {},
  visible: {
    transition: { staggerChildren: 0.12, delayChildren: 0.1 },
  },
};

const brandItemVariants = {
  hidden: { opacity: 0, y: 20 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.5, ease: [0.22, 1, 0.36, 1] as const },
  },
};

const errorVariants = {
  hidden: { opacity: 0, height: 0 },
  visible: {
    opacity: 1,
    height: "auto",
    x: [0, -8, 8, -4, 4, 0],
    transition: { duration: 0.4, x: { duration: 0.4, ease: "easeOut" } },
  },
  exit: {
    opacity: 0,
    height: 0,
    transition: { duration: 0.2 },
  },
};

const errorVariantsReduced = {
  hidden: { opacity: 0 },
  visible: { opacity: 1 },
  exit: { opacity: 0 },
};

/** Messages Supabase Auth (anglais) → français ; repli sur le message d'origine. */
function toFrenchAuthError(message: string): string {
  const normalized = message.toLowerCase();
  if (normalized.includes("invalid login credentials")) {
    return uiString("Email ou mot de passe incorrect.");
  }
  if (normalized.includes("email not confirmed")) {
    return uiString("Adresse email non confirmée. Ouvrez le lien reçu par email, puis reconnectez-vous.");
  }
  if (normalized.includes("rate limit") || normalized.includes("too many requests")) {
    return uiString("Trop de tentatives. Patientez quelques minutes avant de réessayer.");
  }
  if (normalized.includes("failed to fetch") || normalized.includes("network")) {
    return uiString("Connexion au service impossible. Vérifiez votre réseau et réessayez.");
  }
  return message;
}

const features = [
  {
    Icon: ReceiptIcon,
    text: "Chiffrage d’affaires, devis et bons de commande en quelques clics",
  },
  {
    Icon: FileUpIcon,
    text: "Import DPGF, prix fournisseurs et indices matière automatisés",
  },
  {
    Icon: FileSpreadsheetIcon,
    text: "Export Excel multi-feuilles, PDF et suivi en temps réel",
  },
];

const localRoles = ["admin", "engineer", "director", "viewer"] as const satisfies readonly TenantRole[];
type SignInMethod = "password" | TenantRole;

export default function LoginForm({ showLocalAccounts }: { showLocalAccounts: boolean }) {
  const router = useRouter();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const isHydrated = useIsHydrated();
  // Only read for the error message, which never exists on the first render.
  const reduced = !!useReducedMotion();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signInMethod, setSignInMethod] = useState<SignInMethod>("password");
  const [isSigningIn, startSignIn] = useTransition();
  const signInInFlight = useRef(false);

  function signIn(method: SignInMethod) {
    // The ref guards both entry points before React can disable their buttons.
    if (signInInFlight.current || isSigningIn) return;
    signInInFlight.current = true;
    setError(null);
    setSignInMethod(method);

    startSignIn(async () => {
      const localError = "Connexion au compte de test impossible. Vérifiez que Supabase local est démarré.";
      try {
        if (method === "password") {
          const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
          if (signInError) {
            setError(toFrenchAuthError(signInError.message));
            return;
          }
        } else if (!(await signInAsLocalAccount(method))) {
          setError(localError);
          return;
        }

        // Keep the pending state while Next.js opens the page asked before signing in (src/proxy.ts), or the dashboard.
        startSignIn(() => {
          router.push(askedPage(new URLSearchParams(window.location.search).get("next")));
          router.refresh();
        });
      } catch {
        setError(method === "password" ? "Connexion impossible. Réessayez dans quelques instants." : localError);
      } finally {
        signInInFlight.current = false;
      }
    });
  }

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    signIn("password");
  }

  return (
    <MotionConfig reducedMotion="user">
      <main className="flex min-h-screen flex-col lg:flex-row">
        <motion.div
          variants={brandPanelVariants}
          initial="hidden"
          animate="visible"
          className="relative flex w-full flex-col justify-center overflow-hidden bg-gradient-to-br from-brand-blue to-brand-blue-dark px-6 py-12 text-on-dark sm:px-12 sm:py-12 lg:min-h-screen lg:w-[45%] lg:px-12 lg:py-12"
        >
          <LoginPipeNetwork />

          {/* Dark scrim — improves text legibility over pipes */}
          <div
            aria-hidden="true"
            className="absolute inset-0 z-0 bg-gradient-to-r from-brand-blue-dark/90 via-brand-blue-dark/60 to-brand-blue-dark/30"
          />

          <motion.div
            variants={brandContentVariants}
            initial="hidden"
            animate="visible"
            className="relative z-10 text-shadow-lg text-shadow-slate-950/40"
          >
            {/* Brand — the page keeps a single h1: the form heading. */}
            <motion.p
              variants={brandItemVariants}
              className="flex items-center gap-4 text-2xl sm:text-3xl lg:text-4xl"
            >
              <TimaxMark className="size-10 text-xl lg:size-12 lg:text-2xl" />
              <TimaxWordmark />
            </motion.p>

            <motion.p
              variants={brandItemVariants}
              className="mt-4 text-sm font-medium text-on-dark/90 sm:text-base lg:text-lg"
            >
              Chiffrage BTP : affaires, métrés, devis et bons de commande
            </motion.p>

            <motion.div
              variants={brandItemVariants}
              aria-hidden="true"
              className="mt-6 h-1 w-16 rounded-full bg-gradient-to-r from-brand-accent-light to-brand-accent-light/40 lg:mt-8 lg:w-20"
            />

            <ul className="mt-8 hidden space-y-4 lg:block">
              {features.map(({ Icon, text }) => (
                <motion.li
                  key={text}
                  variants={brandItemVariants}
                  className="flex items-center gap-4 text-sm text-on-dark/90"
                >
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-card bg-on-dark/10">
                    <Icon aria-hidden="true" className="size-5" />
                  </span>
                  <span>{text}</span>
                </motion.li>
              ))}
            </ul>
          </motion.div>
        </motion.div>

        {/*
          Sans animation JS : le formulaire est visible et utilisable dès le HTML
          serveur, avant l'hydratation (le fondu est en CSS).
        */}
        <div className="relative flex w-full flex-1 items-start justify-center overflow-hidden bg-surface-subtle px-4 py-12 sm:px-12 sm:py-12 lg:w-[55%] lg:items-center lg:px-12">
          <LoginPipeEcho />

          <div className="relative w-full max-w-md">
          <form
            className="relative w-full max-w-md space-y-6 animate-in fade-in-0 duration-500 motion-reduce:animate-none"
            method="post"
            onSubmit={onSubmit}
          >
            <div>
              <h1 className="font-display text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
                Connexion
              </h1>
              <p className="mt-2 text-sm text-muted-foreground sm:text-base">
                <span hidden={isSigningIn}>Connectez-vous pour accéder à votre espace.</span>
                <span role="status">{isSigningIn ? "Connexion en cours…" : ""}</span>
              </p>
            </div>

            {showLocalAccounts && (
              <fieldset className="space-y-2" disabled={!isHydrated || isSigningIn}>
                <legend className="text-sm font-semibold text-foreground-secondary">Comptes de test locaux</legend>
                <div className="grid grid-cols-2 gap-2">
                  {localRoles.map((role) => (
                    <Button
                      key={role}
                      type="button"
                      variant="outline"
                      loading={isSigningIn && signInMethod === role}
                      onClick={() => signIn(role)}
                    >
                      {TENANT_ROLE_LABELS[role]}
                    </Button>
                  ))}
                </div>
              </fieldset>
            )}

            <div className="space-y-2">
              <Label htmlFor="email" className="font-semibold text-foreground-secondary">
                Email
              </Label>
              <Input
                id="email"
                size="lg"
                className="h-12 bg-surface"
                autoComplete="email"
                inputMode="email"
                name="email"
                placeholder="prenom.nom@entreprise.fr"
                required
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="password" className="font-semibold text-foreground-secondary">
                Mot de passe
              </Label>
              <div className="relative">
                <Input
                  size="lg"
                  className="h-12 bg-surface pr-(--reserve-input-action)"
                  autoComplete="current-password"
                  id="password"
                  name="password"
                  required
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
                <Button
                  aria-controls="password"
                  aria-label={showPassword ? "Masquer le mot de passe" : "Afficher le mot de passe"}
                  aria-pressed={showPassword}
                  variant="ghost"
                  size="sm"
                  className="absolute top-1/2 right-2 -translate-y-1/2"
                  type="button"
                  disabled={!isHydrated || isSigningIn}
                  onClick={() => setShowPassword((v) => !v)}
                >
                  {showPassword ? "Masquer" : "Afficher"}
                </Button>
              </div>
            </div>

            <AnimatePresence mode="wait">
              {error ? (
                <motion.p
                  key="error"
                  variants={reduced ? errorVariantsReduced : errorVariants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  role="alert"
                  className="overflow-hidden rounded-control border border-danger-border bg-danger-subtle px-4 py-4 text-sm font-medium text-danger"
                >
                  {error}
                </motion.p>
              ) : null}
            </AnimatePresence>

            <Button size="xl" className="w-full" disabled={isSigningIn} loading={isSigningIn && signInMethod === "password"} type="submit">
              Se connecter
            </Button>

            <p className="text-center text-sm text-muted-foreground">
              Pas de compte ?{" "}
              <Link
                className="font-semibold text-primary underline-offset-4 transition-colors hover:text-brand-accent-dark hover:underline"
                href="/signup"
              >
                Créer un compte
              </Link>
            </p>
          </form>
          <div className="mt-8 flex flex-wrap items-center justify-between gap-4"><LegalLinks /></div>
          </div>
        </div>
      </main>
    </MotionConfig>
  );
}
