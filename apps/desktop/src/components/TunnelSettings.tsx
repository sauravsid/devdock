import { useEffect, useState } from "react";
import { setTunnelMode } from "../lib/actions";
import { api } from "../lib/api";
import { arrowSelect } from "../lib/keys";
import { attempt, store, useStore } from "../lib/store";
import { isAlive, TUNNEL_KEY, type HostDns, type TunnelMode, type TunnelSetup } from "../lib/types";

const MODES: { id: TunnelMode; label: string }[] = [
  { id: "auto", label: "Automatic" },
  { id: "on", label: "On" },
  { id: "off", label: "Off" },
];

const DNS_LABEL: Record<HostDns["state"], string> = {
  ok: "Routed to tunnel",
  missing: "No DNS record",
  elsewhere: "Points elsewhere",
  unknown: "Couldn't check",
};

/** Settings for the one shared cloudflared tunnel: setup checklist, name/domain,
 *  API token (Keychain), and DNS records for every public hostname. */
export function TunnelSettings() {
  const config = useStore((s) => s.config);
  const mode = useStore((s) => s.tunnelMode);
  const running = useStore((s) => isAlive(s.runtime[TUNNEL_KEY]?.status ?? "stopped"));
  const [name, setName] = useState(config.tunnel.name);
  const [domain, setDomain] = useState(config.tunnel.domain);
  const [setup, setSetup] = useState<TunnelSetup | null>(null);
  const [dns, setDns] = useState<HostDns[] | null>(null);
  const [dnsError, setDnsError] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [editingToken, setEditingToken] = useState(false);
  const [busy, setBusy] = useState<string | null>(null); // host or action in progress
  const [confirming, setConfirming] = useState<string | null>(null);

  const dirty = name.trim() !== config.tunnel.name || domain.trim() !== config.tunnel.domain;
  const tunnelName = config.tunnel.name;

  // Which service uses each hostname, for the table.
  const owner = new Map(
    config.projects.flatMap((p) => p.services.flatMap((s) => (s.publicHost ? [[s.publicHost, `${p.name} › ${s.name}`]] : []))),
  );

  const refresh = async () => {
    const s = await attempt(api.tunnelSetup);
    setSetup(s ?? null);
    if (!s?.tokenSaved || !s.tunnelId) {
      setDns(null);
      return;
    }
    setDnsError(null);
    try {
      setDns(await api.dnsStatus());
    } catch (e) {
      setDns(null);
      setDnsError(String(e));
    }
  };

  useEffect(() => {
    void refresh();
  }, [tunnelName]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setConfirming(null);
    await attempt(fn);
    setBusy(null);
    await refresh();
  };

  const saveSettings = async () => {
    const next = await attempt(() => api.saveTunnelSettings({ name: name.trim(), domain: domain.trim() }));
    if (next) store.setConfig(next);
  };

  const saveToken = () =>
    run("token", async () => {
      await api.saveCfToken(token);
      setToken("");
      setEditingToken(false);
    });

  const hostsWithoutDnsCheck = [...owner.keys()];

  return (
    <>
        <p className="muted small lead">
          Serve services at public URLs through one Cloudflare tunnel. It runs only while a public service is running.
        </p>

        <div className="setting">
          <div>
            <div id="t-mode">Run tunnel</div>
            <div className="hint">
              {running ? "Running now. " : "Stopped. "}
              On and Off hold until you switch back or relaunch devdock.
            </div>
          </div>
          <div className="segmented" role="radiogroup" aria-labelledby="t-mode" onKeyDown={arrowSelect}>
            {MODES.map((m) => (
              <button
                key={m.id}
                role="radio"
                aria-checked={mode === m.id}
                tabIndex={mode === m.id ? 0 : -1}
                className={mode === m.id ? "on" : ""}
                onClick={() => void setTunnelMode(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <section className="settings-section">
          <header>
            <h3>Setup</h3>
            {!setup && <span className="muted small">Checking…</span>}
          </header>
          {setup && (
            <ul className="checklist small">
              <Check ok={setup.cloudflared} label="cloudflared installed" fix="brew install cloudflared" />
              <Check ok={setup.loggedIn} label="Logged in to Cloudflare" fix="cloudflared tunnel login" />
              <Check
                ok={!!setup.tunnelId}
                label={setup.tunnelId ? `Tunnel “${tunnelName}” · ${setup.tunnelId.slice(0, 8)}` : `Tunnel “${tunnelName}”`}
                fix={setup.cloudflared && setup.loggedIn ? `cloudflared tunnel create ${tunnelName}` : undefined}
              />
              <Check
                ok={setup.tokenSaved}
                label="API token for DNS"
                fix={setup.tokenSaved ? undefined : "Add one below to create and remove DNS records from here"}
                plain
              />
            </ul>
          )}
        </section>

        <section className="settings-section">
          <header>
            <h3>Tunnel</h3>
          </header>
          <div className="form-grid">
            <label>
              Name
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="devdock" />
            </label>
            <label>
              Domain <span className="muted">for suggested hostnames</span>
              <input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="example.com" />
            </label>
          </div>
          {dirty && (
            <div className="row">
              <span className="spacer" />
              <button onClick={() => { setName(config.tunnel.name); setDomain(config.tunnel.domain); }}>Revert</button>
              <button className="primary" onClick={saveSettings}>
                Save
              </button>
            </div>
          )}
        </section>

        <section className="settings-section">
          <header>
            <h3>Cloudflare API token</h3>
            {setup?.tokenSaved && !editingToken && <span className="dns-ok small">Saved in Keychain</span>}
          </header>
          {setup?.tokenSaved && !editingToken ? (
            <div className="row">
              <span className="spacer" />
              <button onClick={() => setEditingToken(true)}>Replace</button>
              <button className="danger" disabled={busy === "token"} onClick={() => run("token", api.deleteCfToken)}>
                Remove
              </button>
            </div>
          ) : (
            <>
              <p className="muted small">
                Create one at dash.cloudflare.com → My Profile → API Tokens with <b>Zone · Zone · Read</b> and{" "}
                <b>Zone · DNS · Edit</b>. It's stored in the macOS Keychain, never in a file.
              </p>
              <div className="inline-form">
                <input
                  type="password"
                  aria-label="Cloudflare API token"
                  autoComplete="off"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="Paste API token"
                />
                {editingToken && <button onClick={() => setEditingToken(false)}>Cancel</button>}
                <button className="primary" disabled={!token.trim() || busy === "token"} onClick={saveToken}>
                  {busy === "token" ? "Checking…" : "Save token"}
                </button>
              </div>
            </>
          )}
        </section>

        <section className="settings-section">
          <header>
            <h3>Public hostnames</h3>
            {dns && (
              <button className="link small muted" onClick={() => void refresh()}>
                Refresh
              </button>
            )}
          </header>
          {owner.size === 0 && (!dns || dns.length === 0) ? (
            <p className="muted small">
              No public services yet. Edit a project and use “+ Public URL” on a service that has a port.
            </p>
          ) : dns ? (
            <table className="hosts">
              <tbody>
                {dns.map((d) => (
                  <tr key={d.host}>
                    <td className="host">{d.host}</td>
                    <td className="muted">{owner.get(d.host) ?? "Not used by any service"}</td>
                    <td className={`dns-${d.state}`} title={d.detail ?? undefined}>
                      {DNS_LABEL[d.state]}
                    </td>
                    <td className="action">
                      {d.state === "missing" && owner.has(d.host) && (
                        <button disabled={busy === d.host} onClick={() => run(d.host, () => api.dnsCreate(d.host))}>
                          {busy === d.host ? "Creating…" : "Create DNS"}
                        </button>
                      )}
                      {d.state === "ok" &&
                        (confirming === d.host ? (
                          <button className="danger" onClick={() => run(d.host, () => api.dnsRemove(d.host))}>
                            Confirm remove
                          </button>
                        ) : (
                          <button disabled={busy === d.host} onClick={() => setConfirming(d.host)}>
                            {busy === d.host ? "Removing…" : "Remove DNS"}
                          </button>
                        ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <>
              {dnsError && <p className="dns-unknown small">{dnsError}</p>}
              <table className="hosts">
                <tbody>
                  {hostsWithoutDnsCheck.map((h) => (
                    <tr key={h}>
                      <td className="host">{h}</td>
                      <td className="muted">{owner.get(h)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {setup && !setup.tokenSaved && (
                <p className="muted small">
                  Without a token, add DNS by hand:{" "}
                  <code className="mono">cloudflared tunnel route dns {tunnelName} &lt;hostname&gt;</code>
                </p>
              )}
            </>
          )}
        </section>

    </>
  );
}

function Check({ ok, label, fix, plain }: { ok: boolean; label: string; fix?: string; plain?: boolean }) {
  return (
    <li>
      <span className={ok ? "check-ok" : "check-todo"}>{ok ? "✓" : "○"}</span>
      <span>{label}</span>
      {!ok && fix && (plain ? <span className="fix muted">{fix}</span> : <code className="fix mono muted">{fix}</code>)}
    </li>
  );
}
