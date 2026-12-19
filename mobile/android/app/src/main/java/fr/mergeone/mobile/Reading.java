package fr.mergeone.mobile;

/**
 * The reading in progress, held in memory only, and where it was started. It follows no page: another affaire or
 * another member never takes it over without being asked.
 */
final class Reading {
    enum Opening { READY, ELSEWHERE, EARLIER_SESSION }

    final Lengths lengths = new Lengths();
    private Origin origin = Origin.FREE;
    /** The page the member chose to keep this reading on. */
    private Origin kept;

    Origin origin() { return origin; }

    boolean empty() {
        return lengths.size() == 0 && lengths.pending.isEmpty();
    }

    /** An empty reading belongs to the page shown. Any other is kept as it is, and may need a choice first. */
    Opening open(Origin shown) {
        if (empty()) {
            restart(shown);
            return Opening.READY;
        }
        if (shown.same(kept)) return Opening.READY;
        // What an earlier session left is asked about once: resumed, it has no affaire left to tell from the one shown.
        if (origin.earlier) return kept == null ? Opening.EARLIER_SESSION : Opening.READY;
        return origin.differs(shown) ? Opening.ELSEWHERE : Opening.READY;
    }

    void keep(Origin shown) {
        kept = shown;
    }

    void restart(Origin shown) {
        lengths.clear();
        origin = shown;
        kept = null;
    }

    /** The sign-in page was shown: the lengths stay, what names their affaire goes. */
    void signedOut() {
        if (empty()) restart(Origin.FREE);
        else {
            origin = origin.forgotten();
            kept = null;
        }
    }
}
