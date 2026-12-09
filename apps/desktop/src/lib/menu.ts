// Native right-click menus (NSMenu), instead of WebKit's (Look Up, Writing Tools, Speech…).
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { Menu } from "@tauri-apps/api/menu";

export type MenuEntry =
  | { text: string; action: () => void; enabled?: boolean; accelerator?: string }
  | { native: "Copy" | "Paste" | "Cut" | "SelectAll" } // handled by the focused element, like Edit menu items
  | "-";

/** Shift+F10 or the Menu key: the keyboard's right-click. */
export const isMenuKey = (e: { key: string; shiftKey: boolean }) => e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");

/** `anchor`: open under this element (keyboard) instead of at the mouse. */
export async function popupMenu(entries: MenuEntry[], anchor?: Element) {
  const menu = await Menu.new({
    items: entries.map((e) =>
      e === "-"
        ? { item: "Separator" as const }
        : "native" in e
          ? { item: e.native }
          : { text: e.text, enabled: e.enabled ?? true, action: e.action, accelerator: e.accelerator },
    ),
  });
  const r = anchor?.getBoundingClientRect();
  await menu.popup(r ? new LogicalPosition(r.left, r.bottom) : undefined);
}
