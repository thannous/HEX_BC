import { z } from "zod";

import type { SendBlocker, SendBlockersReading } from "@/lib/estimates/send-blockers";

export const SEND_BLOCKERS_TOOL_NAME = "lire_blocages_envoi";
export const SEND_BLOCKERS_ACTIVITY = "Lecture du contrôle d’envoi";
const DESCRIPTION = "Lit ce qui empêche l’envoi d’un devis en brouillon : les points bloquants puis les avertissements du contrôle d’envoi, avec leur libellé, leur description, leur nombre, s’ils peuvent être forcés et les trois premières lignes concernées dans l’ordre du devis. Lecture seule : rien n’est forcé, corrigé ni envoyé. Un devis déjà émis n’est plus contrôlé.";
export const SEND_BLOCKERS_TOOL_DESCRIPTION = `${DESCRIPTION} Cite chaque ligne telle qu’elle est donnée dans \`lignes\`.`;

/** The tool on the open estimate, for Web MCP: the page gives the estimate. */
export const sendBlockersPageTool = {
  name: SEND_BLOCKERS_TOOL_NAME,
  description: `${DESCRIPTION} Porte sur le devis ouvert.`,
  input: z.strictObject({}),
};

/** A line citation the chatbox renders as a link; its title cannot close the citation early. */
function lineCitation(versionId: string, id: string, title: string) {
  const label = title.replace(/[\]\n\r|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 160) || "Sans titre";
  return `[[ligne:${versionId}/${id}|${label}]]`;
}

const TARGETS = { lines: "lignes du devis", register: "registre de l’affaire", version: "devis entier" } as const;

/** The reading in the words of the neighbouring tools: no raw identifier outside the line citations. */
export function sendBlockersToolOutput(reading: SendBlockersReading) {
  if (!reading.draft) return { brouillon: false, message: reading.message };
  const flag = (blocker: SendBlocker) => ({
    libelle: blocker.label,
    description: blocker.description,
    nombre: blocker.count,
    ...(blocker.forcing ? { forcage: blocker.forcing === "never" ? "Ne peut pas être forcé" : "Peut être forcé par un administrateur" } : {}),
    porte_sur: TARGETS[blocker.target.kind],
    ...(blocker.target.kind === "lines" ? {
      lignes: blocker.target.lines.map((line) => lineCitation(reading.versionId, line.id, line.title)),
      autres_lignes: blocker.target.more,
    } : {}),
  });
  return {
    brouillon: true,
    controle_le: reading.checkedAt,
    envoi_possible: reading.blocking.length === 0,
    bloquants: reading.blocking.map(flag),
    avertissements: reading.warnings.map(flag),
  };
}
