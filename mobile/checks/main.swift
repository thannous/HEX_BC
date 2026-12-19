import Foundation

func cases(_ file: String, columns count: Int = 3) throws -> [[String]] {
    let source = try String(contentsOfFile: file + ".tsv", encoding: .utf8)
    return source.split(separator: "\n").map { line in
        let columns = line.components(separatedBy: "\t")
        precondition(columns.count == count, "Format inattendu dans \(file)")
        return columns
    }
}

let lengths = try cases("lengths")
for row in lengths {
    let value = Lengths.parse(row[0]) ?? 0
    precondition(value == Int(row[1]), "Saisie \(row[0])")
    if value != 0 { precondition(Lengths.metres(value) == row[2]) }
}

var draft = Lengths()
precondition(!draft.add("") && draft.total == 0)
for input in [" 4 ", "2,35", "2.65", "0,67"] {
    precondition(draft.add(input))
}
precondition(Lengths.metres(draft.total) == "9,67")
draft.remove(draft.segments[3].id)
precondition(!draft.add("-1") && draft.segments.count == 3)
precondition(Lengths.metres(draft.total) == "9,00")

draft = Lengths()
precondition(Lengths.metres(draft.total) == "0,00" && draft.segments.isEmpty)

draft.pending = "1,2345"
precondition(!draft.addPending() && draft.pending == "1,2345" && draft.total == 0)
draft.pending = "1,750"
precondition(draft.total == 0 && draft.addPending())
precondition(!draft.addPending() && draft.pending.isEmpty && draft.total == 1750 && draft.segments.count == 1)
draft.pending = "3"
draft = Lengths()
precondition(draft.pending.isEmpty && draft.total == 0)

let navigation = try cases("navigation")
for row in navigation {
    let origin = row[0] == "local" ? "http://localhost:3001" : "https://hex-bc.vercel.app"
    let workspace = Workspace(origin: URL(string: origin)!)
    precondition(workspace.home.absoluteString == origin + "/dashboard")
    precondition(workspace.contains(URL(string: row[2])) == (row[1] == "yes"), row[2])
}
let contexts = try cases("contexts", columns: 5)
for row in contexts {
    let workspace = Workspace(origin: URL(string: row[0] == "local" ? "http://localhost:3001" : "https://hex-bc.vercel.app")!)
    precondition((workspace.affaire(URL(string: row[1])) ?? "-") == row[2], row[1])
    precondition(workspace.signIn(URL(string: row[1])) == (row[3] == "yes"), row[1])
    precondition(workspace.member(URL(string: row[1])) == (row[4] == "yes"), row[1])
}

// Two fictional affaires, a poste of the first, and what their pages state of themselves.
let a = "3f2b8c1e-5a47-4d09-9c6e-1b2a3c4d5e6f", b = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f"
let poste = "9a8b7c6d-1e2f-4a3b-8c4d-5e6f7a8b9c0d", other = "1b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e"
let onA = Origin(affaireId: a, labels: [a.uppercased(), " Résidence\tfictive ", "", "ignoré", "ignoré"])
let onPoste = Origin(affaireId: a, labels: [a, "Résidence fictive", poste, "Réseau EF", "R+1"])
let onOther = Origin(affaireId: a, labels: [a, "Résidence fictive", other, "Évacuation", ""])
let onB = Origin(affaireId: b, labels: [a, "Résidence fictive", poste, "Réseau EF", "R+1"])
precondition(onA.affaire == "Résidence fictive" && onA.posteId == nil && onA.poste.isEmpty)
precondition(onPoste.poste == "Réseau EF" && onPoste.zone == "R+1")
precondition(onB.affaireId == b && onB.affaire.isEmpty && onB.posteId == nil)
precondition(Origin(affaireId: a, labels: nil).affaire.isEmpty && Origin(affaireId: nil, labels: [a, "x", "", "", ""]) == .free)
precondition(Origin.clean(String(repeating: "x", count: 80)).count == 60)
precondition(Origin.clean(String(repeating: "😀", count: 80)).count == 60 && Origin.clean(String(repeating: "😀", count: 80)).hasSuffix("😀…"))

var reading = Reading()
precondition(reading.open(onPoste) == .ready && reading.origin == onPoste)
precondition(reading.open(onB) == .ready && reading.origin == onB)
reading.restart(onPoste)
for input in ["4", "2", "3"] { precondition(reading.lengths.add(input)) }
precondition(reading.open(onPoste) == .ready && reading.open(onA) == .ready && reading.open(.free) == .ready)
precondition(reading.open(onOther) == .elsewhere && reading.open(onB) == .elsewhere)
precondition(reading.origin == onPoste && reading.lengths.total == 9000)
reading.keep(onB)
precondition(reading.open(onB) == .ready && reading.origin == onPoste)
precondition(reading.open(onOther) == .elsewhere)
precondition(reading.lengths.add("0,001") && Lengths.metres(reading.lengths.total) == "9,001")

reading.signedOut()
precondition(reading.origin.earlier && reading.origin.affaireId == nil && reading.origin.affaire.isEmpty
    && reading.origin.poste.isEmpty && reading.lengths.total == 9001)
precondition(reading.open(onB) == .earlierSession && reading.open(.free) == .earlierSession)
reading.keep(.free)
precondition(reading.open(.free) == .ready && reading.open(onB) == .ready && reading.origin.earlier)
reading.signedOut()
precondition(reading.open(.free) == .earlierSession)
reading.restart(onB)
precondition(reading.isEmpty && reading.origin == onB && reading.lengths.total == 0)

reading.lengths.pending = "1,750"
precondition(!reading.isEmpty && reading.open(onA) == .elsewhere && reading.lengths.total == 0)
reading.lengths.pending = ""
reading.signedOut()
precondition(reading.origin == .free && reading.open(onA) == .ready)

print("iOS · \(lengths.count) saisies, relevé, \(navigation.count) adresses et \(contexts.count) contextes validés.")
