import Foundation

/// The page a reading was started on. Its labels are display text from that page, never an address to write to.
struct Origin: Equatable {
    static let free = Origin()
    private static let longest = 60

    private(set) var affaireId: String?
    private(set) var posteId: String?
    private(set) var affaire = ""
    private(set) var poste = ""
    private(set) var zone = ""
    /// Started before the sign-in page was last shown: its labels are gone.
    private(set) var earlier = false

    private init() {}

    /// `affaireId`: the affaire of the address shown, nil outside one. `labels`: what the page states of itself (affaire
    /// id, affaire, poste id, poste, zone); those of another affaire, left by a page on its way out, are dropped.
    init(affaireId: String?, labels: [String]?) {
        guard let affaireId else { return }
        self.affaireId = affaireId
        guard let labels, labels.count == 5,
              labels[0].trimmingCharacters(in: .whitespaces).lowercased() == affaireId.lowercased() else { return }
        affaire = Self.clean(labels[1])
        let id = labels[2].trimmingCharacters(in: .whitespaces).lowercased()
        guard id.wholeMatch(of: #/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/#) != nil else { return }
        posteId = id
        poste = Self.clean(labels[3])
        zone = Self.clean(labels[4])
    }

    static let forgotten: Origin = {
        var origin = Origin()
        origin.earlier = true
        return origin
    }()

    /// Another affaire, or another poste of the same one. A page outside any affaire is nowhere else.
    func differs(from shown: Origin) -> Bool {
        guard let there = shown.affaireId else { return false }
        if there != affaireId { return true }
        guard let posteId, let other = shown.posteId else { return false }
        return posteId != other
    }

    func same(as other: Origin?) -> Bool {
        guard let other else { return false }
        return earlier == other.earlier && affaireId == other.affaireId && posteId == other.posteId
    }

    static func clean(_ label: String) -> String {
        let text = label.replacing(#/[\s\p{Cc}]+/#, with: " ").trimmingCharacters(in: .whitespaces)
        guard text.count > longest else { return text }
        return text.prefix(longest - 1).trimmingCharacters(in: .whitespaces) + "…"
    }
}

/// The reading in progress, held in memory only, and where it was started. It follows no page: another affaire or
/// another member never takes it over without being asked.
struct Reading {
    enum Opening { case ready, elsewhere, earlierSession }

    var lengths = Lengths()
    private(set) var origin = Origin.free
    /// The page the member chose to keep this reading on.
    private var kept: Origin?

    var isEmpty: Bool { lengths.segments.isEmpty && lengths.pending.isEmpty }

    /// An empty reading belongs to the page shown. Any other is kept as it is, and may need a choice first.
    mutating func open(_ shown: Origin) -> Opening {
        if isEmpty {
            restart(shown)
            return .ready
        }
        if shown.same(as: kept) { return .ready }
        // What an earlier session left is asked about once: resumed, it has no affaire left to tell from the one shown.
        if origin.earlier { return kept == nil ? .earlierSession : .ready }
        return origin.differs(from: shown) ? .elsewhere : .ready
    }

    mutating func keep(_ shown: Origin) {
        kept = shown
    }

    mutating func restart(_ shown: Origin) {
        lengths = Lengths()
        origin = shown
        kept = nil
    }

    /// The sign-in page was shown: the lengths stay, what names their affaire goes.
    mutating func signedOut() {
        if isEmpty {
            restart(.free)
        } else {
            origin = .forgotten
            kept = nil
        }
    }
}
