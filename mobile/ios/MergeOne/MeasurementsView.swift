import SwiftUI

struct MeasurementsView: View {
    @Binding var draft: Lengths
    @Environment(\.dismiss) private var dismiss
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

    private var title: String {
        guard compactEditor else { return "Relevé libre" }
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
                        TextField("Longueur en mètres", text: $draft.pending)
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
                } footer: {
                    Text("Ce relevé reste indépendant des affaires et des devis. Copiez le total avant de quitter l’application.")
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
                    Button("Fermer") { dismiss() }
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
                    draft = Lengths()
                    copied = false
                    invalid = false
                }
                Button("Annuler", role: .cancel) {}
            }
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
