import Foundation

/// A temporary, local reading in whole millimetres. No project or account data.
struct Lengths {
    struct Segment: Identifiable {
        let id = UUID()
        let millimetres: Int
    }

    // An unconfirmed entry survives presentation changes but cannot affect the total.
    var pending = ""
    private(set) var segments: [Segment] = []
    private(set) var total = 0

    static func parse(_ raw: String) -> Int? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.wholeMatch(of: #/[0-9]{1,6}([.,][0-9]{1,3})?/#) != nil else { return nil }
        let parts = text.split { $0 == "." || $0 == "," }
        let whole = Int(parts[0]) ?? 0
        let fraction = parts.count == 2 ? Int((parts[1] + "000").prefix(3)) ?? 0 : 0
        let result = whole * 1000 + fraction
        return result > 0 ? result : nil
    }

    static func metres(_ mm: Int) -> String {
        let fraction = String(mm % 1000 + 1000).dropFirst()
        return "\(mm / 1000)," + (fraction.last == "0" ? fraction.dropLast() : fraction)
    }

    mutating func addPending() -> Bool {
        guard add(pending) else { return false }
        pending = ""
        return true
    }

    @discardableResult
    mutating func add(_ input: String) -> Bool {
        guard let value = Self.parse(input) else { return false }
        segments.append(Segment(millimetres: value))
        total += value
        return true
    }

    mutating func remove(_ id: UUID) {
        guard let index = segments.firstIndex(where: { $0.id == id }) else { return }
        total -= segments.remove(at: index).millimetres
    }
}
