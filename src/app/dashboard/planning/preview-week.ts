import type { Part, Person, Shift, Site, Week } from "./model";

// The fixture is constructed in the server page, after checking the active membership.
const roster = [
  ["Inès Morel", "Malik Benali", "Léa Allard", "Nadia Delmas", "Tom Perret", "Lison André", "Samir Perrin"],
  ["Hugo Lima", "Sofia Perez", "Noé Colin", "Basile David", "Tim Boulay", "Iris Noel", "Yanis Marchal"],
  ["Sarah Petit", "Robin Faure", "Axel Sorel", "Victor Costa", "Anna Laroche", "Nassim Vidal", "Joël Robin"],
  [
    "Théo Meunier",
    "Yasmine Durand",
    "Émile Laurent",
    "Amel Dumont",
    "Rayan Bonnet",
    "Olivier Lemoine",
    "Karen Marin",
  ],
  [
    "Salomé Leroy",
    "Antoine Meyer",
    "Mia Gauthier",
    "Bilal Roche",
    "Arthur Legrand",
    "Lucie Arnaud",
    "Nicolas Blanc",
  ],
  ["Mattéo Moreau", "Lisa Mercier", "Paul Roy", "Mélissa Garnier", "Elias Collet", "Jade Martin", "Adam Caron"],
  ["Lina Vasseur", "Marc Aubin", "Nora Lebon", "Ali Benomar"],
  ["Éloïse Daniel", "Simon Masson", "Ilyes Bernard", "Maxime Aubry"],
];
const teams = ["Nord", "Sud", "Montage", "Plomberie", "Finitions", "Maintenance", "Delta Pose", "Épure Fluides"];
const defaults: Site[] = ["R", "P", "C", "V", "Q", "L", "C", "V"];
function shift(code: string, absence = 0, plan = code, missing = false): Shift {
  function split(value: string): Part[] {
    const parts: Part[] = [];
    // « 3V@11 » plans three hours at site V from 11 h, whatever the previous slot.
    for (const token of value.split(" ")) {
      if (!token) continue;
      const [slot, from] = token.split("@");
      parts.push({ hours: Number(slot[0]), site: slot[1] as Site, ...(from ? { from: Number(from) } : {}) });
    }
    return parts;
  }
  const parts = missing ? [] : split(code);
  return {
    present: code ? 7 - absence : 0,
    absence,
    plan: split(plan),
    parts,
    approved: parts,
    pending: missing,
  };
}
export function previewWeek(): Week {
  const people: Person[] = roster.flatMap((group, index) =>
    group.map((name, n) => {
      const supplier = index >= 6;
      const team = teams[index];
      const site = index < 2 && n >= 3 ? (index === 0 ? "C" : "V") : defaults[index];
      const id = supplier ? (index === 6 ? "DP" : "EF") + "-0" + (n + 1) : "M0" + (41 + index * 7 + n);
      return { id, name, team, supplier, shifts: Array.from({ length: 5 }, () => shift("7" + site)) };
    }),
  );
  // Keep the six pilot payroll numbers stable as the teams grow.
  const [, malik, lea] = people;
  malik.shifts = [shift("7R"), shift("7R"), shift("4R 3P"), shift("4P", 3, "7P"), shift("7P")];
  lea.shifts[1] = shift("", 7);
  for (let i = 3; i < 7; i++) people[i].id = "M0" + (44 + i);
  const [hugo, sofia, noe] = people.slice(7, 10);
  hugo.id = "M044";
  sofia.id = "M045";
  noe.id = "M046";
  hugo.shifts[4] = shift("7P", 0, "7P", true);
  sofia.shifts[3] = shift("4R 3P", 0, "7P");
  noe.shifts[1] = shift("7R");
  noe.shifts[3] = shift("7P", 0, "4P 3D");
  noe.shifts[4] = shift("7D");
  // Two site managers booked the same hour: the plan overlaps and leaves the end of the day free.
  people[15].shifts[1] = shift("7C", 0, "4C 3V@11");
  people[18].shifts[1] = shift("", 7);
  people[25].shifts[4] = shift("7D");
  people[33].shifts = Array.from({ length: 5 }, () => shift("", 7));
  people[38].shifts[0] = shift("3L", 4);
  people[49].shifts[2] = shift("", 0, "7V");
  return {
    people,
    tickets: [
      {
        team: teams[6],
        site: "C",
        ref: "RG-501",
        contract: "ST-024",
        invoice: "DP-126",
        work: "Pose des supports · aile est",
        rate: 50,
        limit: 140,
        budget: 136,
        disputed: true,
        stage: "disputed",
      },
      {
        team: teams[7],
        site: "V",
        ref: "RG-502",
        contract: "ST-027",
        invoice: "EF-213",
        work: "Montage des collecteurs · niveau 2",
        rate: 60,
        limit: 140,
        budget: 133,
        disputed: false,
        stage: "ready",
      },
    ],
  };
}
