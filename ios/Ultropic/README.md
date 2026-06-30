# Ultropic iOS

Thin SwiftUI shell for the Ultropic web app.

## Manual setup before App Store testing

1. Use the Ultropic legal entity Apple Developer account and enroll it in
   Apple's Small Business Program.
2. In App Store Connect, accept the Paid Apps Agreement and complete banking and
   tax setup. Real sandbox IAP testing is blocked until the agreement is active.
3. Create bundle ID `com.ultropic.app` with In-App Purchase, Associated Domains,
   and Sign in with Apple enabled.
4. Create the App Store Connect app record:
   - Name: `Ultropic`
   - SKU: `ultropic-ios`
   - Category: Health & Fitness
5. Create the auto-renewable subscription group `Ultropic Membership`.
6. Create the monthly subscription product:
   `com.ultropic.membership.monthly`.
7. Generate App Store Server API key material and configure Render secrets for
   staging and production:
   - `APPLE_BUNDLE_ID`
   - `APPLE_IAP_PRODUCT_MONTHLY`
   - `APPLE_APP_STORE_ISSUER_ID`
   - `APPLE_APP_STORE_KEY_ID`
   - `APPLE_APP_STORE_PRIVATE_KEY`
   - `APPLE_APP_APPLE_ID`
   - `APPLE_ROOT_CERTIFICATES_PEM`
8. Configure App Store Server Notifications:
   - Sandbox: `https://app-staging.ultropic.com/api/mobile/apple/notifications`
   - Production: `https://app.ultropic.com/api/mobile/apple/notifications`
9. Prepare privacy labels, screenshots, support URL, account deletion path, and a
   reviewer demo account with stable sample data.

## Local Xcode setup

1. Open `Ultropic.xcodeproj` in Xcode.
2. Set the development team for the `Ultropic` target.
3. Confirm bundle ID `com.ultropic.app`.
4. Select `Ultropic/Config/Local.storekit` in the scheme's StoreKit
   Configuration field for local purchase testing before App Store Connect
   sandbox is ready.

The app sets `WKWebViewConfiguration.applicationNameForUserAgent` to
`UltropicIOS/1`. The Next.js app uses that user-agent token to show App Store
purchase controls instead of Stripe controls.

## Backend contract

- `GET /api/mobile/apple/account-token` returns the stable StoreKit
  `appAccountToken` for the signed-in user.
- `POST /api/mobile/apple/transactions` records verified StoreKit 2
  transactions after purchase or restore.
- `POST /api/mobile/apple/notifications` receives App Store Server
  Notifications V2 and is intentionally exempt from staging Basic Auth.
- `GET /api/mobile/entitlement` lets the native shell refresh access after a
  transaction sync.
