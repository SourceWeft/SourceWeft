import StoreKit
import Tauri
import UIKit
import WebKit

struct ProductsArgs: Decodable {
  let productIds: [String]
}

struct PurchaseArgs: Decodable {
  let productId: String
  let appAccountToken: String
}

struct FinishArgs: Decodable {
  let transactionId: String
}

struct ProductInfo: Encodable {
  struct Period: Encodable {
    let unit: String
    let value: Int
  }

  let id: String
  let displayName: String
  let description: String
  let displayPrice: String
  let period: Period?
}

struct ProductsResult: Encodable {
  let products: [ProductInfo]
}

struct SignedTransaction: Encodable {
  let transactionId: String
  let originalTransactionId: String
  let productId: String
  let signedTransaction: String
}

struct PurchaseResult: Encodable {
  let status: String
  let transaction: SignedTransaction?
}

struct TransactionsResult: Encodable {
  let transactions: [SignedTransaction]
}

struct FinishResult: Encodable {
  let finished: Bool
}

struct RestoreResult: Encodable {
  let status: String
  let transactions: [SignedTransaction]
}

struct Closed: Encodable {}

/// A failure the page can act on, sent as `{ message, code }`.
struct StoreFailure: Error {
  let message: String
  let code: String
}

/// StoreKit 2 for the page. It shows products, buys, restores and finishes transactions,
/// and passes on the text Apple signed. It decides nothing about plans and keeps no state of
/// its own: the backend verifies every transaction with Apple, and StoreKit keeps each one
/// until the page finishes it.
class StorePurchasesPlugin: Plugin {
  /// Only one purchase sheet at a time.
  @MainActor private var purchasing = false
  private var updates: Task<Void, Never>?

  override func load(webview: WKWebView) {
    // StoreKit also delivers renewals, Ask to Buy approvals and purchases made outside the
    // app here. Listening keeps StoreKit from warning that they could be missed; they are
    // left unfinished, so the page finds them in `unfinished`.
    updates = Task.detached(priority: .background) {
      for await _ in Transaction.updates {}
    }
  }

  @objc public func products(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ProductsArgs.self)
    answer(invoke) {
      let products = try await Product.products(for: args.productIds)
      return ProductsResult(products: products.map(Self.info))
    }
  }

  @objc public func purchase(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(PurchaseArgs.self)
    answer(invoke) { @MainActor [weak self] in
      guard let self = self else {
        throw StoreFailure(message: "The App Store is not available", code: "unavailable")
      }
      guard let token = UUID(uuidString: args.appAccountToken) else {
        throw StoreFailure(message: "The account token is not a UUID", code: "invalidArgument")
      }
      guard !self.purchasing else {
        throw StoreFailure(message: "A purchase is already in progress", code: "inProgress")
      }
      self.purchasing = true
      defer { self.purchasing = false }

      guard let product = try await Product.products(for: [args.productId]).first else {
        throw StoreFailure(message: "The App Store does not offer this product", code: "productNotFound")
      }
      let result: Product.PurchaseResult
      do {
        result = try await self.buy(product, options: [.appAccountToken(token)])
      } catch StoreKitError.userCancelled {
        return PurchaseResult(status: "cancelled", transaction: nil)
      }
      switch result {
      case .success(let verification):
        // Not finished here: the page finishes it once the backend has applied it.
        return PurchaseResult(status: "purchased", transaction: Self.signed(verification))
      case .pending:
        return PurchaseResult(status: "pending", transaction: nil)
      case .userCancelled:
        return PurchaseResult(status: "cancelled", transaction: nil)
      @unknown default:
        throw StoreFailure(message: "The App Store gave an unknown answer", code: "failed")
      }
    }
  }

  @objc public func unfinished(_ invoke: Invoke) throws {
    answer(invoke) {
      var transactions: [SignedTransaction] = []
      for await verification in Transaction.unfinished {
        transactions.append(Self.signed(verification))
      }
      return TransactionsResult(transactions: transactions)
    }
  }

  @objc public func finish(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(FinishArgs.self)
    answer(invoke) {
      for await verification in Transaction.unfinished {
        // The backend has already judged this transaction, so it is finished whether or
        // not StoreKit could check its signature on the device.
        let transaction = verification.unsafePayloadValue
        if String(transaction.id) == args.transactionId {
          await transaction.finish()
          return FinishResult(finished: true)
        }
      }
      return FinishResult(finished: false)
    }
  }

  @objc public func restore(_ invoke: Invoke) throws {
    answer(invoke) {
      do {
        try await AppStore.sync()
      } catch StoreKitError.userCancelled {
        return RestoreResult(status: "cancelled", transactions: [])
      }
      var transactions: [SignedTransaction] = []
      for await verification in Transaction.currentEntitlements {
        transactions.append(Self.signed(verification))
      }
      return RestoreResult(status: "restored", transactions: transactions)
    }
  }

  @objc public func manageSubscriptions(_ invoke: Invoke) throws {
    answer(invoke) { @MainActor [weak self] in
      guard let scene = self?.manager.viewController?.view.window?.windowScene else {
        throw StoreFailure(message: "The app has no window to show this in", code: "unavailable")
      }
      do {
        try await AppStore.showManageSubscriptions(in: scene)
      } catch StoreKitError.userCancelled {
        // Closing Apple's sheet or its password prompt is not a failure.
      }
      return Closed()
    }
  }

  /// The purchase call each iOS version expects. From 18.2 StoreKit wants the view
  /// controller the sheet belongs to, from 17 the scene; earlier versions find it themselves.
  @MainActor
  private func buy(_ product: Product, options: Set<Product.PurchaseOption>) async throws
    -> Product.PurchaseResult
  {
    let controller = manager.viewController
    if #available(iOS 18.2, *), let controller = controller {
      return try await product.purchase(confirmIn: controller, options: options)
    }
    if #available(iOS 17.0, *), let scene = controller?.view.window?.windowScene {
      return try await product.purchase(confirmIn: scene, options: options)
    }
    return try await product.purchase(options: options)
  }

  /// Runs `work` and answers the page with its result or its failure.
  private func answer<T: Encodable>(_ invoke: Invoke, _ work: @escaping () async throws -> T) {
    Task {
      do {
        invoke.resolve(try await work())
      } catch let failure as StoreFailure {
        invoke.reject(failure.message, code: failure.code)
      } catch {
        let failure = Self.describe(error)
        invoke.reject(failure.message, code: failure.code)
      }
    }
  }

  private static func describe(_ error: Error) -> StoreFailure {
    if let error = error as? StoreKitError {
      switch error {
      case .networkError:
        return StoreFailure(message: "The App Store could not be reached", code: "network")
      case .notAvailableInStorefront:
        return StoreFailure(message: "This product is not sold in your country or region", code: "unavailable")
      case .userCancelled:
        return StoreFailure(message: "Cancelled", code: "cancelled")
      default:
        return StoreFailure(message: error.localizedDescription, code: "failed")
      }
    }
    if let error = error as? Product.PurchaseError {
      switch error {
      case .purchaseNotAllowed:
        return StoreFailure(message: "Purchases are turned off on this device", code: "notAllowed")
      case .productUnavailable:
        return StoreFailure(message: "This product is not available right now", code: "unavailable")
      default:
        return StoreFailure(message: error.localizedDescription, code: "failed")
      }
    }
    return StoreFailure(message: error.localizedDescription, code: "failed")
  }

  private static func info(_ product: Product) -> ProductInfo {
    let period = product.subscription.map { subscription -> ProductInfo.Period in
      let unit: String
      switch subscription.subscriptionPeriod.unit {
      case .day: unit = "day"
      case .week: unit = "week"
      case .month: unit = "month"
      case .year: unit = "year"
      @unknown default: unit = "unknown"
      }
      return ProductInfo.Period(unit: unit, value: subscription.subscriptionPeriod.value)
    }
    return ProductInfo(
      id: product.id,
      displayName: product.displayName,
      description: product.description,
      displayPrice: product.displayPrice,
      period: period)
  }

  /// The ids come from the payload StoreKit read; the signature is the backend's to check.
  private static func signed(_ verification: VerificationResult<Transaction>) -> SignedTransaction {
    let transaction = verification.unsafePayloadValue
    return SignedTransaction(
      transactionId: String(transaction.id),
      originalTransactionId: String(transaction.originalID),
      productId: transaction.productID,
      signedTransaction: verification.jwsRepresentation)
  }
}

@_cdecl("init_plugin_store_purchases")
func initPlugin() -> Plugin {
  return StorePurchasesPlugin()
}
