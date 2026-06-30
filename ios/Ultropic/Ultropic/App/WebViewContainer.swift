import SwiftUI
import WebKit

private let appURL = URL(string: "https://app.ultropic.com")!

struct ContentView: View {
    @StateObject private var purchaseCoordinator = PurchaseCoordinator()

    var body: some View {
        WebView(purchaseCoordinator: purchaseCoordinator)
            .ignoresSafeArea(.keyboard)
            .task {
                purchaseCoordinator.startTransactionListener()
            }
    }
}

struct WebView: UIViewRepresentable {
    let purchaseCoordinator: PurchaseCoordinator

    func makeCoordinator() -> BridgeCoordinator {
        BridgeCoordinator(purchaseCoordinator: purchaseCoordinator)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.applicationNameForUserAgent = "UltropicIOS/1"
        config.userContentController.add(context.coordinator, name: "ultropicIAP")

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        purchaseCoordinator.attach(webView: webView)
        webView.load(URLRequest(url: appURL))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {}
}

final class BridgeCoordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    private let purchaseCoordinator: PurchaseCoordinator

    init(purchaseCoordinator: PurchaseCoordinator) {
        self.purchaseCoordinator = purchaseCoordinator
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard message.name == "ultropicIAP",
              let body = message.body as? [String: Any],
              let type = body["type"] as? String
        else {
            return
        }

        Task { @MainActor in
            await purchaseCoordinator.handleBridgeMessage(type)
        }
    }
}
