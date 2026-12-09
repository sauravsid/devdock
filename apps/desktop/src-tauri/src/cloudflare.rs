//! Cloudflare DNS for tunnel hostnames, using an API token kept in the macOS Keychain.
//!
//! API calls go through the system `curl`, with the token passed on stdin
//! (`-H @-`) so it never shows up in a process listing. Records are only ever
//! deleted when they are CNAMEs pointing at *our* tunnel, so devdock can't
//! remove a record it didn't (or couldn't have) made.

use serde::Serialize;
use serde_json::{json, Value};
use std::io::Write;
use std::process::{Command, Stdio};

const KEYCHAIN_SERVICE: &str = "dev.saurav.devdock";
const KEYCHAIN_USER: &str = "cloudflare-api-token";
const API: &str = "https://api.cloudflare.com/client/v4";

// ---------- token (Keychain) ----------

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER).map_err(|e| e.to_string())
}

pub fn token() -> Result<Option<String>, String> {
    match entry()?.get_password() {
        Ok(t) => Ok(Some(t)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Keychain: {e}")),
    }
}

/// Check the token can list zones (needs Zone:Read), then store it.
pub fn save_token(token: &str) -> Result<(), String> {
    let token = token.trim();
    if token.is_empty() || token.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("that doesn't look like an API token".into());
    }
    call(token, "GET", "/zones?per_page=5", None).map_err(|e| format!("Cloudflare rejected the token: {e}"))?;
    entry()?.set_password(token).map_err(|e| format!("Keychain: {e}"))
}

pub fn delete_token() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Keychain: {e}")),
    }
}

// ---------- API ----------

/// One API call. Returns `result` on success, the first error message otherwise.
fn call(token: &str, method: &str, path: &str, body: Option<&Value>) -> Result<Value, String> {
    let mut cmd = Command::new("curl");
    cmd.args(["-sS", "--max-time", "20", "-X", method, "-H", "@-", "-H", "Content-Type: application/json"]);
    if let Some(b) = body {
        cmd.args(["--data", &b.to_string()]);
    }
    cmd.arg(format!("{API}{path}"));
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("curl: {e}"))?;
    child
        .stdin
        .take()
        .unwrap()
        .write_all(format!("Authorization: Bearer {token}\n").as_bytes())
        .map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    parse_response(&out.stdout)
}

fn parse_response(raw: &[u8]) -> Result<Value, String> {
    let v: Value = serde_json::from_slice(raw).map_err(|_| "unexpected response from Cloudflare".to_string())?;
    if v["success"].as_bool() == Some(true) {
        return Ok(v["result"].clone());
    }
    Err(v["errors"][0]["message"].as_str().unwrap_or("Cloudflare API error").to_string())
}

fn need_token() -> Result<String, String> {
    token()?.ok_or_else(|| "add a Cloudflare API token in Tunnel settings first".to_string())
}

/// The CNAME target for a named tunnel: `<uuid>.cfargotunnel.com`.
pub fn tunnel_target(name: &str) -> Result<String, String> {
    let out = Command::new("cloudflared")
        .args(["tunnel", "list", "--output", "json", "--name", name])
        .output()
        .map_err(|_| "cloudflared isn't installed (brew install cloudflared)".to_string())?;
    let list: Value = serde_json::from_slice(&out.stdout)
        .map_err(|_| "couldn't list tunnels; run `cloudflared tunnel login` first".to_string())?;
    let id = list
        .as_array()
        .and_then(|a| a.iter().find(|t| t["name"] == name))
        .and_then(|t| t["id"].as_str())
        .ok_or_else(|| format!("no tunnel named {name}; run `cloudflared tunnel create {name}`"))?;
    Ok(format!("{id}.cfargotunnel.com"))
}

/// The zone a hostname lives in: try `a.b.c`, then `b.c`.
fn zone_for(token: &str, host: &str) -> Result<(String, String), String> {
    let labels: Vec<&str> = host.split('.').collect();
    for i in 0..labels.len().saturating_sub(1) {
        let candidate = labels[i..].join(".");
        let zones = call(token, "GET", &format!("/zones?name={candidate}"), None)?;
        if let Some(id) = zones[0]["id"].as_str() {
            return Ok((id.to_string(), candidate));
        }
    }
    Err(format!("{host} isn't in a zone this token can see"))
}

fn record_named(token: &str, zone_id: &str, host: &str) -> Result<Option<Value>, String> {
    let r = call(token, "GET", &format!("/zones/{zone_id}/dns_records?name={host}"), None)?;
    Ok(r.as_array().and_then(|a| a.first().cloned()))
}

// ---------- setup checklist ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    pub cloudflared: bool,
    /// `cloudflared tunnel login` was run (it writes ~/.cloudflared/cert.pem).
    pub logged_in: bool,
    /// The named tunnel exists (its id), or why we couldn't tell.
    pub tunnel_id: Option<String>,
    pub tunnel_error: Option<String>,
    pub token_saved: bool,
}

pub fn setup(tunnel_name: &str) -> Setup {
    let cloudflared = Command::new("cloudflared").arg("--version").output().is_ok_and(|o| o.status.success());
    let logged_in = std::env::var_os("HOME")
        .map(|h| std::path::Path::new(&h).join(".cloudflared/cert.pem").exists())
        .unwrap_or(false);
    let (tunnel_id, tunnel_error) = if cloudflared && logged_in {
        match tunnel_target(tunnel_name) {
            Ok(t) => (Some(t.trim_end_matches(".cfargotunnel.com").to_string()), None),
            Err(e) => (None, Some(e)),
        }
    } else {
        (None, None)
    };
    Setup { cloudflared, logged_in, tunnel_id, tunnel_error, token_saved: matches!(token(), Ok(Some(_))) }
}

// ---------- DNS status / create / remove ----------

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum DnsState {
    /// CNAME to this tunnel.
    Ok,
    /// No record with this name.
    Missing,
    /// A record exists but points somewhere else. devdock won't touch it.
    Elsewhere,
    /// Couldn't check (no zone for it, API error).
    Unknown,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostDns {
    pub host: String,
    pub state: DnsState,
    /// What the record points to, when it's not this tunnel.
    pub detail: Option<String>,
}

/// State of each configured hostname, plus any records pointing at the tunnel
/// that no service uses anymore (so they can be cleaned up).
pub fn status(tunnel_name: &str, configured: &[String]) -> Result<Vec<HostDns>, String> {
    let token = need_token()?;
    let target = tunnel_target(tunnel_name)?;

    let mut ours: Vec<String> = Vec::new(); // every CNAME -> our tunnel, across zones
    let zones = call(&token, "GET", "/zones?per_page=50", None)?;
    for z in zones.as_array().into_iter().flatten() {
        let Some(zid) = z["id"].as_str() else { continue };
        let recs = call(&token, "GET", &format!("/zones/{zid}/dns_records?type=CNAME&per_page=1000"), None)?;
        for r in recs.as_array().into_iter().flatten() {
            if r["content"] == target.as_str() {
                ours.extend(r["name"].as_str().map(String::from));
            }
        }
    }

    let mut out = Vec::new();
    for host in configured {
        let (state, detail) = if ours.contains(host) {
            (DnsState::Ok, None)
        } else {
            match zone_for(&token, host).and_then(|(zid, _)| record_named(&token, &zid, host)) {
                Ok(None) => (DnsState::Missing, None),
                Ok(Some(r)) => (DnsState::Elsewhere, Some(format!("{} {}", r["type"].as_str().unwrap_or("?"), r["content"].as_str().unwrap_or("?")))),
                Err(e) => (DnsState::Unknown, Some(e)),
            }
        };
        out.push(HostDns { host: host.clone(), state, detail });
    }
    for host in ours.into_iter().filter(|h| !configured.contains(h)) {
        out.push(HostDns { host, state: DnsState::Ok, detail: None });
    }
    Ok(out)
}

/// Create a proxied CNAME `host -> <tunnel>.cfargotunnel.com`. Refuses to
/// replace an existing record that points somewhere else.
pub fn create(tunnel_name: &str, host: &str) -> Result<(), String> {
    let token = need_token()?;
    let target = tunnel_target(tunnel_name)?;
    let (zid, _) = zone_for(&token, host)?;
    if let Some(r) = record_named(&token, &zid, host)? {
        if is_ours(&r, &target) {
            return Ok(());
        }
        return Err(format!(
            "{host} already has a {} record pointing to {}; remove it in the Cloudflare dashboard first",
            r["type"].as_str().unwrap_or("?"),
            r["content"].as_str().unwrap_or("?")
        ));
    }
    let body = json!({ "type": "CNAME", "name": host, "content": target, "proxied": true, "ttl": 1, "comment": "devdock tunnel" });
    call(&token, "POST", &format!("/zones/{zid}/dns_records"), Some(&body)).map(|_| ())
}

/// Delete `host`'s record, but only if it's a CNAME pointing at this tunnel.
pub fn remove(tunnel_name: &str, host: &str) -> Result<(), String> {
    let token = need_token()?;
    let target = tunnel_target(tunnel_name)?;
    let (zid, _) = zone_for(&token, host)?;
    let Some(r) = record_named(&token, &zid, host)? else { return Ok(()) };
    if !is_ours(&r, &target) {
        return Err(format!("{host} doesn't point to this tunnel; devdock only removes records it routes"));
    }
    let id = r["id"].as_str().ok_or("record has no id")?;
    call(&token, "DELETE", &format!("/zones/{zid}/dns_records/{id}"), None).map(|_| ())
}

fn is_ours(record: &Value, target: &str) -> bool {
    record["type"] == "CNAME" && record["content"] == target
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn api_errors_surface_the_message() {
        assert_eq!(parse_response(br#"{"success":true,"result":[1]}"#).unwrap(), json!([1]));
        assert_eq!(
            parse_response(br#"{"success":false,"errors":[{"code":9109,"message":"Invalid access token"}]}"#).unwrap_err(),
            "Invalid access token"
        );
        assert!(parse_response(b"<html>").is_err());
    }

    /// The only guard between the Remove button and someone else's DNS record.
    #[test]
    fn only_cnames_to_our_tunnel_are_ours() {
        let t = "abc.cfargotunnel.com";
        assert!(is_ours(&json!({"type":"CNAME","content":t}), t));
        assert!(!is_ours(&json!({"type":"CNAME","content":"other.cfargotunnel.com"}), t));
        assert!(!is_ours(&json!({"type":"A","content":t}), t));
        assert!(!is_ours(&json!({"type":"CNAME","content":"app.vercel.com"}), t));
    }
}
