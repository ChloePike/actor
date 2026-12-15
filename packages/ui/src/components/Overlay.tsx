import { useEffect, type ReactNode } from "react";

export function Sheet({ title, label, onClose, children }: { title?: string; label?: string; onClose?: () => void; children: ReactNode }) {
  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="sui-overlay" onClick={onClose}>
      <div className="sui-sheet" role="dialog" aria-label={label ?? title} onClick={(e) => e.stopPropagation()}>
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
  return (
    <div className="sui-overlay sui-overlay--center" onClick={onClose}>
      <div className="sui-dialog" role="alertdialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sui-dialog__title">{title}</div>
        {text ? <div className="sui-dialog__text">{text}</div> : null}
        <div className="sui-dialog__actions">{children}</div>
      </div>
    </div>
  );
}
