import SwiftUI
import WebKit

@main
struct MergeOneApp: App {
    var body: some Scene {
        WindowGroup {
            WorkspaceView()
        }
    }
}

private struct WorkspaceView: View {
    @StateObject private var session = WebSession()
    @State private var draft = Lengths()
    @State private var measuring = false
    @Environment(\.scenePhase) private var phase

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Button(action: session.back) {
                    Image(systemName: "chevron.backward")
                        .font(.headline)
                        .frame(width: 44, height: 44)
                }
                .disabled(!session.canGoBack)
                .accessibilityLabel("Retour")
                Text("MergeOne")
                    .font(.system(.headline, design: .serif))
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                Button {
                    measuring = true
                } label: {
                    Label("Relevé", systemImage: "ruler")
                        .font(.subheadline.weight(.semibold))
                        .frame(minHeight: 44)
                }
                .accessibilityHint("Additionner des longueurs sur cet appareil")
                Menu {
                    Button("Accueil", systemImage: "house", action: session.home)
                    Button("Actualiser", systemImage: "arrow.clockwise", action: session.retry)
                } label: {
                    Image(systemName: "ellipsis.circle")
                        .font(.title3)
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Navigation")
            }
            .padding(.horizontal, 4)
            .foregroundStyle(.tint)
            Divider()
            ZStack {
                WorkspaceBrowser(browser: session.browser)
                    .opacity(session.unavailable ? 0 : 1)
                    .accessibilityHidden(session.unavailable)
                if session.unavailable {
                    ScrollView {
                        ContentUnavailableView {
                            Label("Espace indisponible", systemImage: "wifi.exclamationmark")
                        } description: {
                            Text("Vérifiez votre connexion ou continuez votre relevé hors ligne.")
                        } actions: {
                            Button("Réessayer", action: session.retry)
                                .buttonStyle(.borderedProminent)
                            Button("Ouvrir le relevé") { measuring = true }
                                .buttonStyle(.bordered)
                        }
                    }
                }
            }
            .overlay(alignment: .top) {
                if session.loading {
                    ProgressView().progressViewStyle(.linear)
                        .accessibilityLabel("Chargement de MergeOne")
                }
            }
        }
        .background(Color.paper)
        .tint(Color.ink)
        .preferredColorScheme(.light)
        .sheet(isPresented: $measuring) {
            MeasurementsView(draft: $draft)
                .tint(Color.ink)
        }
        .alert("Quitter MergeOne ?", isPresented: $session.askExternal) {
            Button("Annuler", role: .cancel, action: session.cancelExternal)
            Button("Ouvrir dans le navigateur", action: session.openExternal)
        } message: {
            Text("Le lien ouvre \(session.externalHost) dans une autre application.")
        }
        .alert("Lien indisponible", isPresented: $session.blocked) {
            Button("Fermer", role: .cancel) {}
        } message: {
            Text("Cette adresse ne peut pas être ouverte dans MergeOne.")
        }
        .overlay {
            if phase != .active { Color.paper.ignoresSafeArea() }
        }
    }
}

private struct WorkspaceBrowser: UIViewRepresentable {
    let browser: WKWebView
    func makeUIView(context: Context) -> WKWebView { browser }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

extension Color {
    static let ink = Color(red: 0.075, green: 0.169, blue: 0.278)
    static let paper = Color(red: 0.980, green: 0.976, blue: 0.961)
}
