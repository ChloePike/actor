import { useEffect } from "react";

/** Esc closes a side panel (sheets and dialogs handle Esc themselves). */
export function useEscape(onClose: () => void): void {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(".sui-overlay")) onClose();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [onClose]);
}
