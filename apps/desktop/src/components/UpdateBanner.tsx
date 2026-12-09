/// <reference types="vite/client" />
// "devdock X is available": checks GitHub releases on launch and every few hours (the app stays open for days).
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useEffect, useState } from "react";
import { store, useStore } from "../lib/store";
import { isAlive } from "../lib/types";
import { Icon } from "./Icon";

const EVERY = 6 * 60 * 60 * 1000;

export function UpdateBanner() {
  const [update, setUpdate] = useState<Update | null>(null);
  const [installing, setInstalling] = useState(false);
  const running = useStore((s) => Object.values(s.runtime).some((r) => isAlive(r.status)));

  useEffect(() => {
    if (import.meta.env.DEV) return; // a dev build would offer to replace itself with the release
    const look = () => check().then((u) => u && setUpdate(u), () => {}); // offline: try again next time
    look();
    const t = setInterval(look, EVERY);
    return () => clearInterval(t);
  }, []);

  if (!update) return null;

  const install = async () => {
    setInstalling(true);
    try {
      await update.downloadAndInstall();
      await relaunch(); // quitting stops running services, like ⌘Q
    } catch (e) {
      setInstalling(false);
      store.setError(`Couldn't install the update: ${e}`);
    }
  };

  return (
    <div className="banner update-banner" role="status">
      <span>
        devdock {update.version} is available.{running && " Relaunching stops your running services."}
      </span>
      <button className="primary" disabled={installing} onClick={install}>
        {installing ? "Installing…" : "Update and Relaunch"}
      </button>
      <button className="icon-btn" aria-label="Remind me later" title="Later" onClick={() => setUpdate(null)}>
        <Icon name="close" size={12} />
      </button>
    </div>
  );
}
