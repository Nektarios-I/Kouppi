"use client";

import type { ReactNode } from "react";
import { useOverlayDialog } from "./useOverlayDialog";

/** The dark layer around a window: keeps the focus inside, closes with Escape, and has a name for screen readers. */
export default function ModalOverlay({
  label,
  onClose,
  className = "z-50",
  children,
}: {
  label: string;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  const { panelRef } = useOverlayDialog(true, onClose);
  return (
    <div ref={panelRef} role="dialog" aria-modal="true" aria-label={label} className={`modal-overlay ${className}`}>
      {children}
    </div>
  );
}
