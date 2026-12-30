import type { Metadata } from "next";
import Link from "next/link";

import { PolicySection, PublicPage } from "@/components/public/public-page";

export const metadata: Metadata = {
  title: { absolute: "Politique de confidentialité - MergeOne - TIMAX" },
  description: "Données traitées par MergeOne, accès Google Drive, analyses IA, conservation, retrait des accès et demandes de suppression auprès de TIMAX.",
};

export default function PrivacyPage() {
  return (
    <PublicPage>
      <article className="mx-auto max-w-3xl space-y-12">
        <header>
          <p className="mb-4 text-sm text-muted-foreground">MergeOne - TIMAX - Mise à jour le 20 novembre 2026</p>
          <h1 className="text-4xl font-bold tracking-tight">Politique de confidentialité</h1>
          <p className="mt-6 text-lg leading-relaxed text-muted-foreground">Cette politique explique comment MergeOne utilise vos données pour préparer vos affaires, importer vos documents et produire vos chiffrages.</p>
        </header>
        <PolicySection title="Qui traite vos données ?">
          <p>MergeOne est une application de TIMAX. TIMAX assure la gestion du service et des données de compte. Pour toute question ou demande relative à vos données, contactez <a className="text-primary underline" href="mailto:thannous@gmail.com">thannous@gmail.com</a>.</p>
          <p>Les documents et données métier sont gérés dans l&apos;espace de votre entreprise. Votre entreprise détermine les affaires, les membres autorisés et les usages professionnels de ces documents ; TIMAX fournit les moyens techniques de leur traitement.</p>
        </PolicySection>
        <PolicySection title="Quelles données sont traitées ?">
          <ul className="list-disc space-y-2 pl-6">
            <li>Compte et profil : adresse e-mail, nom et, si vous les renseignez, fonction et téléphone ; appartenance à une entreprise et droits d&apos;accès.</li>
            <li>Affaires : coordonnées professionnelles, pièces jointes, DPGF, plans, CCTP, quantités, prix, devis, commandes et historiques de travail.</li>
            <li>Connexion Google : identifiant du compte, nom, adresse e-mail, autorisations accordées et jetons nécessaires pour maintenir la connexion.</li>
            <li>Fichiers Drive sélectionnés : identifiants, noms, types, dates de modification, liens de provenance, contenu nécessaire au traitement et résultats extraits.</li>
            <li>Données techniques : événements de sécurité, erreurs et journaux nécessaires au fonctionnement et au diagnostic du service.</li>
          </ul>
        </PolicySection>
        <PolicySection title="Vos documents Google Drive">
          <p>La connexion Google Drive est facultative. Un seul compte Google peut être connecté à votre profil dans chaque entreprise active. Vous pouvez continuer à utiliser les autres fonctions de MergeOne sans connecter Drive.</p>
          <p><strong className="text-foreground">Lecture par défaut - <code>drive.readonly</code>.</strong> Google accorde la possibilité de consulter et télécharger les fichiers de l&apos;ensemble du Drive accessible au compte. MergeOne utilise cet accès pour afficher les dossiers et fichiers, permettre votre sélection et lire les pièces choisies pour l&apos;affaire. La connexion seule ne lance pas une importation de tous vos fichiers.</p>
          <p><strong className="text-foreground">Accès aux fichiers choisis - <code>drive.file</code>.</strong> Google autorise la gestion des fichiers que vous ouvrez ou partagez avec MergeOne via Google Picker. Cette autorisation inclut la création, la modification et la suppression de ces fichiers, selon vos droits.</p>
          <p>Lorsque vous activez l&apos;écriture dans votre profil, MergeOne permet d&apos;ajouter un commentaire ou de renommer un fichier. Dans le pilote de lecture par fichier, MergeOne utilise l&apos;autorisation pour consulter, lier et importer les fichiers que vous choisissez.</p>
          <p>Un lien vers une pièce conserve sa provenance dans l&apos;affaire. Sa lecture et son classement peuvent télécharger temporairement son contenu. L&apos;import structuré du DPGF et la préparation d&apos;un plan pour le métré peuvent conserver une copie de travail ainsi que les données extraites. Les membres autorisés de l&apos;entreprise peuvent accéder à ces données partagées dans MergeOne, y compris lorsqu&apos;ils ne disposent pas personnellement du même accès dans Google Drive.</p>
          <p>Le retour à la lecture seule désactive les opérations d&apos;écriture dans MergeOne. Le retrait du compte supprime les jetons conservés pour cette connexion et révoque l&apos;accès de MergeOne chez Google, sauf si le même compte Google reste connecté ailleurs dans MergeOne. Il ne supprime pas automatiquement les affaires, liens ou copies déjà créés. Retirer MergeOne depuis votre compte Google interrompt toutes les connexions de ce compte à MergeOne. La marche à suivre figure sur la page <Link className="text-primary underline" href="/suppression-des-donnees">suppression et déconnexion</Link>.</p>
        </PolicySection>
        <PolicySection title="Analyses assistées par IA">
          <p>Le classement des pièces, la préparation du brief et les analyses de plans peuvent utiliser une assistance IA. Lorsque vous ajoutez une pièce à un parcours qui comporte cette analyse ou lancez une analyse, les éléments nécessaires peuvent être transmis au fournisseur configuré : Google pour Gemini ou OpenAI pour les fonctions OpenAI/ChatGPT disponibles. Il peut s&apos;agir du nom du document, d&apos;extraits, de pages ou du fichier utile à l&apos;analyse, ainsi que des instructions et du contexte de l&apos;affaire.</p>
          <p>Les fournisseurs interviennent pour fournir le résultat demandé. TIMAX n&apos;utilise pas les données provenant de Google Drive pour entraîner des modèles d&apos;IA généralistes. Les conditions de traitement du fournisseur et, pour une connexion personnelle, les paramètres du compte associé s&apos;appliquent également. N&apos;ajoutez à une affaire que des documents dont vous pouvez autoriser ce traitement.</p>
          <p>Les propositions automatiques et les données extraites doivent être vérifiées par un utilisateur avant validation d&apos;un chiffrage ou d&apos;une décision métier.</p>
        </PolicySection>
        <PolicySection title="Finalités et destinataires">
          <p>Les données servent à gérer l&apos;accès au service, organiser les affaires, importer et analyser les documents choisis, calculer et produire les devis, permettre le travail d&apos;équipe et sécuriser le service. Les traitements nécessaires au service reposent sur sa fourniture et sur les instructions de votre entreprise ; les connexions facultatives reposent sur les autorisations que vous accordez et pouvez retirer.</p>
          <p>Les données sont accessibles aux personnes autorisées dans votre entreprise et aux prestataires techniques nécessaires : Vercel pour l&apos;hébergement applicatif, Supabase pour l&apos;authentification, la base de données et le stockage, Google pour Drive/Picker et, lorsqu&apos;ils sont utilisés, les fournisseurs d&apos;IA décrits ci-dessus. Les destinataires auxquels vous envoyez un devis ou partagez un accès reçoivent les éléments que vous choisissez de leur communiquer.</p>
          <p>Les prestataires peuvent traiter des données hors de votre pays. Les lieux de traitement et les garanties applicables dépendent du service utilisé ; vous pouvez demander ces informations à TIMAX. Aucun engagement d&apos;hébergement exclusivement français ou européen n&apos;est pris ici.</p>
        </PolicySection>
        <PolicySection title="Utilisation limitée des données Google">
          <p>L&apos;utilisation et le transfert par MergeOne des informations reçues des API Google respectent les <a className="text-primary underline" href="https://developers.google.com/terms/api-services-user-data-policy">règles Google API Services User Data Policy</a>, y compris leurs exigences d&apos;utilisation limitée (« Limited Use »).</p>
          <p>Ces données ne sont ni vendues, ni utilisées pour le ciblage publicitaire ou le profilage commercial. Elles servent aux fonctionnalités visibles de MergeOne que vous utilisez. Leur transmission est limitée aux traitements nécessaires à ces fonctions avec votre autorisation, à la sécurité et aux obligations légales. L&apos;accès humain par l&apos;assistance nécessite votre accord sur les éléments concernés, sauf nécessité de sécurité ou obligation légale.</p>
        </PolicySection>
        <PolicySection title="Conservation et suppression">
          <p>Les données de compte sont conservées pendant l&apos;utilisation du service. Les affaires, documents et résultats restent dans l&apos;espace de l&apos;entreprise tant qu&apos;ils sont nécessaires à son activité ou à ses obligations ; retirer un membre ou déconnecter Drive ne supprime pas cet espace partagé.</p>
          <p>Les demandes de suppression ou d&apos;anonymisation du compte personnel sont traitées manuellement après vérification de l&apos;identité, avec un objectif de traitement sous 30 jours. La fermeture de l&apos;espace d&apos;une entreprise fait l&apos;objet d&apos;une demande distincte de son responsable. Les éléments soumis à une obligation de conservation ou nécessaires à un litige peuvent être conservés séparément pendant la durée requise, qui est alors expliquée au demandeur.</p>
          <p>Une suppression du stockage actif n&apos;efface pas immédiatement les sauvegardes existantes. TIMAX retient un objectif d&apos;expiration de ces copies sous 30 jours ; la vérification et l&apos;application de cette durée chez les prestataires restent à finaliser. Il ne s&apos;agit donc pas d&apos;une garantie d&apos;effacement technique de toutes les sauvegardes à ce jour. Le délai applicable à votre demande vous est communiqué lors de son traitement.</p>
        </PolicySection>
        <PolicySection title="Sécurité et cookies">
          <p>MergeOne contrôle les accès par compte, appartenance à l&apos;entreprise et rôle. Les jetons de renouvellement Google sont chiffrés côté serveur ; les communications utilisent HTTPS en production. Aucune mesure ne permet toutefois de garantir une absence absolue d&apos;incident.</p>
          <p>Des cookies et mécanismes de stockage nécessaires à l&apos;authentification, à la sécurité et aux préférences de l&apos;interface sont utilisés. MergeOne n&apos;utilise pas les données Google pour la publicité.</p>
        </PolicySection>
        <PolicySection title="Vos droits et vos demandes">
          <p>Vous pouvez demander l&apos;accès, la rectification, l&apos;effacement ou l&apos;export des données vous concernant, ainsi que la limitation ou l&apos;opposition lorsque ces droits s&apos;appliquent. Les demandes sur les données d&apos;une entreprise sont coordonnées avec son responsable afin de préserver les droits des autres membres.</p>
          <p>Écrivez à l&apos;adresse de contact indiquée en haut de cette page en précisant votre compte et le périmètre demandé. Ne transmettez ni mot de passe ni jeton. Vous pouvez également saisir l&apos;autorité de protection des données compétente, notamment la <a className="text-primary underline" href="https://www.cnil.fr/fr/adresser-une-plainte">CNIL</a> en France.</p>
          <p>Cette politique est datée et mise à jour en cas d&apos;évolution. Une modification des usages ou des autorisations Google sera présentée avant leur utilisation et fera l&apos;objet d&apos;un nouveau consentement lorsqu&apos;il est nécessaire.</p>
        </PolicySection>
      </article>
    </PublicPage>
  );
}
