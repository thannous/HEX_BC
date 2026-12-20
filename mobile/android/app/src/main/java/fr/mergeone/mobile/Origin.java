package fr.mergeone.mobile;

import java.util.Locale;
import java.util.Objects;

/** The page a reading was started on. Its labels are display text from that page, never an address to write to. */
final class Origin {
    static final Origin FREE = new Origin(null, null, "", "", "", false);
    /** Started before the sign-in page was last shown: what named its affaire is gone. */
    static final Origin FORGOTTEN = new Origin(null, null, "", "", "", true);
    private static final int LONGEST = 60;

    final String affaireId;
    final String posteId;
    final String affaire;
    final String poste;
    final String zone;
    /** Started before the sign-in page was last shown: its labels are gone. */
    final boolean earlier;

    private Origin(String affaireId, String posteId, String affaire, String poste, String zone, boolean earlier) {
        this.affaireId = affaireId;
        this.posteId = affaireId == null ? null : posteId;
        this.affaire = affaire;
        this.poste = poste;
        this.zone = zone;
        this.earlier = earlier;
    }

    /**
     * `affaireId`: the affaire of the address shown, null outside one. `labels`: what the page states of itself (affaire
     * id, affaire, poste id, poste, zone); those of another affaire, left by a page on its way out, are dropped.
     */
    static Origin of(String affaireId, String[] labels) {
        if (affaireId == null) return FREE;
        if (labels == null || labels.length != 5 || !affaireId.equalsIgnoreCase(labels[0].trim())) {
            return new Origin(affaireId, null, "", "", "", false);
        }
        String posteId = labels[2].trim().toLowerCase(Locale.ROOT);
        boolean poste = posteId.matches(Workspace.ID);
        return new Origin(affaireId, poste ? posteId : null, clean(labels[1]), poste ? clean(labels[3]) : "",
            poste ? clean(labels[4]) : "", false);
    }

    /** Another affaire, or another poste of the same one. A page outside any affaire is nowhere else. */
    boolean differs(Origin shown) {
        if (shown.affaireId == null) return false;
        if (!shown.affaireId.equals(affaireId)) return true;
        return posteId != null && shown.posteId != null && !posteId.equals(shown.posteId);
    }

    boolean same(Origin other) {
        return other != null && earlier == other.earlier && Objects.equals(affaireId, other.affaireId)
            && Objects.equals(posteId, other.posteId);
    }

    static String clean(String label) {
        String text = label.replaceAll("[\\s\\p{Cc}]+", " ").trim();
        if (text.codePointCount(0, text.length()) <= LONGEST) return text;
        return text.substring(0, text.offsetByCodePoints(0, LONGEST - 1)).trim() + "…";
    }
}
