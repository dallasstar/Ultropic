import Foundation
import StoreKit
import UIKit
import WebKit

@MainActor
final class PurchaseCoordinator: ObservableObject {
    private weak var webView: WKWebView?
    private var updatesTask: Task<Void, Never>?
    private let productId = "com.ultropic.membership.monthly"

    func attach(webView: WKWebView) {
        self.webView = webView
    }

    func startTransactionListener() {
        guard updatesTask == nil else { return }
        updatesTask = Task.detached { [weak self] in
            for await update in Transaction.updates {
                guard let self else { continue }
                await self.handleTransaction(update, bridgeType: "purchase")
            }
        }
    }

    func handleBridgeMessage(_ type: String) async {
        do {
            switch type {
            case "purchase":
                try await purchase()
            case "restore":
                try await restorePurchases()
            case "manage":
                try await manageSubscriptions()
            default:
                throw PurchaseError.unsupportedAction
            }
            complete(type: type, ok: true)
        } catch {
            complete(type: type, ok: false, error: error.localizedDescription)
        }
    }

    private func purchase() async throws {
        let token = try await fetchAppAccountToken()
        let products = try await Product.products(for: [productId])
        guard let product = products.first else {
            throw PurchaseError.productUnavailable
        }

        let result = try await product.purchase(options: [.appAccountToken(token)])
        switch result {
        case .success(let verification):
            try await submitTransaction(verification)
        case .userCancelled:
            throw PurchaseError.userCancelled
        case .pending:
            throw PurchaseError.pending
        @unknown default:
            throw PurchaseError.unknown
        }
    }

    private func restorePurchases() async throws {
        try await AppStore.sync()
        var restored = false
        for await entitlement in Transaction.currentEntitlements {
            if try await submitTransaction(entitlement) {
                restored = true
            }
        }
        if !restored {
            throw PurchaseError.noRestorablePurchase
        }
    }

    private func manageSubscriptions() async throws {
        guard
            let scene = UIApplication.shared.connectedScenes
                .compactMap({ $0 as? UIWindowScene })
                .first
        else {
            throw PurchaseError.noWindowScene
        }
        try await AppStore.showManageSubscriptions(in: scene)
    }

    private func handleTransaction(
        _ verification: VerificationResult<Transaction>,
        bridgeType: String
    ) async {
        do {
            _ = try await submitTransaction(verification)
            complete(type: bridgeType, ok: true)
        } catch {
            complete(type: bridgeType, ok: false, error: error.localizedDescription)
        }
    }

    @discardableResult
    private func submitTransaction(
        _ verification: VerificationResult<Transaction>
    ) async throws -> Bool {
        let transaction = try checkVerified(verification)
        guard transaction.productID == productId else {
            return false
        }

        let signedTransactionInfo = transaction.jwsRepresentation
        try await postJSON(
            path: "/api/mobile/apple/transactions",
            body: ["signedTransactionInfo": signedTransactionInfo]
        )
        await transaction.finish()
        return true
    }

    private func checkVerified<T>(_ result: VerificationResult<T>) throws -> T {
        switch result {
        case .unverified:
            throw PurchaseError.unverifiedTransaction
        case .verified(let safe):
            return safe
        }
    }

    private func fetchAppAccountToken() async throws -> UUID {
        let data = try await request(path: "/api/mobile/apple/account-token")
        let decoded = try JSONDecoder().decode(AccountTokenResponse.self, from: data)
        return decoded.appAccountToken
    }

    private func postJSON(path: String, body: [String: String]) async throws {
        var request = try await authorizedRequest(path: path)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)

        let (_, response) = try await URLSession.shared.data(for: request)
        try validate(response)
    }

    private func request(path: String) async throws -> Data {
        let request = try await authorizedRequest(path: path)
        let (data, response) = try await URLSession.shared.data(for: request)
        try validate(response)
        return data
    }

    private func authorizedRequest(path: String) async throws -> URLRequest {
        guard let url = URL(string: path, relativeTo: URL(string: "https://app.ultropic.com")) else {
            throw PurchaseError.invalidURL
        }
        var request = URLRequest(url: url)

        if let cookieStore = webView?.configuration.websiteDataStore.httpCookieStore {
            let cookies = await cookieStore.allCookies()
            let header = HTTPCookie.requestHeaderFields(with: cookies)
            if let cookie = header["Cookie"] {
                request.setValue(cookie, forHTTPHeaderField: "Cookie")
            }
        }

        return request
    }

    private func validate(_ response: URLResponse) throws {
        guard let http = response as? HTTPURLResponse else {
            throw PurchaseError.invalidResponse
        }
        guard (200..<300).contains(http.statusCode) else {
            throw PurchaseError.serverRejected(http.statusCode)
        }
    }

    private func complete(type: String, ok: Bool, error: String? = nil) {
        let escapedType = type.jsEscaped
        let escapedError = (error ?? "").jsEscaped
        let js = """
        window.dispatchEvent(new CustomEvent('ultropic:iap-complete', {
          detail: { type: '\(escapedType)', ok: \(ok ? "true" : "false"), error: '\(escapedError)' }
        }));
        """
        webView?.evaluateJavaScript(js)
    }
}

private struct AccountTokenResponse: Decodable {
    let appAccountToken: UUID
}

private enum PurchaseError: LocalizedError {
    case invalidURL
    case invalidResponse
    case productUnavailable
    case userCancelled
    case pending
    case unknown
    case unsupportedAction
    case unverifiedTransaction
    case noRestorablePurchase
    case noWindowScene
    case serverRejected(Int)

    var errorDescription: String? {
        switch self {
        case .invalidURL:
            "Invalid Ultropic URL."
        case .invalidResponse:
            "Invalid server response."
        case .productUnavailable:
            "The App Store subscription is not available yet."
        case .userCancelled:
            "Purchase cancelled."
        case .pending:
            "Purchase is pending approval."
        case .unknown:
            "Unknown App Store purchase result."
        case .unsupportedAction:
            "Unsupported App Store action."
        case .unverifiedTransaction:
            "The App Store transaction could not be verified on device."
        case .noRestorablePurchase:
            "No active App Store subscription was found to restore."
        case .noWindowScene:
            "Could not open App Store subscription management."
        case .serverRejected(let status):
            "Ultropic could not verify the purchase. Server status \(status)."
        }
    }
}

private extension WKHTTPCookieStore {
    func allCookies() async -> [HTTPCookie] {
        await withCheckedContinuation { continuation in
            getAllCookies { cookies in
                continuation.resume(returning: cookies)
            }
        }
    }
}

private extension String {
    var jsEscaped: String {
        replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "'", with: "\\'")
            .replacingOccurrences(of: "\n", with: "\\n")
            .replacingOccurrences(of: "\r", with: "")
    }
}
