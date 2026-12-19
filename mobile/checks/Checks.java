package fr.mergeone.mobile;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

public final class Checks {
    private static void check(boolean passed, String label) {
        if (!passed) throw new AssertionError(label);
    }

    public static void main(String[] args) throws Exception {
        List<String> lengths = Files.readAllLines(Path.of("lengths.tsv"));
        for (String line : lengths) {
            String[] row = line.split("\t");
            long value = Lengths.parse(row[0]);
            check(value == Long.parseLong(row[1]), line);
            if (value != 0) check(Lengths.metres(value).equals(row[2]), line);
        }

        Lengths draft = new Lengths();
        check(!draft.add("") && draft.size() == 0, "Saisie vide");
        for (String input : List.of(" 4 ", "2,35", "2.65", "0,67")) {
            check(draft.add(input), input);
        }
        check(draft.total().equals("9,67") && draft.at(3).equals("0,67"), "Total");
        draft.remove(3);
        check(!draft.add("-1") && draft.size() == 3, "Rejet sans modification");
        check(draft.total().equals("9,00"), "Retrait du dernier tronçon");

        draft.clear();
        check(draft.total().equals("0,00") && draft.size() == 0, "Effacement");

        draft.pending = "1,2345";
        check(!draft.addPending() && draft.pending.equals("1,2345") && draft.size() == 0, "Texte refusé conservé");
        draft.pending = "1,750";
        check(draft.total().equals("0,00") && draft.addPending(), "Ajout explicite");
        check(!draft.addPending() && draft.pending.isEmpty() && draft.total().equals("1,75")
            && draft.size() == 1, "Double validation sans doublon");
        draft.pending = "3";
        draft.clear();
        check(draft.pending.isEmpty() && draft.size() == 0, "Effacement de la saisie");

        List<String> navigation = Files.readAllLines(Path.of("navigation.tsv"));
        for (String line : navigation) {
            String[] row = line.split("\t");
            String origin = row[0].equals("local") ? "http://localhost:3001" : "https://hex-bc.vercel.app";
            Workspace workspace = new Workspace(origin);
            check(workspace.home().equals(origin + "/dashboard"), "Accueil");
            check(workspace.contains(row[2]) == row[1].equals("yes"), line);
        }
        List<String> contexts = Files.readAllLines(Path.of("contexts.tsv"));
        for (String line : contexts) {
            String[] row = line.split("\t");
            Workspace workspace = new Workspace(row[0].equals("local") ? "http://localhost:3001" : "https://hex-bc.vercel.app");
            String affaire = workspace.affaire(row[1]);
            check(row[2].equals(affaire == null ? "-" : affaire), line);
            check(workspace.signIn(row[1]) == row[3].equals("yes"), line);
            check(workspace.member(row[1]) == row[4].equals("yes"), line);
        }

        // Two fictional affaires, a poste of the first, and what their pages state of themselves.
        String a = "3f2b8c1e-5a47-4d09-9c6e-1b2a3c4d5e6f", b = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
        String poste = "9a8b7c6d-1e2f-4a3b-8c4d-5e6f7a8b9c0d", other = "1b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e";
        Origin onA = Origin.of(a, new String[] { a.toUpperCase(), " Résidence\tfictive ", "", "ignoré", "ignoré" });
        Origin onPoste = Origin.of(a, new String[] { a, "Résidence fictive", poste, "Réseau EF", "R+1" });
        Origin onOther = Origin.of(a, new String[] { a, "Résidence fictive", other, "Évacuation", "" });
        Origin onB = Origin.of(b, new String[] { a, "Résidence fictive", poste, "Réseau EF", "R+1" });
        check(onA.affaire.equals("Résidence fictive") && onA.posteId == null && onA.poste.isEmpty(), "Affaire nommée");
        check(onPoste.poste.equals("Réseau EF") && onPoste.zone.equals("R+1"), "Poste nommé");
        check(b.equals(onB.affaireId) && onB.affaire.isEmpty() && onB.posteId == null, "Libellés d’une autre affaire écartés");
        check(Origin.of(a, null).affaire.isEmpty() && Origin.of(null, new String[] { a, "x", "", "", "" }) == Origin.FREE, "Sans libellé");
        check(Origin.clean("x".repeat(80)).length() == 60, "Libellé borné");
        String faces = Origin.clean("😀".repeat(80));
        check(faces.codePointCount(0, faces.length()) == 60 && faces.endsWith("😀…"), "Libellé borné sans couper un caractère");

        Reading reading = new Reading();
        check(reading.open(onPoste) == Reading.Opening.READY && reading.origin() == onPoste, "Relevé vide rattaché à la page");
        check(reading.open(onB) == Reading.Opening.READY && reading.origin() == onB, "Relevé vide jamais retenu");
        reading.restart(onPoste);
        for (String input : List.of("4", "2", "3")) check(reading.lengths.add(input), input);
        check(reading.open(onPoste) == Reading.Opening.READY && reading.open(onA) == Reading.Opening.READY
            && reading.open(Origin.FREE) == Reading.Opening.READY, "Même poste, même affaire, hors affaire");
        check(reading.open(onOther) == Reading.Opening.ELSEWHERE && reading.open(onB) == Reading.Opening.ELSEWHERE, "Autre poste, autre affaire");
        check(reading.origin() == onPoste && reading.lengths.total().equals("9,00"), "Aucun transfert automatique");
        reading.keep(onB);
        check(reading.open(onB) == Reading.Opening.READY && reading.origin() == onPoste, "Reprise sans changer l’origine");
        check(reading.open(onOther) == Reading.Opening.ELSEWHERE, "Reprise limitée à la page choisie");
        check(reading.lengths.add("0,001") && reading.lengths.total().equals("9,001"), "Ajout hors connexion");

        reading.signedOut();
        check(reading.origin().earlier && reading.origin().affaireId == null && reading.origin().affaire.isEmpty()
            && reading.origin().poste.isEmpty() && reading.lengths.total().equals("9,001"), "Connexion : longueurs gardées, affaire oubliée");
        check(reading.open(onB) == Reading.Opening.EARLIER_SESSION && reading.open(Origin.FREE) == Reading.Opening.EARLIER_SESSION,
            "Connexion : choix demandé");
        reading.keep(Origin.FREE);
        check(reading.open(Origin.FREE) == Reading.Opening.READY && reading.open(onB) == Reading.Opening.READY
            && reading.origin().earlier, "Reprise après connexion : une seule question");
        reading.signedOut();
        check(reading.open(Origin.FREE) == Reading.Opening.EARLIER_SESSION, "Nouvelle connexion, nouveau choix");
        reading.restart(onB);
        check(reading.empty() && reading.origin() == onB && reading.lengths.total().equals("0,00"), "Nouvelle mesure");

        reading.lengths.pending = "1,750";
        check(!reading.empty() && reading.open(onA) == Reading.Opening.ELSEWHERE && reading.lengths.total().equals("0,00"),
            "Saisie en attente : ni perdue ni ajoutée");
        reading.lengths.pending = "";
        reading.signedOut();
        check(reading.origin() == Origin.FREE && reading.open(onA) == Reading.Opening.READY, "Relevé vide après connexion");

        System.out.printf("Android · %d saisies, relevé, %d adresses et %d contextes validés.%n",
            lengths.size(), navigation.size(), contexts.size());
    }
}
