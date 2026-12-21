import Foundation

struct Workspace {
    let origin: URL

    static let current: Workspace = {
        #if DEBUG
        return Workspace(origin: URL(string: "http://localhost:3001")!)
        #else
        return Workspace(origin: URL(string: "https://hex-bc.vercel.app")!)
        #endif
    }()

    var home: URL { origin.appendingPathComponent("dashboard") }

    /// The affaire a page of the workspace belongs to.
    func affaire(_ url: URL?) -> String? {
        guard contains(url), let path = Self.encodedPath(url),
              let found = path.wholeMatch(of: #/\/dashboard\/affaires\/([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})(?:\/.*)?/#)
        else { return nil }
        return found.1.lowercased()
    }

    /// A page the server gives to a signed-in member only.
    func member(_ url: URL?) -> Bool {
        guard contains(url), let path = Self.encodedPath(url) else { return false }
        return path == "/dashboard" || path.hasPrefix("/dashboard/")
    }

    /// The sign-in page: whoever reads the screen next may be another member.
    func signIn(_ url: URL?) -> Bool {
        contains(url) && Self.encodedPath(url) == "/login"
    }

    private static func encodedPath(_ url: URL?) -> String? {
        url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: true) }?.percentEncodedPath
    }

    func contains(_ url: URL?) -> Bool {
        guard let url, let components = URLComponents(url: url, resolvingAgainstBaseURL: true) else {
            return false
        }
        return components.scheme?.lowercased() == origin.scheme &&
            components.percentEncodedHost?.lowercased() == origin.host &&
            components.port == origin.port && components.user == nil && components.password == nil
    }
}
