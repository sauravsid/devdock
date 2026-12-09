import type { KeyboardEvent } from "react";

/** Arrow keys in a radiogroup or tablist: focus and pick the next option, like native radios.
 *  Give the checked option tabIndex 0 and the rest -1 so the group is one Tab stop. */
export function arrowSelect(e: KeyboardEvent<HTMLElement>) {
  const step = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[e.key];
  if (!step) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"], [role="tab"]')];
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const next = items[(i + step + items.length) % items.length];
  next.focus();
  next.click();
}
