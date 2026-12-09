// Modal sheet built on shadcn's Dialog (Base UI underneath), styled as a macOS sheet:
// focus is trapped inside and returned on close, Escape closes the top layer first
// (e.g. an open popover), and screen readers get a dialog with its title.
import { useRef, type ReactNode } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

type Props = {
  title: ReactNode;
  /** Show the title as the sheet's heading; false keeps it for screen readers only. */
  showTitle?: boolean;
  onClose: () => void;
  /** Called instead of closing on Escape, e.g. to ask about unsaved changes. */
  onEscape?: () => void;
  className?: string;
  head?: ReactNode; // extra controls in the header row (tabs, close button)
  children: ReactNode;
};

export function Sheet({ title, showTitle = true, onClose, onEscape, className = "", head, children }: Props) {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <Dialog
      open
      // Native sheets don't close on a click outside; that would also lose edits.
      disablePointerDismissal
      onOpenChange={(open, details) => {
        if (open) return;
        if (onEscape && details.reason === "escape-key") {
          details.cancel();
          onEscape();
          return;
        }
        onClose();
      }}
    >
      <DialogContent
        ref={popup}
        showCloseButton={false}
        className={`sheet ${className}`}
        // Like a native sheet, start in the first text field rather than on a header button.
        initialFocus={() => popup.current?.querySelector<HTMLElement>(".sheet-body input:not([type=checkbox]), .sheet-body textarea") ?? true}
      >
        <header className="sheet-head">
          <DialogTitle className={showTitle ? "sheet-title" : "sr-only"}>{title}</DialogTitle>
          {head}
        </header>
        {children}
      </DialogContent>
    </Dialog>
  );
}
