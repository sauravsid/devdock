import { useEffect, useState } from "react";
import { api } from "../lib/api";

/** The .env files the dev server loads on its own, by key. Keys also set in
 *  devdock's env are struck through: the process env wins in Vite, Next and dotenv. */
export function DotenvKeys({ dir, envText }: { dir: string; envText: string }) {
  const [files, setFiles] = useState<{ file: string; keys: string[] }[]>([]);
  useEffect(() => {
    let live = true;
    api.readDotenv(dir).then((f) => live && setFiles(f), () => live && setFiles([]));
    return () => {
      live = false;
    };
  }, [dir]);
  if (!files.length) return null;
  const ours = new Set(envText.split("\n").map((l) => l.split("=")[0].trim()));
  return (
    <div className="dotenv">
      {files.map((f) => (
        <div key={f.file}>
          <code>{f.file}</code>{" "}
          {f.keys.length ? (
            f.keys.map((k) => (
              <span key={k} className={`dotenv-key mono${ours.has(k) ? " overridden" : ""}`} title={ours.has(k) ? "devdock's value wins" : undefined}>
                {k}
              </span>
            ))
          ) : (
            <span className="hint">empty</span>
          )}
        </div>
      ))}
      <span className="hint">Read by the app itself. Struck-through keys are overridden by the values above.</span>
    </div>
  );
}
