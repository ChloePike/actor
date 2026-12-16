import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * Closes on Escape and moves focus into the panel when it opens (back to the opener when it closes).
 * Escape and a scrim tap play the exit motion (board Motion: sheet 200ms, dialog 120ms) before `onClose`;
 * a caller that unmounts the panel itself closes it at once.
 */
function useModal(onClose: (() => void) | undefined, exitMs: number) {
  const panel = useRef<HTMLDivElement>(null);
  const [closing, setClosing] = useState(false);
  const close = useRef<(() => void) | undefined>(undefined);
  close.current = onClose
    ? () => {
        if (closing) return;
        setClosing(true);
        setTimeout(onClose, exitMs);
      }
    : undefined;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const el = panel.current;
    if (el && !el.contains(document.activeElement)) (el.querySelector<HTMLElement>("button, [href], input, textarea, select, [tabindex]:not([tabindex='-1'])") ?? el).focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && close.current) { e.stopPropagation(); close.current(); } };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return { panel, closing, requestClose: () => close.current?.() };
}

export function Sheet({ title, label, onClose, children }: { title?: string; label?: string; onClose?: () => void; children: ReactNode }) {
  const { panel, closing, requestClose } = useModal(onClose, 200);
  return (
    <div className={closing ? "sui-overlay sui-overlay--closing" : "sui-overlay"} onClick={requestClose}>
      <div ref={panel} tabIndex={-1} className="sui-sheet" role="dialog" aria-modal="true" aria-label={label ?? title} onClick={(e) => e.stopPropagation()}>
        <div className="sui-sheet__grab" aria-hidden />
        {title ? <div className="sui-sheet__title">{title}</div> : null}
        {children}
      </div>
    </div>
  );
}

export function MenuRow({ children, description, trailing, onClick }: { children: ReactNode; description?: ReactNode; trailing?: ReactNode; onClick?: () => void }) {
  // Without onClick the row only frames its trailing control (a switch is itself a button, and buttons cannot nest).
  if (!onClick) {
    return (
      <div className="sui-menurow">
        <span className="sui-menurow__text">
          <span>{children}</span>
          {description ? <span className="sui-menurow__desc">{description}</span> : null}
        </span>
        {trailing ?? null}
      </div>
    );
  }
  return (
    <button type="button" className="sui-menurow" onClick={onClick}>
      <span className="sui-menurow__text">
        <span>{children}</span>
        {description ? <span className="sui-menurow__desc">{description}</span> : null}
      </span>
      {trailing ?? null}
    </button>
  );
}

export function Dialog({ title, text, children, onClose }: { title: string; text?: ReactNode; children: ReactNode; onClose?: () => void }) {
  const { panel, closing, requestClose } = useModal(onClose, 120);
  return (
    <div className={closing ? "sui-overlay sui-overlay--center sui-overlay--closing" : "sui-overlay sui-overlay--center"} onClick={requestClose}>
      <div ref={panel} tabIndex={-1} className="sui-dialog" role="alertdialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sui-dialog__title">{title}</div>
        {text ? <div className="sui-dialog__text">{text}</div> : null}
        <div className="sui-dialog__actions">{children}</div>
      </div>
    </div>
  );
}
