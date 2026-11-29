import AuthenticationServices
import LinkerEditCore
import UIKit

/// Linker's sign-in page in ASWebAuthenticationSession, which hands back the linkeredit:// address it ends on.
final class WebAuthSession: NSObject, WebAuthenticator {
    /// Kept while the sheet is up.
    private var current: ASWebAuthenticationSession?
    private var anchor: WindowAnchor?

    /// The core's WebAuthenticator.authenticate, which SKIE leaves to Swift in its callback form. Answers nil when
    /// the person closes the sheet.
    func __authenticate(url: String, callbackScheme: String, completionHandler: @escaping (String?, Error?) -> Void) {
        Task { @MainActor in
            self.start(url: url, callbackScheme: callbackScheme, completionHandler: completionHandler)
        }
    }

    @MainActor
    private func start(url: String, callbackScheme: String, completionHandler: @escaping (String?, Error?) -> Void) {
        var finished = false
        let finish = { (callback: String?, error: Error?) in
            guard !finished else { return }
            finished = true
            self.current = nil
            self.anchor = nil
            completionHandler(callback, error)
        }
        guard let page = URL(string: url) else {
            finish(nil, Self.problem("Couldn't open Linker's sign-in."))
            return
        }
        let session = ASWebAuthenticationSession(url: page, callbackURLScheme: callbackScheme) { callback, error in
            if let error, (error as? ASWebAuthenticationSessionError)?.code != .canceledLogin {
                finish(nil, error)
            } else {
                finish(callback?.absoluteString, nil)
            }
        }
        let anchor = WindowAnchor()
        session.presentationContextProvider = anchor
        current = session
        self.anchor = anchor
        if !session.start() {
            finish(nil, Self.problem("Couldn't open Linker's sign-in."))
        }
    }

    private static func problem(_ text: String) -> NSError {
        NSError(domain: "LinkerEdit", code: 0, userInfo: [NSLocalizedDescriptionKey: text])
    }
}

/// The window the sign-in sheet shows over.
final class WindowAnchor: NSObject, ASWebAuthenticationPresentationContextProviding {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
            return windows.first(where: \.isKeyWindow) ?? windows.first ?? UIWindow()
        }
    }
}
