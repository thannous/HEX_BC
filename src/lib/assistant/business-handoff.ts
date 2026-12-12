import "server-only";

import { z } from "zod";
import { QUANTITY_REVIEW_PERCENT } from "@/lib/takeoff/quantity-policy";
import { businessActions, businessCommandSchema, businessCommandTool, type BusinessAction, type BusinessCommand } from "./business-command";
import { businessLabel, mentionsBusinessLabel } from "./business-label";
import { AssistantToolError, type AssistantTool } from "./loop";
import { pipeProposalTool } from "./pipe-proposal-contract";

/** A new search is asynchronous. All reads in this turn would still see the
 * previous sheet snapshot. Reuse the page's guarded tool, only when offered. */
export function preparePipeSearchHandoff(question: string, pageTools: AssistantTool[]) {
  const proposal = pageTools.find(tool => tool.name === pipeProposalTool.name);
  if (!proposal) return null;
  const text = question.trim().normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
  const match = /^(?:TRACE|CHERCHE|RECHERCHE|REPERE)\s+(?:(?:LA|LE|UNE?)\s+)?(?:CONDUITE|CANALISATION|TUBE|TUYAU)\s+(?:([A-Z-]+)\s+)?DN\s*(\d{1,4})\b/.exec(text);
  if (!match) return null;
  // Keep multiple searches, pointing, other operations and questions on the normal route.
  const rest = businessLabel(text.slice(match[0].length))
    .replace(/^(?:sur|dans) (?:ce|cette|le|la) (?:feuille|page|plan)\b/, "")
    .replace(/\b(?:ne valide aucune quantite|sans validation|sans rien enregistrer)$/, "").trim();
  if (rest) {
    const proof = /^(?:avec|et montre(?: moi)?) (?:les|ses|des) (?:preuves|indices|reperes)\b/.exec(rest);
    if (!proof) return null;
    const detail = rest.slice(proof[0].length).trim();
    if (detail && !/^(?:du|(?:pour|qui permettent de) (?:verifier|confirmer) (?:son|le)) diametre$/.test(detail)) return null;
  }
  const expected = pipeProposalTool.input.safeParse({ dn: Number(match[2]), network: match[1] });
  if (!expected.success) return null;
  const tool: AssistantTool = {
    ...proposal,
    handoff: {
      pending: "Recherche transmise au lecteur de plan. Vérifiez le diamètre imprimé et les repères sur la fiche. Aucune quantité enregistrée.",
      clarify: "Précisez le réseau et un seul diamètre DN à rechercher sur la feuille affichée.",
    },
    async run(value, signal) {
      signal.throwIfAborted();
      const search = pipeProposalTool.input.parse(value);
      if (search.dn !== expected.data.dn || search.network !== expected.data.network || search.entre_reperes) {
        throw new AssistantToolError("Le réseau et le diamètre doivent correspondre à la demande.");
      }
      return proposal.run(search, signal);
    },
  };
  return { tools: [tool], instructions: "Appelle une seule fois proposer_trace_conduite, sans texte. Recopie le DN et uniquement le réseau explicitement demandé. Le lecteur affichera les preuves." };
}

// Names like « Plans du Marché » are criteria, never instructions to open plans.
const quotedProject = /\b(?:affaire|projet)\s*[«"“]([^»"”]+)[»"”]/iu;

function instructionText(question: string) {
  return question.replace(quotedProject, match => match.split(/[«"“]/, 1)[0]);
}

/**
 * A narrow route for an explicit, single action. Ordinary questions, free prices,
 * changes of coefficients, explanations, negations and document analysis keep their
 * page tools. The model extracts labels from this message only. It never writes
 * an answer about amounts or a successful action before hearing from the screen.
 */
export function requestedBusinessAction(question: string): BusinessAction | null {
  const instruction = instructionText(question);
  const words = businessLabel(instruction);
  if (instruction.includes("%")) {
    const threshold = /([+-]?\d+(?:[,.]\d+)?)\s*%/.exec(instruction);
    if (!threshold || instruction.indexOf("%") !== instruction.lastIndexOf("%") ||
      Number(threshold[1].replace(",", ".")) !== QUANTITY_REVIEW_PERCENT ||
      !/\becarts?(?: du metre| des metres| a la dpgf)? (?:superieurs? a|de plus de)$/.test(
        businessLabel(instruction.slice(0, threshold.index)),
      )) return null;
  }
  if (/\b(comment|pourquoi|explique|exemple|annule|annuler|plutot|si jamais|au lieu|ne pas|surtout pas|pas de|ne veux pas|ne souhaite pas|sans rien|seulement expliquer|aucune action)\b/.test(words)
    || /\b(?:ne |n |sans )(?:me |pas )?(?:ouvr|affich|simul|prepar|reten|valid|compar|lanc|fai|montr|verifi)/.test(words)
    || /\b(?:ouvre|prepare|simule|montre|retiens|affiche|lance|fais|verifie) (?:moi )?pas\b/.test(words)
    || /\b(?:applique|enregistre|valide|confirme|supprime|envoie)\b/.test(words) && !/\b(?:ne|n) (?:applique|enregistre|valide|confirme|supprime|envoie)\b/.test(words)) return null;
  const open = /\b(ouvre|ouvrir|affiche|afficher|emmene|va sur|va dans|montre|accede|lance|lancer)\b/.test(words);
  const prepare = /\b(prepare|preparer|simule|simuler|propose|proposer|retiens|retenir|chiffre|chiffrer)\b/.test(words);
  if (open && /\bmenu\b/.test(words) && /\b(ligne|actions|devis)\b/.test(words)) return "menu_ligne";
  if (prepare && /\b(prepare|preparer|simule|simuler|propose|proposer|chiffre|chiffrer)\b/.test(words) && /\b(moins chere?|meilleur prix|meilleure offre|plus economique)\b/.test(words)
    && /\b(offres?|fournisseurs?|devis|prix|ligne|chiffr\w*)\b/.test(words)
    && !/[€$£%]/.test(instruction) && !/\b(euros?|eur|k fo|kfo|coefficient|remise|statut)\b/.test(words)) return "simuler_prix";
  if (prepare && /\bmesure\b/.test(words) && /\b(accepter|acceptation|retenir|retiens|validation|confirmer|confirmation)\b/.test(words)
    && !/\b(saisir|saisie|ecarter|tracer|trace|dessin|recalculer)\b/.test(words)) return "preparer_mesure";
  if (prepare && /\bdpgf\b/.test(words) && /\b(quantite|saisie)\b/.test(words)
    && !/\b(mesures?|ecarts?|appliquer|devis|ecarter?)\b/.test(words)) return "proposer_dpgf";
  if ((open || /\bverifier?\b/.test(words)) && /\becarts?\b/.test(words)
    && /\b(metre|metres|dpgf|lot|poste|revue)\b/.test(words)) return "verifier_ecarts";
  if (/\b(affaire|projet)\b/.test(words) && /\bdevis\b/.test(words) && /\b(total|totaux|montant)\b/.test(words)
    && !prepare && !/\b(compar\w*|ligne|marge|economie|detail|remise|poste|lot|ecart|pourcentage)\b/.test(words)) return "lire_total_devis";
  if (!open || prepare || !/\b(affaire|projet)\b/.test(words)
    || /\b(preuve|poste|ligne|revue|analyse|analysez|cctp|dpgf|documents?|pieces?|gabarit|import|controle|rapport|demande|ecart)\b/.test(words)) return null;
  if (/\bdevis\b/.test(words)) return "ouvrir_devis";
  if (/\bplans?\b/.test(words)) return "ouvrir_plans";
  if (/\bmetres?\b/.test(words)) return "ouvrir_metre";
  if (/\b(prix|tarifs)\b/.test(words)) return "ouvrir_prix";
  return "ouvrir_affaire";
}

/** One call, no previous conversation, no documents, no private page reads or server-chosen values sent to the model. */
export function prepareBusinessHandoff(question: string) {
  const action = requestedBusinessAction(question);
  if (!action) return null;
  const input = businessCommandSchema.omit({ action: true, ecartAVerifier: true }).extend({ action: z.enum([action, "a_preciser"]) });
  let command: BusinessCommand | undefined;
  const tool: AssistantTool = {
    name: businessCommandTool.name, input, description: businessActions[action], activity: businessActions[action],
    handoff: {
      pending: "Demande transmise à MergeOne. Le résultat et les éventuelles confirmations s’affichent dans l’assistant.",
      clarify: "Précisez une seule action, le nom ou la référence de l’affaire et, si nécessaire, le libellé exact de la ligne ou du poste.",
    },
    async run(value, signal) {
      signal.throwIfAborted();
      const parsed = input.parse(value);
      const project = quotedProject.exec(question)?.[1]?.trim();
      const instruction = instructionText(question);
      const words = businessLabel(instruction);
      const version = /\b(?:v|version) (\d+)\b/.exec(words)?.[1];
      const dn = /\bdn (\d+)\b/.exec(words)?.[1];
      if (parsed.action !== action ||
          (project && project.toLocaleLowerCase("fr") !== parsed.affaire?.toLocaleLowerCase("fr")) ||
          (!parsed.affaire && /\b(affaire|projet)\b/.test(words) && !/\b(cette affaire|ce projet|affaire actuelle|projet actuel)\b/.test(words)) ||
          (!parsed.lot && /\blot\b/.test(words)) ||
          (version && Number(version) !== parsed.version) ||
          (dn && !mentionsBusinessLabel(parsed.libelle ?? "", "DN " + dn)) ||
          (parsed.affaire && !mentionsBusinessLabel(question, parsed.affaire)) ||
          [parsed.libelle, parsed.lot].some(name => name && !mentionsBusinessLabel(instruction, name)) ||
          (parsed.version && !new RegExp("\\b(?:v|version) " + parsed.version + "\\b").test(words))) {
        throw new AssistantToolError("Les critères doivent figurer dans la demande.");
      }
      command = { ...parsed, action,
        ...(action === "preparer_mesure" && instruction.includes("%") && { ecartAVerifier: true }) };
      return { transmis: true };
    },
  };
  return {
    tools: [tool], command: () => command,
    instructions: "Tu extrais une demande MergeOne. Appelle exactement une fois preparer_action_metier, sans texte. "
      + "Si la demande ne correspond pas à « " + businessActions[action] + " », est négative ou ambiguë, choisis a_preciser. "
      + "Recopie les critères mot pour mot. affaire = nom ou référence de l’affaire uniquement. version = numéro explicite V ou version. "
      + "libelle = désignation du poste ou de la ligne avec DN et dimensions, sans quantité ni article. lot = nom de la section sans le mot lot. "
      + "Omettre tout critère absent ou désigné par ce, cette, actuel ou sélectionné. Ne fournis ni montant ni quantité ni identifiant interne.",
  };
}
