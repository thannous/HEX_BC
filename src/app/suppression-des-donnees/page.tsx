import type { Metadata } from "next";
import Link from "next/link";

import { PolicySection, PublicPage } from "@/components/public/public-page";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = {
  title: { absolute: "Suppression des données et accès Drive - MergeOne - TIMAX" },
  description: "Comment déconnecter Google Drive, retirer ses autorisations ou demander à TIMAX la suppression de données et d'un compte MergeOne.",
};

export default function DataDeletionPage() {
  return (
    <PublicPage>
      <article className="mx-auto max-w-3xl space-y-12">
        <header>
          <p className="mb-4 text-sm text-muted-foreground">MergeOne - TIMAX - Mise à jour le 20 novembre 2026</p>
          <h1 className="text-4xl font-bold tracking-tight">Supprimer vos données ou déconnecter Drive</h1>
          <p className="mt-6 text-lg leading-relaxed text-muted-foreground">Vous pouvez retirer l&apos;accès à Google Drive indépendamment de votre compte MergeOne. La suppression des données partagées d&apos;une entreprise constitue une demande distincte.</p>
        </header>
        <PolicySection title="Retirer l'écriture ou le compte Drive">
          <ol className="list-decimal space-y-2 pl-6">
            <li>Ouvrez votre profil dans MergeOne, puis la section Google Drive.</li>
            <li>Choisissez « Revenir à la lecture seule » pour désactiver les écritures dans MergeOne, ou « Retirer le compte Google » pour supprimer cette connexion et ses jetons. MergeOne révoque alors aussi son accès chez Google, sauf si le même compte Google reste connecté ailleurs dans MergeOne, par exemple dans une autre entreprise. Un message vous indique si Google n&apos;a pas confirmé la révocation.</li>
            <li>Vous pouvez aussi retirer l&apos;accès depuis les <a className="text-primary underline" href="https://myaccount.google.com/permissions">applications autorisées de votre compte Google</a> : choisissez MergeOne et retirez son accès. Cela interrompt toutes les connexions de ce même compte à MergeOne.</li>
          </ol>
          <p>Le retrait du compte ne supprime pas les fichiers originaux dans Google Drive. Les liens, copies de travail, données extraites et devis déjà présents dans les affaires restent dans l&apos;entreprise jusqu&apos;à leur suppression distincte.</p>
        </PolicySection>
        <PolicySection title="Retirer une pièce d'une affaire">
          <p>Un membre habilité peut retirer un lien ou supprimer une copie depuis le dossier de l&apos;affaire, après la fin des traitements en cours. Les données déjà intégrées à un DPGF, un métré, un historique ou un devis peuvent nécessiter une suppression séparée. Précisez ces éléments dans votre demande si vous souhaitez un effacement plus large.</p>
        </PolicySection>
        <PolicySection title="Demander la suppression d'un compte ou de données">
          <p>Envoyez votre demande à TIMAX depuis l&apos;adresse de votre compte. Indiquez l&apos;entreprise concernée et si vous demandez la suppression du compte personnel, de certains documents ou de l&apos;espace de l&apos;entreprise. Ne joignez ni mot de passe, ni jeton Google, ni documents sensibles inutiles à la demande.</p>
          <p>La demande est traitée manuellement après vérification de votre identité et de votre habilitation, avec un objectif de traitement sous 30 jours. La suppression d&apos;un compte personnel n&apos;entraîne pas celle des affaires collectives ; la fermeture d&apos;une entreprise nécessite l&apos;intervention de son responsable.</p>
          <p>Les obligations de conservation et les délais des sauvegardes sont expliqués dans la <Link className="text-primary underline" href="/confidentialite">politique de confidentialité</Link>. TIMAX vous indique ce qui a été supprimé, ce qui doit être conservé et le délai applicable.</p>
          <a className={buttonVariants({ className: "h-auto whitespace-normal text-center" })} href="mailto:thannous@gmail.com?subject=MergeOne%20-%20demande%20de%20suppression%20des%20donn%C3%A9es">Demander la suppression de mes données</a>
        </PolicySection>
      </article>
    </PublicPage>
  );
}
