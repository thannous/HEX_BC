import SwiftUI
import WebKit

/// The website owns sign-in, authorization and cookies. Native features never read them.
@MainActor
final class WebSession: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate {
    let browser = WKWebView()
    private let workspace = Workspace.current
    @Published private(set) var unavailable = false
    @Published private(set) var loading = true
    @Published private(set) var canGoBack = false
    @Published var blocked = false
    @Published var askExternal = false
    private var externalURL: URL?
    var externalHost: String { externalURL?.host ?? "" }
    /// The sign-in page was shown.
    var onSignIn: () -> Void = {}
    private var signedOutTold = false
    // What the page shown states of itself for a reading (SurveyOrigin on the site): text to display, read once on request.
    private static let origin = """
        (function(){var d=document.documentElement.dataset;\
        return [d.releveAffaireId,d.releveAffaire,d.relevePosteId,d.relevePoste,d.releveZone]\
        .map(function(v){return String(v||'').replace(/\\s+/g,' ')}).join('\\n')})()
        """
    private var historyObservation: NSKeyValueObservation?
    private var locationObservation: NSKeyValueObservation?

    override init() {
        super.init()
        browser.navigationDelegate = self
        browser.uiDelegate = self
        browser.allowsBackForwardNavigationGestures = true
        browser.scrollView.contentInsetAdjustmentBehavior = .never
        browser.isOpaque = false
        historyObservation = browser.observe(\.canGoBack, options: [.initial, .new]) { [weak self] _, _ in
            Task { @MainActor in
                guard let self else { return }
                self.canGoBack = self.browser.canGoBack
            }
        }
        // Next.js navigates without a new document. WebKit otherwise keeps the
        // sign-in keyboard's automatic zoom over the dashboard and the plan.
        locationObservation = browser.observe(\.url, options: [.old, .new]) { [weak self] _, change in
            let from = change.oldValue ?? nil, to = change.newValue ?? nil
            Task { @MainActor in
                guard let self else { return }
                // Once per sign-out: sign-up and the legal pages lead back to the sign-in page without a new session.
                if self.workspace.signIn(to) {
                    if !self.signedOutTold { self.onSignIn() }
                    self.signedOutTold = true
                } else if self.workspace.member(to) { self.signedOutTold = false }
                guard let from, let to, from.path == "/login", to.path != "/login", self.workspace.contains(to) else { return }
                let scroll = self.browser.scrollView
                scroll.setZoomScale(scroll.minimumZoomScale, animated: false)
            }
        }
        home()
    }

    func home() {
        unavailable = false
        browser.load(URLRequest(url: workspace.home))
    }

    /// The page shown, as the origin of a reading opened now: outside an affaire, or unavailable, it is a free one.
    func shown(_ result: @escaping (Origin) -> Void) {
        guard !unavailable, let affaire = workspace.affaire(browser.url) else { return result(.free) }
        // A page that never answers must not keep the reading closed.
        var answered = false
        let once: ([String]?) -> Void = { labels in
            guard !answered else { return }
            answered = true
            result(Origin(affaireId: affaire, labels: labels))
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { once(nil) }
        browser.evaluateJavaScript(Self.origin) { value, _ in
            once((value as? String)?.components(separatedBy: "\n"))
        }
    }

    func back() {
        guard browser.canGoBack else { return }
        unavailable = false
        browser.goBack()
    }

    func retry() {
        // Never replay a form submission or an external redirect on reconnect.
        if unavailable || !workspace.contains(browser.url) { home() }
        else { browser.reload() }
    }

    func cancelExternal() { externalURL = nil }

    func openExternal() {
        guard let url = externalURL else { return }
        externalURL = nil
        UIApplication.shared.open(url)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.targetFrame?.isMainFrame == false {
            decisionHandler(.allow)
            return
        }
        if workspace.contains(action.request.url) {
            if action.targetFrame == nil {
                decisionHandler(.cancel)
                webView.load(action.request)
            } else {
                decisionHandler(.allow)
            }
            return
        }
        decisionHandler(.cancel)
        if let url = action.request.url, action.navigationType == .linkActivated,
           action.sourceFrame.isMainFrame, url.scheme == "https", url.host != nil,
           url.user == nil, url.password == nil {
            externalURL = url
            askExternal = true
        } else {
            blocked = true
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if response.isForMainFrame, let http = response.response as? HTTPURLResponse, http.statusCode >= 500 {
            decisionHandler(.cancel)
            loading = false
            unavailable = true
            return
        }
        if response.isForMainFrame && (!workspace.contains(response.response.url) || !response.canShowMIMEType) {
            decisionHandler(.cancel)
            loading = false
            blocked = true
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        unavailable = false
        loading = true
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loading = false
    }

    private func fail(_ error: Error) {
        let detail = error as NSError
        if detail.domain == NSURLErrorDomain && detail.code == NSURLErrorCancelled { return }
        loading = false
        unavailable = true
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        fail(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        fail(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        loading = false
        unavailable = true
    }

    private func dialog(_ message: String, frame: WKFrameInfo, confirm: Bool,
                        completion: @escaping (Bool) -> Void) {
        guard frame.isMainFrame, workspace.contains(frame.request.url),
              let controller = browser.window?.rootViewController,
              controller.presentedViewController == nil else {
            completion(false)
            return
        }
        let alert = UIAlertController(title: "MergeOne", message: message, preferredStyle: .alert)
        if confirm {
            alert.addAction(UIAlertAction(title: "Annuler", style: .cancel) { _ in completion(false) })
        }
        alert.addAction(UIAlertAction(title: confirm ? "Confirmer" : "Fermer", style: .default) { _ in
            completion(true)
        })
        controller.present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        dialog(message, frame: frame, confirm: true, completion: completionHandler)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        dialog(message, frame: frame, confirm: false) { _ in completionHandler() }
    }
}
