// Native right-click menus (NSMenu), instead of WebKit's (Look Up, Writing Tools, Speech…).
import { Menu } from "@tauri-apps/api/menu";

export type MenuEntry =
  | { text: string; action: () => void; enabled?: boolean; accelerator?: string }
  | { native: "Copy" | "Paste" | "Cut" | "SelectAll" } // handled by the focused element, like Edit menu items
  | "-";

export async function popupMenu(entries: MenuEntry[]) {
  const menu = await Menu.new({
    items: entries.map((e) =>
      e === "-"
        ? { item: "Separator" as const }
        : "native" in e
          ? { item: e.native }
          : { text: e.text, enabled: e.enabled ?? true, action: e.action, accelerator: e.accelerator },
    ),
  });
  await menu.popup();
}
