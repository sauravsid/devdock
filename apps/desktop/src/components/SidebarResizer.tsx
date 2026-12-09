import { useState } from "react";

const MIN = 200;
const MAX = 420;
const DEFAULT = 240;
const clamp = (w: number) => Math.round(Math.min(MAX, Math.max(MIN, w)));

/** Drag the sidebar's edge to resize it; double-click resets; arrow keys when focused. */
export function SidebarResizer({ width, onWidth }: { width: number; onWidth: (w: number) => void }) {
  const [dragging, setDragging] = useState(false);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuemin={MIN}
      aria-valuemax={MAX}
      aria-valuenow={width}
      tabIndex={0}
      className={`sidebar-resizer${dragging ? " dragging" : ""}`}
      onPointerDown={(e) => {
        e.preventDefault(); // no text selection while dragging
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
      }}
      onPointerMove={(e) => dragging && onWidth(clamp(e.clientX))}
      onPointerUp={() => setDragging(false)}
      onDoubleClick={() => onWidth(DEFAULT)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") onWidth(clamp(width - 10));
        if (e.key === "ArrowRight") onWidth(clamp(width + 10));
      }}
    />
  );
}
