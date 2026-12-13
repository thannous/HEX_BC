import { describe, expect, it } from "vitest";
import { consultationDeadline } from "./consultation-deadline";

const label = "Date limite de remise des offres";

describe("échéance de remise du règlement", () => {
  it("retient la remise explicitement datée et sa page, indépendamment des questions et de l'édition", () => {
    expect(consultationDeadline([
      "DCE 26-041 / 11.12.2026 / Indice A",
      "DATE LIMITE DE REMISE DES OFFRES\nVendredi 22 janvier 2027 à 12 h, heure de Paris " +
        "Adresser les questions à la maîtrise d’ouvrage avant le 15 janvier 2027 à 12 h.",
    ])).toEqual({ value: "2027-01-22T12:00", page: 2 });
  });

  it("accepte la répétition d’une même échéance en chiffres ou en lettres", () => {
    expect(consultationDeadline([
      "Date et heure limite de réception des offres : 03/08/2027 à 09:05",
      "Dépôt des offres au plus tard le 3 août 2027 à 9 h 05",
    ])).toEqual({ value: "2027-08-03T09:05", page: 1 });
  });

  it.each([
    "Date limite de remise des questions le 22 janvier 2027 à 12 h",
    "Date limite de remise des offres : 31 février 2027 à 09 h",
    "Date limite de remise des offres le vendredi 23 janvier 2027 à 12 h",
    "Date limite de remise des offres le 22 janvier 2027",
    "Date limite de remise des offres le 22 janvier à 12 h",
    "Date limite de remise des offres le 22 janvier 2027 à 12 h 60",
    "Date limite de remise des offres le 22 janvier 2027 à 12 h, heure de Montréal",
    "Date limite de remise des offres le 22 janvier 2027 à 12 h UTC",
    "Date limite de remise des offres le 22 janvier 2027 à 12 h ou 14 h",
    "Date limite de remise des offres le 22 janvier 2027 à 12 h (heure de Paris) ou 14 h",
    "Ancienne date limite de dépôt des offres le 22 janvier 2027 à 12 h",
    "Date limite de remise des offres le 28 mars 2027 à 2h30",
    "Date limite de remise des offres le 31 octobre 2027 à 2h30",
  ])("écarte une échéance imprécise ou incohérente (%s)", line => {
    expect(consultationDeadline([line])).toBeNull();
  });

  it("écarte les dates différentes, partielles ou reportées sur une autre page", () => {
    const first = label + " le 22 janvier 2027 à 12 h";
    expect(consultationDeadline([first, label + " le 26 janvier 2027 à 12 h"])).toBeNull();
    expect(consultationDeadline([first, label + " le 26 janvier 2027"])).toBeNull();
    expect(consultationDeadline([first, "Échéance reportée au 26 janvier 2027"])).toBeNull();
  });
});
