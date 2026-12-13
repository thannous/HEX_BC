import Foundation

func cases(_ file: String) throws -> [[String]] {
    let source = try String(contentsOfFile: file + ".tsv", encoding: .utf8)
    return source.split(separator: "\n").map { line in
        let columns = line.components(separatedBy: "\t")
        precondition(columns.count == 3, "Format inattendu dans \(file)")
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
print("iOS · \(lengths.count) saisies, relevé et \(navigation.count) adresses validés.")
