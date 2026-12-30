//! "Manage halOS": halOS's own web page, shown in a view of its own. halOS has a certificate that a
//! web view can't know, and wants the app's token, so the view talks to the app on this device,
//! and the app hands each request on over its pinned connection.
//!
//! The view has no access to the app's commands. Other programs on this device can reach the port
//! too, so only a request with a secret, made anew each time, is handed on.

use std::convert::Infallible;
use std::sync::Arc;

use hyper::body::Incoming;
use hyper::header::{self, HeaderMap, HeaderName, HeaderValue};
use hyper::service::service_fn;
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use tauri::async_runtime::{JoinHandle, spawn};
use tokio::net::TcpListener;

use crate::server::{Failed, Server};

/// The cookie that says a request is from the app's own view.
const COOKIE: &str = "halos_manage";

/// Stops listening when dropped.
pub struct Way {
    pub port: u16,
    secret: String,
    task: JoinHandle<()>,
}

impl Drop for Way {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Way {
    /// The address the view opens first. It gets the cookie there.
    pub fn address(&self) -> String {
        format!("http://127.0.0.1:{}/?open={}", self.port, self.secret)
    }
}

pub async fn open(server: Server) -> Result<Way, Failed> {
    let can_not = || Failed::new("The app can't open halOS's page on this device.");
    let secret = crate::server::random().ok_or_else(can_not)?;
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|_| can_not())?;
    let port = listener.local_addr().map_err(|_| can_not())?.port();
    let shared = Arc::new((server, secret.clone(), format!("127.0.0.1:{port}")));
    let task = spawn(async move {
        // Connections end with the listener: dropping the set aborts them.
        let mut open = tokio::task::JoinSet::new();
        while let Ok((stream, _)) = listener.accept().await {
            while open.try_join_next().is_some() {}
            let shared = shared.clone();
            open.spawn(async move {
                let service = service_fn(move |r| {
                    let shared = shared.clone();
                    async move { Ok::<_, Infallible>(pass(&shared.0, &shared.1, &shared.2, r).await) }
                });
                let _ = hyper::server::conn::http1::Builder::new()
                    .serve_connection(TokioIo::new(stream), service)
                    .await;
            });
        }
    });
    Ok(Way { port, secret, task })
}

fn plain(status: StatusCode, words: &str) -> Response<reqwest::Body> {
    let mut r = Response::new(reqwest::Body::from(words.to_owned()));
    *r.status_mut() = status;
    r.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    r
}

fn has_cookie(headers: &HeaderMap, secret: &str) -> bool {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .any(|c| {
            c.trim()
                .strip_prefix(COOKIE)
                .and_then(|c| c.strip_prefix('='))
                == Some(secret)
        })
}

/// Headers of the one connection, and those that are the view's business with this device only.
const NOT_HANDED_ON: [&str; 10] = [
    "authorization",
    "connection",
    "cookie",
    "host",
    "keep-alive",
    "origin",
    "referer",
    "te",
    "transfer-encoding",
    "upgrade",
];

async fn pass(
    server: &Server,
    secret: &str,
    host: &str,
    request: Request<Incoming>,
) -> Response<reqwest::Body> {
    // A web page that points a name of its own at this device sends that name.
    if request.headers().get(header::HOST).map(|h| h.as_bytes()) != Some(host.as_bytes()) {
        return plain(StatusCode::FORBIDDEN, "Not here.");
    }
    if request.uri().query() == Some(&format!("open={secret}")) && request.uri().path() == "/" {
        let mut r = plain(StatusCode::SEE_OTHER, "");
        let cookie = format!("{COOKIE}={secret}; Path=/; HttpOnly; SameSite=Strict");
        if let Ok(cookie) = HeaderValue::from_str(&cookie) {
            r.headers_mut().insert(header::SET_COOKIE, cookie);
        }
        r.headers_mut()
            .insert(header::LOCATION, HeaderValue::from_static("/"));
        return r;
    }
    if !has_cookie(request.headers(), secret) {
        return plain(StatusCode::FORBIDDEN, "Not here.");
    }
    let (mut parts, body) = request.into_parts();
    for name in NOT_HANDED_ON {
        parts.headers.remove(HeaderName::from_static(name));
    }
    let path = parts.uri.path_and_query().map_or("/", |p| p.as_str());
    match server
        .hand_on(parts.method, path, parts.headers, reqwest::Body::wrap(body))
        .await
    {
        Ok(answer) => {
            let mut answer: Response<reqwest::Body> = answer.into();
            for name in [
                header::SET_COOKIE,
                header::CONNECTION,
                header::TRANSFER_ENCODING,
            ] {
                answer.headers_mut().remove(name);
            }
            answer
        }
        Err(e) => plain(StatusCode::BAD_GATEWAY, &e.message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::Paired;
    use std::io::{Read, Write};
    use std::net::TcpStream;

    fn ask(port: u16, path: &str, headers: &str) -> String {
        let mut to = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(
            to,
            "GET {path} HTTP/1.1\r\n{headers}Connection: close\r\n\r\n"
        )
        .unwrap();
        let mut answer = String::new();
        to.read_to_string(&mut answer).unwrap();
        answer
    }

    /// Another program on this device, or a web page, gets nothing handed on.
    #[test]
    fn only_the_view_with_the_secret_is_handed_on() {
        // A halOS that isn't there: what is handed on comes back as 502.
        let server = Server::new(Paired {
            address: "127.0.0.1:1".into(),
            fingerprint: "00".into(),
            token: "halapp_00".into(),
            hostname: "halos".into(),
        })
        .unwrap();
        let way = tauri::async_runtime::block_on(open(server)).unwrap();
        let (port, secret) = (way.port, way.secret.clone());
        let host = format!("Host: 127.0.0.1:{port}\r\n");
        let cookie = format!("{host}Cookie: a=b; {COOKIE}={secret}\r\n");
        for (headers, path, status) in [
            (host.clone(), "/", 403),
            (host.clone(), "/api/users", 403),
            (host.clone(), "/?open=guess", 403),
            (format!("{host}Cookie: {COOKIE}=guess\r\n"), "/", 403),
            (
                format!("Host: elsewhere.example\r\nCookie: {COOKIE}={secret}\r\n"),
                "/",
                403,
            ),
            (host.clone(), &format!("/?open={secret}"), 303),
            (cookie, "/api/users", 502),
        ] {
            let got = ask(port, path, &headers);
            assert!(
                got.starts_with(&format!("HTTP/1.1 {status} ")),
                "{path}: {got}"
            );
        }
        drop(way);
    }
}
