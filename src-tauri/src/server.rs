//! The connection to a halOS server: pairing with a code, and the few requests an app may make.
//!
//! The server has a certificate of its own that no authority signs. Pairing runs SPAKE2 with the
//! code from halOS's web page, and each side proves which certificate it saw, so that nobody in
//! between can pass for the server. From then on only that certificate is accepted.

#[cfg(target_os = "linux")]
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use hmac::{Hmac, KeyInit, Mac};
use reqwest::{Method, StatusCode};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{CryptoProvider, aws_lc_rs, verify_tls12_signature, verify_tls13_signature};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, SignatureScheme};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use spake2::{Ed25519Group, Identity, Password, Spake2};
use tokio::sync::Notify;

/// The port halOS has for apps.
pub const PORT: u16 = 8739;
/// The digits of a code that say which one it is. The rest is secret.
const SLOT: usize = 2;
const CODE: usize = 8;

/// What is kept of a paired server. The token is secret: see keys.rs.
#[derive(Clone, Serialize, Deserialize)]
pub struct Paired {
    /// "host:port".
    pub address: String,
    /// Of the server's certificate.
    pub fingerprint: String,
    pub token: String,
    pub hostname: String,
}

/// An error in words for the person who uses the app.
#[derive(Debug)]
pub struct Failed {
    pub message: String,
    /// The server doesn't know this app any more.
    pub unpaired: bool,
}

impl Failed {
    pub fn new(message: impl Into<String>) -> Failed {
        Failed {
            message: message.into(),
            unpaired: false,
        }
    }
}

impl std::fmt::Display for Failed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

pub type Done<T> = Result<T, Failed>;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || text.len() > 200 || !text.is_ascii() {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

/// What one side shows the other: it has the key, and this is the server's certificate. halOS has
/// the same in pool/code.rs.
fn proof(key: &[u8], side: &str, certificate: &str) -> Vec<u8> {
    let mut m = Hmac::<Sha256>::new_from_slice(key).expect("any length is a key");
    for part in [side, certificate, ""] {
        m.update(part.as_bytes());
        m.update(&[0]);
    }
    m.finalize().into_bytes().to_vec()
}

/// The server's address as somebody typed it, as "host:port".
pub fn address(typed: &str) -> Done<String> {
    let bad = || Failed::new("Type the server's address, such as halos.local or 192.168.1.20.");
    let t = typed.trim();
    let t = t
        .strip_prefix("https://")
        .or_else(|| t.strip_prefix("http://"))
        .unwrap_or(t);
    let t = t.split('/').next().unwrap_or_default();
    // An IPv6 address without brackets has no room for a port.
    let t = match t.parse::<std::net::Ipv6Addr>() {
        Ok(_) => format!("[{t}]"),
        Err(_) => t.to_owned(),
    };
    let after_host = t.rfind(']').map_or(0, |i| i + 1);
    let (host, port) = match t[after_host..].rfind(':') {
        Some(i) => {
            let i = after_host + i;
            (&t[..i], t[i + 1..].parse().map_err(|_| bad())?)
        }
        None => (&t[..], PORT),
    };
    let fits = |c: char| c.is_ascii_alphanumeric() || "-_.:[]%".contains(c);
    // The page on port 80 or 443 isn't the apps' port.
    let port = if port == 80 || port == 443 {
        PORT
    } else {
        port
    };
    if host.is_empty() || host.len() > 253 || !host.chars().all(fits) {
        return Err(bad());
    }
    Ok(format!("{host}:{port}"))
}

/// The digits of a code, however it was typed.
fn digits(code: &str) -> Done<String> {
    let code: String = code.chars().filter(|c| !" -".contains(*c)).collect();
    if code.len() != CODE || !code.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Failed::new("The code has 8 digits."));
    }
    Ok(code)
}

/// Accepts one certificate. None: the first one seen, and from then on that one.
#[derive(Debug)]
struct Pin(Mutex<Option<String>>);

impl Pin {
    fn seen(&self) -> Option<String> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

fn provider() -> Arc<CryptoProvider> {
    Arc::new(aws_lc_rs::default_provider())
}

impl ServerCertVerifier for Pin {
    fn verify_server_cert(
        &self,
        cert: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let shown = hex(&Sha256::digest(cert));
        let mut pin = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if *pin.get_or_insert_with(|| shown.clone()) != shown {
            return Err(rustls::Error::General("another machine answered".into()));
        }
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        m: &[u8],
        c: &CertificateDer<'_>,
        s: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(m, c, s, &provider().signature_verification_algorithms)
    }
    fn verify_tls13_signature(
        &self,
        m: &[u8],
        c: &CertificateDer<'_>,
        s: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(m, c, s, &provider().signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        provider()
            .signature_verification_algorithms
            .supported_schemes()
    }
}

/// The system's way of finding a name, and then, for a name like halos.local, the program on Linux
/// that knows such names (Avahi). A Flatpak can't use the system's own way for those.
#[cfg(target_os = "linux")]
struct Names;

#[cfg(target_os = "linux")]
impl reqwest::dns::Resolve for Names {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(async move {
            let name = name.as_str().to_owned();
            let found = tauri::async_runtime::spawn_blocking(move || find(&name)).await??;
            Ok(Box::new(found.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

#[cfg(target_os = "linux")]
fn find(name: &str) -> std::io::Result<Vec<SocketAddr>> {
    // The port is put in by whoever asked.
    match (name, 0).to_socket_addrs() {
        Ok(found) => Ok(found.collect()),
        Err(e) => match name.trim_end_matches('.').ends_with(".local") {
            true => avahi(name).map(|a| vec![SocketAddr::new(a, 0)]).ok_or(e),
            false => Err(e),
        },
    }
}

/// Asks Avahi for the IPv4 address of a name, over the system's D-Bus.
#[cfg(target_os = "linux")]
fn avahi(name: &str) -> Option<IpAddr> {
    let bus = dbus::blocking::Connection::new_system().ok()?;
    let server = bus.with_proxy("org.freedesktop.Avahi", "/", Duration::from_secs(8));
    // Any network card, either protocol to ask with, an IPv4 address as the answer.
    type Found = (i32, i32, String, i32, String, u32);
    let (_, _, _, _, address, _): Found = server
        .method_call(
            "org.freedesktop.Avahi.Server",
            "ResolveHostName",
            (-1i32, -1i32, name, 0i32, 0u32),
        )
        .ok()?;
    address.parse().ok()
}

/// A secret that nobody can guess.
pub fn random() -> Option<String> {
    let mut bytes = [0; 32];
    provider().secure_random.fill(&mut bytes).ok()?;
    Some(hex(&bytes))
}

fn client(pin: Arc<Pin>) -> Done<reqwest::Client> {
    let can_not = |_| Failed::new("The app can't make an encrypted connection on this device.");
    let config = ClientConfig::builder_with_provider(provider())
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(can_not)?
        .dangerous()
        .with_custom_certificate_verifier(pin)
        .with_no_client_auth();
    let builder = reqwest::Client::builder();
    #[cfg(target_os = "linux")]
    let builder = builder.dns_resolver(Arc::new(Names));
    builder
        .tls_backend_preconfigured(config)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| Failed::new("The app can't make a connection on this device."))
}

fn lost(e: reqwest::Error) -> Failed {
    let mut all = e.to_string();
    let mut source = std::error::Error::source(&e);
    while let Some(s) = source {
        all = format!("{all}: {s}");
        source = s.source();
    }
    if all.contains("another machine answered") {
        return Failed::new(
            "Another machine answered at this address, or halOS was set up anew. If you trust it, \
             forget this server and pair again.",
        );
    }
    Failed::new(
        "halOS doesn't answer. Check that it is on, that this device is in the same network, and \
         the address.",
    )
}

/// What halOS says went wrong: {"error": "..."} or {"error": {"message": "..."}}.
fn said(status: StatusCode, body: &Value) -> Failed {
    let words = body["error"]["message"]
        .as_str()
        .or_else(|| body["error"].as_str());
    Failed {
        message: words.map_or_else(|| format!("halOS answered {status}."), str::to_owned),
        unpaired: status == StatusCode::UNAUTHORIZED,
    }
}

async fn answer(r: reqwest::Response) -> Done<Value> {
    let status = r.status();
    let body: Value = r
        .text()
        .await
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    if status.is_success() {
        Ok(body)
    } else {
        Err(said(status, &body))
    }
}

/// Pairs with the server at `typed` using the code from its web page. `name` is what the server
/// calls this app in its list.
pub async fn pair(typed: &str, code: &str, name: &str) -> Done<Paired> {
    let address = address(typed)?;
    let code = digits(code)?;
    let pin = Arc::new(Pin(Mutex::new(None)));
    let http = client(pin.clone())?;
    let (a, b) = (Identity::new(b"halos app"), Identity::new(b"halos server"));
    let (state, mine) =
        Spake2::<Ed25519Group>::start_a(&Password::new(&code.as_bytes()[SLOT..]), &a, &b);
    let post = |path: &str, body: Value| {
        http.post(format!("https://{address}{path}"))
            .header("content-type", "application/json")
            .body(body.to_string())
            .timeout(Duration::from_secs(20))
            .send()
    };
    let start = json!({ "slot": &code[..SLOT], "message": hex(&mine) });
    let started = answer(post("/app/pair/start", start).await.map_err(lost)?).await?;
    let wrong = || {
        Failed::new(
            "The code doesn't fit. Get a new one in halOS and check that the address is right.",
        )
    };
    let key = started["message"]
        .as_str()
        .and_then(unhex)
        .and_then(|theirs| state.finish(&theirs).ok())
        .ok_or_else(wrong)?;
    let fingerprint = pin.seen().ok_or_else(wrong)?;
    let finish = json!({
        "run": started["run"],
        "proof": hex(&proof(&key, "app", &fingerprint)),
        "name": name,
    });
    let done = answer(post("/app/pair/finish", finish).await.map_err(lost)?).await?;
    // Only the server that showed the code can make this.
    if done["proof"].as_str().and_then(unhex) != Some(proof(&key, "server", &fingerprint)) {
        return Err(wrong());
    }
    Ok(Paired {
        address,
        fingerprint,
        token: done["token"].as_str().ok_or_else(wrong)?.to_owned(),
        hostname: done["hostname"].as_str().unwrap_or("halos").to_owned(),
    })
}

/// A reply's name, so that halOS goes on writing it while the app is away, and the app can ask
/// for it again. halOS before 0.3.1 ignores it, and the reply ends with its connection.
pub struct Name {
    /// Of this reply.
    pub id: String,
    /// Of the chat it belongs to.
    pub chat: String,
}

/// What a reply gives as it is written.
pub enum Event<'a> {
    /// A line of the server's event stream.
    Line(&'a str),
    /// It comes again from its start: forget what came before.
    Again,
}

enum Broke {
    /// The connection broke, and halOS may still have the reply.
    Lost(Failed),
    /// halOS answered, and that is that.
    Said(Failed),
}

/// A paired server.
#[derive(Clone)]
pub struct Server {
    http: reqwest::Client,
    pub paired: Paired,
}

impl Server {
    pub fn new(paired: Paired) -> Done<Server> {
        let pin = Arc::new(Pin(Mutex::new(Some(paired.fingerprint.clone()))));
        Ok(Server {
            http: client(pin)?,
            paired,
        })
    }

    fn request(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        self.http
            .request(method, format!("https://{}{path}", self.paired.address))
            .bearer_auth(&self.paired.token)
    }

    /// Asks for something that comes at once.
    pub async fn ask(&self, method: Method, path: &str, body: Option<&Value>) -> Done<Value> {
        let mut r = self.request(method, path).timeout(Duration::from_secs(60));
        if let Some(body) = body {
            r = r
                .header("content-type", "application/json")
                .body(body.to_string());
        }
        answer(r.send().await.map_err(lost)?).await
    }

    /// A request of halOS's own web page, and its answer as it comes. See manage.rs.
    pub async fn hand_on(
        &self,
        method: Method,
        path: &str,
        headers: reqwest::header::HeaderMap,
        body: reqwest::Body,
    ) -> Done<reqwest::Response> {
        // What the view sends starts with a slash, so the address can't be changed by it.
        if !path.starts_with('/') {
            return Err(Failed::new("halOS has no such page."));
        }
        self.request(method, path)
            .headers(headers)
            .body(body)
            .send()
            .await
            .map_err(lost)
    }

    /// A reply of the model, handed on as it is written. `body` asks for it; none takes up one
    /// that halOS has. A lost connection is made anew, and `woken` says that the app was away, so
    /// that the connection may be dead without saying so.
    pub async fn reply(
        &self,
        mut body: Option<&Value>,
        name: &Name,
        woken: &Notify,
        mut event: impl FnMut(Event),
    ) -> Done<()> {
        let mut again = body.is_none();
        let mut cut = 0;
        loop {
            if again {
                event(Event::Again);
            }
            let done = tokio::select! {
                done = self.stream(body, name, &mut event) => done,
                () = self.stale(&name.id, woken) => {
                    (body, again) = (None, true);
                    continue;
                }
            };
            let lost = match done {
                Ok(()) => {
                    self.forget(&name.id).await;
                    return Ok(());
                }
                Err(Broke::Said(f)) => {
                    self.forget(&name.id).await;
                    return Err(f);
                }
                Err(Broke::Lost(f)) => f,
            };
            // Waits until halOS answers, however long that takes. Stop ends the wait.
            let over = loop {
                match self.kept(&name.id).await {
                    Ok(Some(over)) => break over,
                    Ok(None) => return Err(lost),
                    Err(f) if f.unpaired => return Err(f),
                    Err(_) => tokio::select! {
                        () = tokio::time::sleep(Duration::from_secs(2)) => {}
                        () = woken.notified() => {}
                    },
                }
            };
            // halOS has all it will ever have, and it keeps breaking off: it was cut off.
            cut += u32::from(over);
            if cut > 2 {
                self.forget(&name.id).await;
                return Err(lost);
            }
            (body, again) = (None, true);
        }
    }

    /// One connection's worth of a reply. An engine may take minutes to start, so it has no limit
    /// of time.
    async fn stream(
        &self,
        body: Option<&Value>,
        name: &Name,
        event: &mut impl FnMut(Event),
    ) -> Result<(), Broke> {
        let request = match body {
            Some(body) => self
                .request(Method::POST, "/v1/chat/completions")
                .header("x-halos-patient", "1")
                .header("x-halos-page", "chat")
                .header("x-halos-ref", &name.id)
                .header("x-halos-about", &name.chat)
                .header("content-type", "application/json")
                .body(body.to_string()),
            None => self.request(Method::GET, &format!("/api/making/{}", name.id)),
        };
        let mut r = request.send().await.map_err(|e| {
            // Nothing was asked: say so at once.
            if body.is_some() && e.is_connect() {
                Broke::Said(lost(e))
            } else {
                Broke::Lost(lost(e))
            }
        })?;
        if !r.status().is_success() {
            return answer(r).await.map(drop).map_err(Broke::Said);
        }
        let mut lines = Lines::default();
        let mut line = |l: &str| event(Event::Line(l));
        while let Some(part) = r
            .chunk()
            .await
            .map_err(|_| Broke::Lost(Failed::new("The connection to halOS was lost.")))?
        {
            lines.take(&part, &mut line).map_err(Broke::Said)?;
        }
        lines.end(&mut line);
        Ok(())
    }

    /// Whether halOS has the reply of this name, and if so whether it is all written. An error
    /// when halOS can't be asked.
    async fn kept(&self, id: &str) -> Done<Option<bool>> {
        let r = self
            .request(Method::GET, "/api/making")
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(lost)?;
        match answer(r).await {
            Ok(all) => Ok(all
                .as_array()
                .and_then(|all| all.iter().find(|one| one["id"] == id))
                .map(|one| one["done"] == true)),
            Err(f) if f.unpaired => Err(f),
            // An older halOS keeps nothing for an app.
            Err(_) => Ok(None),
        }
    }

    /// Ends when the app was away and halOS has the reply, so a fresh connection gets all of it.
    async fn stale(&self, id: &str, woken: &Notify) {
        loop {
            woken.notified().await;
            if matches!(self.kept(id).await, Ok(Some(_))) {
                return;
            }
        }
    }

    /// Stops a reply, or says that the app has all of it.
    pub async fn forget(&self, id: &str) {
        let _ = self
            .ask(Method::DELETE, &format!("/api/making/{id}"), None)
            .await;
    }
}

/// The longest line of a reply that is kept.
const LONGEST: usize = 4 << 20;

/// Puts together lines that arrive in parts.
#[derive(Default)]
struct Lines(Vec<u8>);

impl Lines {
    fn take(&mut self, part: &[u8], line: &mut impl FnMut(&str)) -> Done<()> {
        for piece in part.split_inclusive(|b| *b == b'\n') {
            self.0.extend_from_slice(piece);
            if piece.ends_with(b"\n") {
                self.end(line);
            } else if self.0.len() > LONGEST {
                return Err(Failed::new("halOS sent something the app can't read."));
            }
        }
        Ok(())
    }

    fn end(&mut self, line: &mut impl FnMut(&str)) {
        let text = String::from_utf8_lossy(&self.0);
        let text = text.trim_end();
        if !text.is_empty() {
            line(text);
        }
        self.0.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_gets_the_apps_port() {
        let is = |typed: &str| address(typed).unwrap();
        assert_eq!(is("halos.local"), "halos.local:8739");
        assert_eq!(is(" http://192.168.1.20/ "), "192.168.1.20:8739");
        assert_eq!(
            is("https://halos.example.org:443/#/x"),
            "halos.example.org:8739"
        );
        assert_eq!(is("halos.local:9000"), "halos.local:9000");
        assert_eq!(is("fd00::2"), "[fd00::2]:8739");
        assert_eq!(is("[fd00::2]:9000"), "[fd00::2]:9000");
        for bad in ["", "a b", "me@halos", "halos:port", "http://"] {
            assert!(address(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_code_is_eight_digits() {
        assert_eq!(digits("1234 5678").unwrap(), "12345678");
        assert_eq!(digits("1234-5678").unwrap(), "12345678");
        assert!(digits("1234567").is_err());
        assert!(digits("1234567a").is_err());
    }

    #[test]
    fn lines_are_put_together() {
        let mut got = Vec::new();
        let mut lines = Lines::default();
        let mut line = |l: &str| got.push(l.to_owned());
        lines.take(b"data: a\n\ndata", &mut line).unwrap();
        lines.take(b": \xc3", &mut line).unwrap();
        lines.take(b"\xa9\r\ndata: c", &mut line).unwrap();
        lines.end(&mut line);
        assert_eq!(got, ["data: a", "data: é", "data: c"]);
    }

    /// Against a real halOS, run by tests/reply.mjs, which cuts the connection when told.
    #[tokio::test]
    #[ignore = "needs a halOS: see tests/reply.mjs"]
    async fn a_reply_survives_a_lost_connection() {
        let env = |name: &str| std::env::var(name).expect(name);
        let paired = pair(&env("HALOS_ADDRESS"), &env("HALOS_CODE"), "a test")
            .await
            .unwrap();
        let server = Server::new(paired).unwrap();
        let body = json!({ "model": "halos", "stream": true,
                           "messages": [{ "role": "user", "content": "Tell me about memory." }] });
        let name = Name {
            id: random().unwrap()[..32].to_owned(),
            chat: random().unwrap()[..32].to_owned(),
        };
        let path = format!("/api/chats/{}", name.chat);
        let chat = json!({ "title": "t", "messages": [], "owner": env("HALOS_OWNER") });
        server.ask(Method::PUT, &path, Some(&chat)).await.unwrap();
        server.ask(Method::DELETE, &path, None).await.unwrap();

        let woken = Notify::new();
        // One whole reply, then the same with the connection cut, and with the app looking again.
        let mut texts = Vec::new();
        for trouble in ["none", "cut", "wake"] {
            let name = Name {
                id: random().unwrap()[..32].to_owned(),
                chat: name.chat.clone(),
            };
            let (mut text, mut lines, mut again) = (String::new(), 0, 0);
            server
                .reply(Some(&body), &name, &woken, |event| match event {
                    Event::Again => {
                        again += 1;
                        text.clear();
                    }
                    Event::Line(line) => {
                        let data = line.strip_prefix("data:").unwrap_or_default();
                        let v: Value = serde_json::from_str(data.trim()).unwrap_or_default();
                        text += v["choices"][0]["delta"]["content"].as_str().unwrap_or("");
                        lines += 1;
                        if lines == 8 && trouble == "cut" {
                            std::net::TcpStream::connect(env("HALOS_CUT")).unwrap();
                        }
                        if lines == 8 && trouble == "wake" {
                            woken.notify_one();
                        }
                    }
                })
                .await
                .unwrap();
            assert_eq!(again > 0, trouble != "none", "{trouble}");
            assert!(!text.is_empty());
            assert_eq!(server.kept(&name.id).await.unwrap(), None, "{trouble}");
            texts.push(text);
        }
        assert_eq!(texts[0], texts[1]);
        assert_eq!(texts[0], texts[2]);
    }
}
