import Foundation
import LinkerEditCore
import Observation
import UIKit

/// The host this iPad is connected to and how: a typed address (Tailscale) or Linker Connect.
@MainActor
@Observable
final class AppModel {
    let store = AppStore()
    let linker: LinkerConnectClient
    private let recentHosts = RecentHosts(store: UserDefaultsStore())

    /// What the store holds now. Each of its flows bumps `changes`, so the views reading these draw again.
    var state: AppState? { _ = changes; return store.state.value }
    var toasts: [Toast] { _ = changes; return store.toasts.value }
    var refused: Refused? { _ = changes; return store.refused.value }
    private var changes = 0

    /// The host being shown; nil on the connect screen.
    private(set) var endpoint: HostEndpoint?
    private(set) var auth: HostAuth = HostAuthNone.shared
    private(set) var via: RecentHost.Via = .direct
    /// The WebSocket is open now.
    private(set) var online = false
    /// Why the last connection failed, for the connect screen or the banner.
    var problem: String?
    private(set) var recent: [RecentHost] = []
    /// Shows a fixed chat instead of a host, for screenshots (launch argument -demo).
    let demo: Bool

    private var connection: HostConnection?
    private var listening: Task<Void, Never>?
    /// A refused session was already swapped for a new one since the last connection that worked.
    private var signedInAgain = false

    init(demo: Bool = false) {
        self.demo = demo
        linker = LinkerConnectClient(
            config: LinkerOAuthConfig(clientId: Self.setting("LinkerOAuthClientID"), issuer: Self.setting("LinkerOAuthIssuer")),
            deviceName: UIDevice.current.name,
            store: KeychainStore(),
            authenticator: WebAuthSession()
        )
        recent = recentHosts.all
        Task { [weak self, store] in
            for await _ in store.state { self?.changes += 1 }
        }
        Task { [weak self, store] in
            for await _ in store.toasts { self?.changes += 1 }
        }
        Task { [weak self, store] in
            for await _ in store.refused { self?.changes += 1 }
        }
    }

    /// Linker's sign-in from Info.plist (LinkerOAuthClientID, LinkerOAuthIssuer); empty values leave it off.
    private static func setting(_ key: String) -> String {
        (Bundle.main.object(forInfoDictionaryKey: key) as? String ?? "").trimmingCharacters(in: .whitespaces)
    }

    /// How the app was launched: -demo shows the fixed chat, -host <url> connects at once (UI tests),
    /// -reset forgets recent hosts and the typed address.
    static func launch(arguments: [String] = ProcessInfo.processInfo.arguments) -> AppModel {
        if arguments.contains("-reset") {
            let hosts = RecentHosts(store: UserDefaultsStore())
            for host in hosts.all { hosts.forget(host: host) }
            UserDefaults.standard.removeObject(forKey: "lastTypedHost")
        }
        if arguments.contains("-demo") {
            let model = AppModel(demo: true)
            model.endpoint = HostEndpoint.companion.parse(string: "https://studio.tail1234.ts.net:8443")
            model.online = true
            model.store.apply(message: DemoData.snapshot())
            return model
        }
        let model = AppModel()
        if let index = arguments.firstIndex(of: "-host"), index + 1 < arguments.count,
           let endpoint = HostEndpoint.companion.parse(string: arguments[index + 1]) {
            model.connect(to: endpoint, auth: HostAuthNone.shared, via: .direct, name: nil)
        }
        return model
    }

    // MARK: Connecting

    func connect(to endpoint: HostEndpoint, auth: HostAuth, via: RecentHost.Via, name: String?) {
        disconnect()
        self.endpoint = endpoint
        self.auth = auth
        self.via = via
        problem = nil
        let now = KotlinInstant.companion.fromEpochMilliseconds(epochMilliseconds: Int64(Date().timeIntervalSince1970 * 1000))
        recentHosts.remember(host: RecentHost(endpoint: endpoint, name: name, via: via, lastUsed: now))
        recent = recentHosts.all

        let connection = HostConnection(endpoint: endpoint, auth: auth)
        self.connection = connection
        listening = Task { [weak self] in
            for await event in connection.events() {
                guard let self else { return }
                self.handle(event)
            }
        }
    }

    /// Typed in on the connect screen. A host reached through Linker before gets its kept session.
    func connect(typed text: String) {
        guard let endpoint = HostEndpoint.companion.parse(string: text) else {
            problem = "That isn't a web address. Try https://your-computer.your-tailnet.ts.net:8443."
            return
        }
        connect(to: endpoint, auth: HostAuthNone.shared, via: .direct, name: nil)
    }

    func open(_ host: RecentHost) async {
        switch host.via {
        case .direct: connect(to: host.endpoint, auth: HostAuthNone.shared, via: .direct, name: host.name)
        case .linker: await openWithLinker(host.endpoint, name: host.name)
        }
    }

    /// Linker Connect: a session on the computer from the Linker sign-in, then the WebSocket with it.
    func openWithLinker(_ endpoint: HostEndpoint, name: String?) async {
        problem = nil
        do {
            if !linker.isSignedIn { try await linker.signIn() }
            let session: HostSession
            do {
                session = try await linker.session(host: endpoint)
            } catch let error where error.kotlin is ConnectError.SignInRequired {
                // Linker no longer takes the kept sign-in: sign in again, once.
                try await linker.signIn()
                session = try await linker.session(host: endpoint)
            }
            connect(to: endpoint, auth: HostAuthBearer(session: session.session), via: .linker, name: name)
        } catch let error where error.kotlin is ConnectError.Cancelled {
            return
        } catch {
            problem = error.localizedDescription
        }
    }

    func forget(_ host: RecentHost) {
        recentHosts.forget(host: host)
        if host.via == .linker { linker.dropSession(host: host.endpoint) }
        recent = recentHosts.all
    }

    /// Back to the connect screen.
    func disconnect() {
        listening?.cancel()
        listening = nil
        connection = nil
        endpoint = nil
        online = false
        if !demo { store.reset() }
    }

    private func handle(_ event: ConnectionEvent) {
        switch onEnum(of: event) {
        case .connected:
            online = true
            problem = nil
            signedInAgain = false
        case .message(let event):
            store.apply(message: event.message)
        case .disconnected(let event):
            online = false
            if state == nil, let reason = event.reason { problem = reason }
        case .refused(let event):
            let host = endpoint
            disconnect()
            if via == .linker, let host {
                // The session ran out or this iPad was signed out on the computer: drop it and sign in again,
                // once, so a computer that keeps refusing doesn't loop.
                linker.dropSession(host: host)
                if !signedInAgain {
                    signedInAgain = true
                    Task { await openWithLinker(host, name: nil) }
                } else {
                    problem = "\(host.displayName) signed this iPad out (\(event.status)). Open it again to sign in."
                }
            } else {
                problem = "The computer turned this iPad away (\(event.status)). Is remote access on there, "
                    + "and is this iPad logged in to Tailscale with the computer owner's account?"
            }
        }
    }

    // MARK: Talking to the host

    func send(_ message: ClientMessage) {
        guard let connection else { return }
        Task {
            do {
                try await connection.send(message: message)
            } catch {
                self.problem = "Not sent: the connection to the computer is down. It reconnects by itself."
            }
        }
    }

    /// A file on the host, such as a preview, with what AVPlayer needs to send for it.
    func hostURL(_ path: String) -> (url: URL, headers: [String: String])? {
        guard let endpoint, let url = URL(string: endpoint.url(path: path)) else { return nil }
        return (url, auth.headers)
    }
}

extension Error {
    /// The Kotlin exception behind an error from the core, such as ConnectError.Cancelled.
    var kotlin: KotlinThrowable? { (self as NSError).userInfo["KotlinException"] as? KotlinThrowable }
}
