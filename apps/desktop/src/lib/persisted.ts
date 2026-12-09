// Small UI preferences (collapsed projects etc.) that don't belong in projects.json.
import { useState } from "react";

export function usePersisted<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(`devdock.${key}`);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  const set = (next: T) => {
    setValue(next);
    localStorage.setItem(`devdock.${key}`, JSON.stringify(next));
  };
  return [value, set] as const;
}
