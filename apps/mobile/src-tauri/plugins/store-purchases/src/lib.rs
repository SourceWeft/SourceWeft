//! App Store purchases for the iOS app, with StoreKit 2.
//!
//! The plugin knows nothing about plans. The page asks it for products, starts a purchase
//! with the account token the backend issued, and sends every signed transaction it gets to
//! the backend, which verifies it with Apple. A transaction is finished only when the page
//! asks, after the backend has confirmed that it applied or stored it, never after an error;
//! until then StoreKit keeps returning it from
//! `unfinished`, so a purchase interrupted by a crash or a lost connection is picked up again.
//! There is no event channel: the page calls `unfinished` at launch and when the app returns
//! to the foreground. On every other platform each command reports that it is unavailable.

use serde::{de::DeserializeOwned, Deserialize, Serialize};
use tauri::{
    command,
    plugin::{Builder, TauriPlugin},
    AppHandle, Runtime,
};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_store_purchases);

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductsRequest {
    pub product_ids: Vec<String>,
}

/// A product as the App Store presents it in the person's storefront. `display_price` is
/// Apple's own localized price, the one the page must show.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreProduct {
    pub id: String,
    pub display_name: String,
    pub description: String,
    pub display_price: String,
    /// Absent for products that are not auto-renewable subscriptions.
    pub period: Option<SubscriptionPeriod>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionPeriod {
    /// `day`, `week`, `month` or `year`.
    pub unit: String,
    pub value: u32,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductsResponse {
    /// Only the products the App Store knows; an unknown id is left out.
    pub products: Vec<StoreProduct>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurchaseRequest {
    pub product_id: String,
    /// The backend's token for the buyer's account, a UUID. Apple signs it into the
    /// transaction, which is how the backend knows whose purchase it is.
    pub app_account_token: String,
}

/// One transaction, with the text Apple signed. The page sends `signed_transaction` to the
/// backend unchanged; the other fields are only for finding the transaction again.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreTransaction {
    pub transaction_id: String,
    pub original_transaction_id: String,
    pub product_id: String,
    pub signed_transaction: String,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PurchaseStatus {
    /// Paid. `transaction` is set and stays unfinished until the page finishes it.
    Purchased,
    /// Waiting for someone else, such as a parent approving Ask to Buy. If it is approved,
    /// the transaction appears in `unfinished` later.
    Pending,
    Cancelled,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurchaseResponse {
    pub status: PurchaseStatus,
    pub transaction: Option<StoreTransaction>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionsResponse {
    pub transactions: Vec<StoreTransaction>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishRequest {
    pub transaction_id: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishResponse {
    /// False when no unfinished transaction has this id, for example because it was already
    /// finished.
    pub finished: bool,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RestoreStatus {
    Restored,
    Cancelled,
}

/// `transactions` are the subscriptions the Apple ID is entitled to now.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResponse {
    pub status: RestoreStatus,
    pub transactions: Vec<StoreTransaction>,
}

/// Errors reach the page as `{ code, message }`. Codes from iOS: `inProgress`,
/// `invalidArgument`, `productNotFound`, `notAllowed` (purchases are turned off on the
/// device), `network`, `unavailable` and `failed`.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[cfg(mobile)]
    #[error(transparent)]
    PluginInvoke(#[from] tauri::plugin::mobile::PluginInvokeError),
    #[error("App Store purchases are only available in the iOS app")]
    Unavailable,
}

/// The page receives `{ code, message }`, so it can act on `code` without parsing text.
#[derive(Serialize)]
struct ErrorBody<'a> {
    code: &'a str,
    message: String,
}

impl Error {
    fn code(&self) -> &str {
        match self {
            #[cfg(mobile)]
            Error::PluginInvoke(tauri::plugin::mobile::PluginInvokeError::InvokeRejected(
                response,
            )) => response.code.as_deref().unwrap_or("failed"),
            #[cfg(mobile)]
            Error::PluginInvoke(_) => "failed",
            Error::Unavailable => "unavailable",
        }
    }

    fn message(&self) -> String {
        match self {
            #[cfg(mobile)]
            Error::PluginInvoke(tauri::plugin::mobile::PluginInvokeError::InvokeRejected(
                response,
            )) => response
                .message
                .clone()
                .unwrap_or_else(|| "The App Store request failed".into()),
            _ => self.to_string(),
        }
    }
}

impl Serialize for Error {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        ErrorBody {
            code: self.code(),
            message: self.message(),
        }
        .serialize(serializer)
    }
}

#[cfg(target_os = "ios")]
struct StorePurchases<R: Runtime>(tauri::plugin::PluginHandle<R>);

/// Runs one Swift method of the plugin. Without blocking a runtime thread: Apple's sheets can
/// stay open for as long as the person likes.
async fn run<R: Runtime, T: DeserializeOwned>(
    app: &AppHandle<R>,
    method: &str,
    payload: impl Serialize,
) -> Result<T, Error> {
    #[cfg(target_os = "ios")]
    {
        use tauri::Manager;
        app.state::<StorePurchases<R>>()
            .0
            .run_mobile_plugin_async(method, payload)
            .await
            .map_err(Into::into)
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (app, method, payload);
        Err(Error::Unavailable)
    }
}

/// No arguments, and the answer of a command that returns nothing.
#[derive(Serialize, Deserialize)]
struct Empty {}

#[command]
async fn products<R: Runtime>(
    app: AppHandle<R>,
    payload: ProductsRequest,
) -> Result<ProductsResponse, Error> {
    run(&app, "products", payload).await
}

#[command]
async fn purchase<R: Runtime>(
    app: AppHandle<R>,
    payload: PurchaseRequest,
) -> Result<PurchaseResponse, Error> {
    run(&app, "purchase", payload).await
}

#[command]
async fn unfinished<R: Runtime>(app: AppHandle<R>) -> Result<TransactionsResponse, Error> {
    run(&app, "unfinished", Empty {}).await
}

#[command]
async fn finish<R: Runtime>(
    app: AppHandle<R>,
    payload: FinishRequest,
) -> Result<FinishResponse, Error> {
    run(&app, "finish", payload).await
}

/// Asks the App Store for the Apple ID's purchases. It may ask for the Apple ID password, so
/// call it only when the person taps Restore purchases.
#[command]
async fn restore<R: Runtime>(app: AppHandle<R>) -> Result<RestoreResponse, Error> {
    run(&app, "restore", Empty {}).await
}

/// Shows Apple's own subscription management sheet and returns when it closes, also when the
/// person cancels it.
#[command]
async fn manage_subscriptions<R: Runtime>(app: AppHandle<R>) -> Result<(), Error> {
    run::<R, Empty>(&app, "manageSubscriptions", Empty {})
        .await
        .map(|_| ())
}
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("store-purchases")
        .invoke_handler(tauri::generate_handler![
            products,
            purchase,
            unfinished,
            finish,
            restore,
            manage_subscriptions
        ])
        .setup(|_app, _api| {
            #[cfg(target_os = "ios")]
            {
                use tauri::Manager;
                let handle = _api.register_ios_plugin(init_plugin_store_purchases)?;
                _app.manage(StorePurchases(handle));
            }
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // The page and the Swift side both speak these shapes; Rust only passes them through.

    #[test]
    fn a_purchase_is_read_as_swift_sends_it() {
        let paid: PurchaseResponse = serde_json::from_value(json!({
            "status": "purchased",
            "transaction": {
                "transactionId": "2000000001",
                "originalTransactionId": "2000000000",
                "productId": "pro.monthly",
                "signedTransaction": "a.b.c"
            }
        }))
        .unwrap();
        assert_eq!(paid.status, PurchaseStatus::Purchased);
        assert_eq!(paid.transaction.unwrap().signed_transaction, "a.b.c");

        let pending: PurchaseResponse =
            serde_json::from_value(json!({ "status": "pending" })).unwrap();
        assert_eq!(pending.status, PurchaseStatus::Pending);
        assert!(pending.transaction.is_none());
    }

    #[test]
    fn the_page_sends_camel_case() {
        let request: PurchaseRequest = serde_json::from_value(json!({
            "productId": "pro.yearly",
            "appAccountToken": "7e3fb20b-4cdb-47cc-936d-99d65f608138"
        }))
        .unwrap();
        assert_eq!(request.product_id, "pro.yearly");
        let products: ProductsRequest =
            serde_json::from_value(json!({ "productIds": ["a", "b"] })).unwrap();
        assert_eq!(products.product_ids, ["a", "b"]);
    }

    #[test]
    fn products_without_a_period_are_read() {
        let response: ProductsResponse = serde_json::from_value(json!({
            "products": [
                { "id": "m", "displayName": "Pro", "description": "", "displayPrice": "$9.90",
                  "period": { "unit": "month", "value": 1 } },
                { "id": "x", "displayName": "X", "description": "", "displayPrice": "¥1,500" }
            ]
        }))
        .unwrap();
        assert_eq!(response.products[0].period.as_ref().unwrap().unit, "month");
        assert!(response.products[1].period.is_none());
    }

    #[test]
    fn manage_subscriptions_accepts_an_empty_answer() {
        assert!(serde_json::from_value::<Empty>(json!({})).is_ok());
        assert!(serde_json::from_value::<Empty>(json!(null)).is_err());
    }

    #[test]
    fn errors_reach_the_page_with_a_code() {
        assert_eq!(
            serde_json::to_value(Error::Unavailable).unwrap(),
            json!({
                "code": "unavailable",
                "message": "App Store purchases are only available in the iOS app"
            })
        );
    }
}
