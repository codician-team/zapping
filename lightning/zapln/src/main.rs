//! zapln: Zapping's Lightning node.
//!
//! LDK Node on Bitcoin's Mutinynet test network, with a small JSON API that
//! only the mint uses. The API listens on 127.0.0.1 and is reached through a
//! private Cloudflare Tunnel; every request must carry the bearer token kept
//! in the data folder.
//!
//! Configuration (environment, all optional):
//!   ZAPLN_DATA     data folder (channel state, keys, token)  [~/zapln-data]
//!   ZAPLN_API      API listen address                         [127.0.0.1:3010]
//!   ZAPLN_P2P      Lightning listen address                   [0.0.0.0:9735]
//!   ZAPLN_ESPLORA  Esplora server                             [https://mutinynet.com/api]
//!   ZAPLN_LSPS2    just-in-time channel provider, pubkey@host:port
//!                  [Megalith on Mutinynet]
//!
//! Never restore the data folder from an old backup: Lightning punishes old
//! channel state by giving the other side the whole channel.

use std::net::SocketAddr;
use std::str::FromStr;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use ldk_node::bitcoin::hashes::Hash;
use ldk_node::bitcoin::secp256k1::PublicKey;
use ldk_node::bitcoin::Network;
use ldk_node::lightning::ln::channelmanager::PaymentId;
use ldk_node::lightning::ln::msgs::SocketAddress;
use ldk_node::lightning::routing::router::RouteParametersConfig;
use ldk_node::lightning_invoice::{Bolt11Invoice, Bolt11InvoiceDescription, Description};
use ldk_node::lightning_types::payment::{PaymentHash, PaymentPreimage};
use ldk_node::payment::{PaymentDirection, PaymentKind, PaymentStatus};
use ldk_node::{Builder, Event, Node};
use serde::Deserialize;
use serde_json::{json, Value};

const DEFAULT_LSPS2: &str = "03e30fda71887a916ef5548a4d02b06fe04aaa1a8de9e24134ce7f139cf79d7579@64.23.192.68:9736";
/// Channel providers trusted to fee-bump a force-close themselves, so their
/// channels need no on-chain reserve from us: Megalith and Olympus by ZEUS.
const TRUSTED_NO_RESERVE: [&str; 2] = [
	"03e30fda71887a916ef5548a4d02b06fe04aaa1a8de9e24134ce7f139cf79d7579",
	"032ae843e4d7d177f151d021ac8044b0636ec72b1ce3ffcde5c04748db2517ab03",
];

struct App {
	node: Arc<Node>,
	token: String,
}
type Shared = Arc<App>;

fn env(key: &str, default: &str) -> String {
	std::env::var(key).unwrap_or_else(|_| default.to_string())
}

fn hex(bytes: &[u8]) -> String {
	bytes.iter().map(|b| format!("{:02x}", b)).collect()
}
fn unhex32(s: &str) -> Option<[u8; 32]> {
	if s.len() != 64 {
		return None;
	}
	let mut out = [0u8; 32];
	for i in 0..32 {
		out[i] = u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).ok()?;
	}
	Some(out)
}

fn load_or_make_token(dir: &str) -> String {
	let path = format!("{}/api-token", dir);
	if let Ok(t) = std::fs::read_to_string(&path) {
		return t.trim().to_string();
	}
	let mut b = [0u8; 32];
	getrandom::getrandom(&mut b).expect("random token");
	let t = hex(&b);
	std::fs::write(&path, &t).expect("write token");
	#[cfg(unix)]
	{
		use std::os::unix::fs::PermissionsExt;
		std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).ok();
	}
	t
}

// ------------------------------------------------------------------ errors
struct ApiError(StatusCode, String);
impl IntoResponse for ApiError {
	fn into_response(self) -> Response {
		(self.0, Json(json!({ "ok": false, "error": self.1 }))).into_response()
	}
}
fn bad(msg: impl Into<String>) -> ApiError {
	ApiError(StatusCode::BAD_REQUEST, msg.into())
}
fn node_err(e: ldk_node::NodeError) -> ApiError {
	ApiError(StatusCode::UNPROCESSABLE_ENTITY, format!("{:?}", e))
}
type Result<T> = std::result::Result<T, ApiError>;

fn authorise(app: &App, headers: &HeaderMap) -> Result<()> {
	let given = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("");
	let want = format!("Bearer {}", app.token);
	// constant-time comparison
	let ok = given.len() == want.len() && given.bytes().zip(want.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0;
	if ok {
		Ok(())
	} else {
		Err(ApiError(StatusCode::UNAUTHORIZED, "missing or wrong token".into()))
	}
}

// ------------------------------------------------------------------ views
fn payment_json(node: &Node, id: &PaymentId) -> Option<Value> {
	let p = node.payment(id)?;
	let (hash, preimage, kind) = match &p.kind {
		PaymentKind::Bolt11 { hash, preimage, .. } => (Some(hash.0), preimage.map(|x| x.0), "bolt11"),
		PaymentKind::Bolt11Jit { hash, preimage, .. } => (Some(hash.0), preimage.map(|x| x.0), "bolt11-jit"),
		_ => (None, None, "other"),
	};
	Some(json!({
		"id": hex(&p.id.0),
		"kind": kind,
		"direction": match p.direction { PaymentDirection::Inbound => "in", PaymentDirection::Outbound => "out" },
		"status": match p.status { PaymentStatus::Pending => "pending", PaymentStatus::Succeeded => "succeeded", PaymentStatus::Failed => "failed" },
		"amount_msat": p.amount_msat,
		"fee_paid_msat": p.fee_paid_msat,
		"payment_hash": hash.map(|h| hex(&h)),
		"preimage": preimage.map(|x| hex(&x)),
		"updated": p.latest_update_timestamp,
	}))
}

async fn info(State(app): State<Shared>, headers: HeaderMap) -> Result<Json<Value>> {
	authorise(&app, &headers)?;
	let n = &app.node;
	let b = n.list_balances();
	let status = n.status();
	let channels: Vec<Value> = n
		.list_channels()
		.iter()
		.map(|c| {
			json!({
				"peer": c.counterparty_node_id.to_string(),
				"capacity_sat": c.channel_value_sats,
				"outbound_msat": c.outbound_capacity_msat,
				"inbound_msat": c.inbound_capacity_msat,
				"ready": c.is_channel_ready,
				"usable": c.is_usable,
				"confirmations": c.confirmations,
			})
		})
		.collect();
	let inbound: u64 = n.list_channels().iter().filter(|c| c.is_usable).map(|c| c.inbound_capacity_msat).sum();
	let outbound: u64 = n.list_channels().iter().filter(|c| c.is_usable).map(|c| c.outbound_capacity_msat).sum();
	Ok(Json(json!({
		"ok": true,
		"node_id": n.node_id().to_string(),
		"network": "mutinynet (signet)",
		"running": status.is_running,
		"block_height": status.current_best_block.height,
		"onchain_sat": b.total_onchain_balance_sats,
		"onchain_spendable_sat": b.spendable_onchain_balance_sats,
		"lightning_sat": b.total_lightning_balance_sats,
		"inbound_msat": inbound,
		"outbound_msat": outbound,
		"channels": channels,
	})))
}

async fn address(State(app): State<Shared>, headers: HeaderMap) -> Result<Json<Value>> {
	authorise(&app, &headers)?;
	let a = app.node.onchain_payment().new_address().map_err(node_err)?;
	Ok(Json(json!({ "ok": true, "address": a.to_string() })))
}

#[derive(Deserialize)]
struct InvoiceReq {
	amount_msat: u64,
	#[serde(default)]
	description: String,
	#[serde(default = "default_expiry")]
	expiry_secs: u32,
	/// When set, the invoice is held: the payer's money waits until the mint
	/// claims it with the preimage, or fails it back.
	payment_hash: Option<String>,
}
fn default_expiry() -> u32 {
	900
}

async fn invoice(State(app): State<Shared>, headers: HeaderMap, Json(req): Json<InvoiceReq>) -> Result<Json<Value>> {
	authorise(&app, &headers)?;
	if req.amount_msat == 0 || req.amount_msat > 10_000_000_000 {
		return Err(bad("amount_msat must be between 1 and 10,000,000,000"));
	}
	let text = if req.description.is_empty() { "Zapping".to_string() } else { req.description.chars().take(120).collect() };
	let desc = Bolt11InvoiceDescription::Direct(Description::new(text).map_err(|e| bad(format!("description: {:?}", e)))?);
	let n = &app.node;
	let pay = n.bolt11_payment();
	let inbound: u64 = n.list_channels().iter().filter(|c| c.is_usable).map(|c| c.inbound_capacity_msat).sum();
	let (inv, jit) = match &req.payment_hash {
		Some(h) => {
			let h = unhex32(h).ok_or_else(|| bad("payment_hash must be 64 hex characters"))?;
			(pay.receive_for_hash(req.amount_msat, &desc, req.expiry_secs, PaymentHash(h)).map_err(node_err)?, false)
		},
		// not enough room in our channels: ask the provider for a channel just in time
		None if inbound < req.amount_msat => (pay.receive_via_jit_channel(req.amount_msat, &desc, req.expiry_secs, None).map_err(node_err)?, true),
		None => (pay.receive(req.amount_msat, &desc, req.expiry_secs).map_err(node_err)?, false),
	};
	Ok(Json(json!({
		"ok": true,
		"bolt11": inv.to_string(),
		"payment_hash": hex(&inv.payment_hash().to_byte_array()),
		"amount_msat": req.amount_msat,
		"expires_at": now() + req.expiry_secs as u64,
		"just_in_time_channel": jit,
	})))
}

#[derive(Deserialize)]
struct ClaimReq {
	payment_hash: String,
	preimage: String,
	amount_msat: u64,
}
async fn claim(State(app): State<Shared>, headers: HeaderMap, Json(req): Json<ClaimReq>) -> Result<Json<Value>> {
	authorise(&app, &headers)?;
	let h = unhex32(&req.payment_hash).ok_or_else(|| bad("payment_hash must be 64 hex characters"))?;
	let p = unhex32(&req.preimage).ok_or_else(|| bad("preimage must be 64 hex characters"))?;
	app.node.bolt11_payment().claim_for_hash(PaymentHash(h), req.amount_msat, PaymentPreimage(p)).map_err(node_err)?;
	Ok(Json(json!({ "ok": true })))
}
#[derive(Deserialize)]
struct FailReq {
	payment_hash: String,
}
async fn fail(State(app): State<Shared>, headers: HeaderMap, Json(req): Json<FailReq>) -> Result<Json<Value>> {
	authorise(&app, &headers)?;
	let h = unhex32(&req.payment_hash).ok_or_else(|| bad("payment_hash must be 64 hex characters"))?;
	app.node.bolt11_payment().fail_for_hash(PaymentHash(h)).map_err(node_err)?;
	Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct PayReq {
	bolt11: String,
	/// The most the mint will spend on routing fees; the payment fails
	/// rather than cost more.
	max_fee_msat: Option<u64>,
}
async fn pay(State(app): State<Shared>, headers: HeaderMap, Json(req): Json<PayReq>) -> Result<Json<Value>> {
	authorise(&app, &headers)?;
	let inv = Bolt11Invoice::from_str(req.bolt11.trim()).map_err(|e| bad(format!("not a Lightning invoice: {}", e)))?;
	if inv.amount_milli_satoshis().is_none() {
		return Err(bad("the invoice must name an amount"));
	}
	let params = req.max_fee_msat.map(|fee| RouteParametersConfig { max_total_routing_fee_msat: Some(fee), ..Default::default() });
	let id = app.node.bolt11_payment().send(&inv, params).map_err(node_err)?;
	Ok(Json(json!({ "ok": true, "payment_id": hex(&id.0), "payment_hash": hex(&inv.payment_hash().to_byte_array()), "amount_msat": inv.amount_milli_satoshis() })))
}

#[derive(Deserialize)]
struct DecodeReq {
	bolt11: String,
}
async fn decode(State(app): State<Shared>, headers: HeaderMap, Json(req): Json<DecodeReq>) -> Result<Json<Value>> {
	authorise(&app, &headers)?;
	let inv = Bolt11Invoice::from_str(req.bolt11.trim()).map_err(|e| bad(format!("not a Lightning invoice: {}", e)))?;
	Ok(Json(json!({
		"ok": true,
		"amount_msat": inv.amount_milli_satoshis(),
		"payment_hash": hex(&inv.payment_hash().to_byte_array()),
		"payee": inv.get_payee_pub_key().to_string(),
		"expired": inv.is_expired(),
		"network": format!("{:?}", inv.network()),
	})))
}

async fn payment(State(app): State<Shared>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>> {
	authorise(&app, &headers)?;
	let id = unhex32(&id).ok_or_else(|| bad("payment id must be 64 hex characters"))?;
	match payment_json(&app.node, &PaymentId(id)) {
		Some(p) => Ok(Json(json!({ "ok": true, "payment": p }))),
		None => Err(ApiError(StatusCode::NOT_FOUND, "no such payment".into())),
	}
}

#[derive(Deserialize)]
struct ChannelReq {
	node_id: String,
	address: String,
	amount_sat: u64,
	/// Part of the channel given to the other side at once, which gives us
	/// room to receive.
	push_msat: Option<u64>,
}
async fn open_channel(State(app): State<Shared>, headers: HeaderMap, Json(req): Json<ChannelReq>) -> Result<Json<Value>> {
	authorise(&app, &headers)?;
	let pk = PublicKey::from_str(&req.node_id).map_err(|_| bad("node_id is not a public key"))?;
	let addr = SocketAddress::from_str(&req.address).map_err(|_| bad("address must be host:port"))?;
	let id = app.node.open_channel(pk, addr, req.amount_sat, req.push_msat, None).map_err(node_err)?;
	Ok(Json(json!({ "ok": true, "user_channel_id": format!("{:?}", id) })))
}

#[derive(Deserialize)]
struct ConnectReq {
	node_id: String,
	address: String,
}
/// Connect to a peer and keep reconnecting after restarts (for a channel
/// provider we buy a channel from).
async fn connect(State(app): State<Shared>, headers: HeaderMap, Json(req): Json<ConnectReq>) -> Result<Json<Value>> {
	authorise(&app, &headers)?;
	let pk = PublicKey::from_str(&req.node_id).map_err(|_| bad("node_id is not a public key"))?;
	let addr = SocketAddress::from_str(&req.address).map_err(|_| bad("address must be host:port"))?;
	app.node.connect(pk, addr, true).map_err(node_err)?;
	Ok(Json(json!({ "ok": true })))
}

async fn health() -> &'static str {
	"ok"
}

fn now() -> u64 {
	SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

// ------------------------------------------------------------------ main
fn main() {
	let home = std::env::var("HOME").unwrap_or_else(|_| ".".into());
	let data = env("ZAPLN_DATA", &format!("{}/zapln-data", home));
	std::fs::create_dir_all(&data).expect("data folder");
	let token = load_or_make_token(&data);

	let mut config = ldk_node::config::Config::default();
	config.network = Network::Signet;
	config.anchor_channels_config = Some(ldk_node::config::AnchorChannelsConfig {
		trusted_peers_no_reserve: TRUSTED_NO_RESERVE.iter().map(|k| PublicKey::from_str(k).expect("trusted key")).collect(),
		per_channel_reserve_sats: 25_000,
	});
	let mut builder = Builder::from_config(config);
	builder.set_network(Network::Signet);
	builder.set_chain_source_esplora(env("ZAPLN_ESPLORA", "https://mutinynet.com/api"), None);
	builder.set_storage_dir_path(format!("{}/ldk", data));
	let p2p = SocketAddress::from_str(&env("ZAPLN_P2P", "0.0.0.0:9735")).expect("ZAPLN_P2P");
	builder.set_listening_addresses(vec![p2p]).expect("listening address");
	builder.set_node_alias("zapp.ing".to_string()).ok();
	let lsps2 = env("ZAPLN_LSPS2", DEFAULT_LSPS2);
	if let Some((pk, addr)) = lsps2.split_once('@') {
		let pk = PublicKey::from_str(pk).expect("ZAPLN_LSPS2 public key");
		let addr = SocketAddress::from_str(addr).expect("ZAPLN_LSPS2 address");
		builder.set_liquidity_source_lsps2(pk, addr, None);
	}
	let node = Arc::new(builder.build().expect("build the node"));
	node.start().expect("start the node");
	eprintln!("zapln: node {} on Mutinynet", node.node_id());

	let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("runtime");
	let served = Arc::clone(&node);
	rt.block_on(async move {
		// Events must be handled or they pile up. The mint asks for payment
		// status itself; here we only log.
		let ev_node = Arc::clone(&served);
		tokio::spawn(async move {
			loop {
				let ev = ev_node.next_event_async().await;
				match &ev {
					Event::PaymentReceived { payment_hash, amount_msat, .. } => eprintln!("received {} msat for {}", amount_msat, hex(&payment_hash.0)),
					Event::PaymentClaimable { payment_hash, claimable_amount_msat, .. } => eprintln!("held {} msat for {}", claimable_amount_msat, hex(&payment_hash.0)),
					Event::PaymentSuccessful { payment_hash, .. } => eprintln!("paid {}", hex(&payment_hash.0)),
					Event::PaymentFailed { payment_hash, reason, .. } => eprintln!("payment failed {:?} {:?}", payment_hash.map(|h| hex(&h.0)), reason),
					Event::ChannelReady { counterparty_node_id, .. } => eprintln!("channel ready with {:?}", counterparty_node_id),
					Event::ChannelClosed { counterparty_node_id, reason, .. } => eprintln!("channel closed with {:?}: {:?}", counterparty_node_id, reason),
					other => eprintln!("event {:?}", other),
				}
				if let Err(e) = ev_node.event_handled() {
					eprintln!("could not mark event handled: {:?}", e);
				}
			}
		});

		let app: Shared = Arc::new(App { node: Arc::clone(&served), token });
		let api = Router::new()
			.route("/health", get(health))
			.route("/info", get(info))
			.route("/address", post(address))
			.route("/invoice", post(invoice))
			.route("/claim", post(claim))
			.route("/fail", post(fail))
			.route("/pay", post(pay))
			.route("/decode", post(decode))
			.route("/payment/{id}", get(payment))
			.route("/channel", post(open_channel))
			.route("/connect", post(connect))
			.with_state(app);
		let listen: SocketAddr = env("ZAPLN_API", "127.0.0.1:3010").parse().expect("ZAPLN_API");
		let listener = tokio::net::TcpListener::bind(listen).await.expect("bind API");
		eprintln!("zapln: API on http://{}", listen);
		let shutdown = async {
			let _ = tokio::signal::ctrl_c().await;
		};
		axum::serve(listener, api).with_graceful_shutdown(shutdown).await.expect("serve");
	});
	node.stop().ok();
	eprintln!("zapln: stopped");
}
