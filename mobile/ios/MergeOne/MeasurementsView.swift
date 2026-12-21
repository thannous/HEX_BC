import SwiftUI

struct MeasurementsView: View {
    @Binding var reading: Reading
    /// The page the reading was opened from: where a reading started afresh belongs.
    let shown: Origin
    @Environment(\.dismiss) private var dismiss
    @State private var leaving = false
    @State private var invalid = false
    @State private var copied = false
    @State private var reset = false
    @FocusState private var editing: Bool

    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.verticalSizeClass) private var heightClass
    private var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    private var compactEditor: Bool {
        !isPad && heightClass == .compact && editing
    }

    private var draft: Lengths {
        get { reading.lengths }
        nonmutating set { reading.lengths = newValue }
    }

    private var typed: String { draft.pending.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var title: String {
        guard compactEditor else { return "Relevé" }
        let total = "Total \(Lengths.metres(draft.total)) m"
        guard let last = draft.segments.last, !textSize.isAccessibilitySize else { return total }
        return "\(total) · dernier \(Lengths.metres(last.millimetres)) m"
    }

    // Keep the add button above the iPad keyboard in landscape. A stacked
    // summary still accommodates phones and larger accessibility text.
    private var summaryLayout: AnyLayout {
        if (isPad || heightClass == .compact) && !textSize.isAccessibilitySize {
            return AnyLayout(HStackLayout(spacing: 16))
        }
        return AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
    }

    var body: some View {
        NavigationStack {
            List {
                // On short landscape screens the total moves into the title so
                // the entire add button stays clear of the decimal keypad.
                if !compactEditor {
                    Section {
                        VStack(alignment: .leading, spacing: 2) {
                            Label(reading.origin.place, systemImage: reading.origin.affaireId == nil ? "ruler" : "folder")
                                .font(.headline).lineLimit(2)
                            Label("Non enregistré · perdu à la fermeture", systemImage: "icloud.slash")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("origine")
                    }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
                    Section {
                        summaryLayout {
                            VStack(alignment: .leading, spacing: 8) {
                                if let last = draft.segments.last {
                                    Text("Total · dernier tronçon \(Lengths.metres(last.millimetres)) m")
                                        .font(.subheadline)
                                } else {
                                    Text("Longueur totale").font(.subheadline)
                                }
                                Text("\(Lengths.metres(draft.total)) m")
                                    .font(.system(size: 38, weight: .semibold, design: .serif))
                                    .monospacedDigit().lineLimit(1).minimumScaleFactor(0.5)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            Button(action: copy) {
                                Label(copied ? "Total copié" : "Copier le total", systemImage: copied ? "checkmark" : "doc.on.doc")
                                    .frame(minHeight: 44)
                            }
                            .buttonStyle(.borderless)
                            .disabled(draft.segments.isEmpty)
                            .tint(.white)
                        }
                        .foregroundStyle(.white)
                    }
                    .listRowBackground(Color.ink)
                }
                Section {
                    HStack {
                        TextField("Longueur en mètres", text: $reading.lengths.pending)
                            .keyboardType(isPad ? .numbersAndPunctuation : .decimalPad)
                            .focused($editing)
                            .accessibilityIdentifier("longueur")
                            .onChange(of: draft.pending) {
                                invalid = false
                                copied = false
                            }
                            .onSubmit { if !draft.pending.isEmpty { add() } }
                            .frame(minHeight: 44)
                        Button("Ajouter", action: add)
                            .buttonStyle(.borderedProminent)
                            .controlSize(.large)
                    }
                    if invalid {
                        Text("Saisissez une longueur positive, comme 2,45. Trois décimales au maximum.")
                            .foregroundStyle(.red)
                    } else if !draft.pending.isEmpty {
                        Text("À ajouter · Hors total")
                            .foregroundStyle(.secondary)
                    }
                }
                if !draft.segments.isEmpty {
                    Section("Tronçons") {
                        ForEach(Array(draft.segments.enumerated()), id: \.element.id) { index, segment in
                            HStack {
                                Text("Tronçon \(index + 1)")
                                Spacer()
                                Text("\(Lengths.metres(segment.millimetres)) m").monospacedDigit()
                                Button(role: .destructive) {
                                    draft.remove(segment.id)
                                    copied = false
                                } label: {
                                    Image(systemName: "minus.circle").frame(width: 44, height: 44)
                                }
                                .buttonStyle(.borderless)
                                .accessibilityLabel("Retirer le tronçon \(index + 1)")
                            }
                        }
                    }
                    Button("Effacer le relevé", role: .destructive) { reset = true }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Color.paper)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Fermer", action: close)
                }
                // The floating keyboard toolbar overlaps Ajouter on compact phones.
                if editing && !isPad {
                    ToolbarItem(placement: .topBarLeading) {
                        Button {
                            editing = false
                        } label: {
                            Image(systemName: "keyboard.chevron.compact.down")
                                .frame(minWidth: 44, minHeight: 44)
                        }
                        .accessibilityLabel("Masquer le clavier")
                    }
                }
            }
            .confirmationDialog("Effacer tous les tronçons ?", isPresented: $reset, titleVisibility: .visible) {
                Button("Effacer", role: .destructive) {
                    reading.restart(shown)
                    copied = false
                    invalid = false
                }
                Button("Annuler", role: .cancel) {}
            }
            // A length typed but not added is never added or dropped silently, whichever way the sheet is left.
            .interactiveDismissDisabled(!typed.isEmpty)
            .alert("« \(typed) » n’est pas ajouté", isPresented: $leaving) {
                let valid = Lengths.parse(typed) != nil
                if valid {
                    Button("Ajouter") {
                        add()
                        dismiss()
                    }
                }
                Button("Abandonner", role: .destructive) {
                    draft.pending = ""
                    dismiss()
                }
                Button(valid ? "Continuer" : "Corriger", role: .cancel) {}
            } message: {
                if Lengths.parse(typed) == nil { Text("Cette saisie n’est pas une longueur valide.") }
            }
        }
    }

    private func close() {
        if typed.isEmpty {
            draft.pending = ""
            dismiss()
        } else {
            editing = false
            leaving = true
        }
    }

    private func add() {
        if draft.addPending() {
            copied = false
        } else {
            invalid = true
            editing = false
        }
    }

    private func copy() {
        UIPasteboard.general.setItems(
            [["public.utf8-plain-text": Lengths.metres(draft.total)]],
            options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(600)]
        )
        copied = true
        editing = false
    }
}
