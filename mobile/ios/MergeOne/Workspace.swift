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

    func contains(_ url: URL?) -> Bool {
        guard let url, let components = URLComponents(url: url, resolvingAgainstBaseURL: true) else {
            return false
        }
        return components.scheme?.lowercased() == origin.scheme &&
            components.percentEncodedHost?.lowercased() == origin.host &&
            components.port == origin.port && components.user == nil && components.password == nil
    }
}
