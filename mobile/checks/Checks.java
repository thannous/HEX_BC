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
        System.out.printf("Android · %d saisies, relevé et %d adresses validés.%n",
            lengths.size(), navigation.size());
    }
}
