import { useState } from "react";
import { renderSVG } from "uqr";
import { api } from "../lib/api";
import { attempt, store } from "../lib/store";
import { Icon } from "./Icon";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

/** A public URL: open it, copy it, or show a QR code to open it on a phone. */
export function ShareLink({ url, onStop }: { url: string; onStop?: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await attempt(() => navigator.clipboard.writeText(url));
    setCopied(true);
    store.announce("Link copied");
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <span className="share-link">
      <button className="pill" title={`Open ${url}`} onClick={() => attempt(() => api.openUrl(url))}>
        <span className="pill-text">{url.replace("https://", "")}</span>
        <Icon name="external" size={12} />
      </button>
      <button className="icon-btn" title={copied ? "Copied" : "Copy link"} aria-label="Copy link" onClick={() => void copy()}>
        <Icon name={copied ? "check" : "copy"} size={13} />
      </button>
      <Popover>
        <PopoverTrigger className="icon-btn" title="QR code, to open it on a phone" aria-label="Show QR code">
          <Icon name="qr" size={13} />
        </PopoverTrigger>
        <PopoverContent className="popover qr-popover" side="bottom" align="end" sideOffset={6} aria-label="QR code">
          {/* uqr draws modules only (no text from the URL in the markup); white background so phones can read it in dark mode. */}
          <div className="qr" dangerouslySetInnerHTML={{ __html: renderSVG(url, { border: 2 }) }} />
          <span className="muted small">Scan with a phone camera</span>
        </PopoverContent>
      </Popover>
      {onStop && (
        <button className="icon-btn" title="Stop sharing" aria-label="Stop sharing" onClick={onStop}>
          <Icon name="stop" size={12} />
        </button>
      )}
    </span>
  );
}
