import { useEffect, useRef, type ReactNode } from "react";
import { useT } from "@app/i18n/react";
import { cx } from "./cx.ts";
import { IconButton } from "./Button.tsx";

const FOCUSABLE = "button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])";

/** Escape closes; focus moves into the panel and back to the opener; Tab stays inside. */
function useModal(onClose: (() => void) | undefined) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const el = panel.current;
    if (el && !el.contains(document.activeElement)) (el.querySelector<HTMLElement>("input, textarea, select, [data-autofocus]") ?? el.querySelector<HTMLElement>(FOCUSABLE) ?? el).focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && close.current) {
        e.stopPropagation();
        close.current();
      } else if (e.key === "Tab" && el) {
        const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)];
        const first = items[0];
        const last = items[items.length - 1];
        if (!first || !last) return;
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return panel;
}

/** Centered dialog: `alert` for confirmations (role alertdialog), otherwise a form dialog. Actions go in `footer`. */
export function Modal({ title, text, onClose, footer, alert, wide, children }: { title: string; text?: ReactNode; onClose?: () => void; footer?: ReactNode; alert?: boolean; wide?: boolean; children?: ReactNode }) {
  const panel = useModal(onClose);
  return (
    <div className="ui-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div ref={panel} tabIndex={-1} className={cx("ui-modal", wide && "ui-modal--wide")} role={alert ? "alertdialog" : "dialog"} aria-modal="true" aria-label={title}>
        <div className="ui-modal__head">
          <h2>{title}</h2>
        </div>
        <div className="ui-modal__body">
          {text ? <p className="ui-modal__text">{text}</p> : null}
          {children}
        </div>
        {footer ? <div className="ui-modal__foot">{footer}</div> : null}
      </div>
    </div>
  );
}

/**
 * Side panel for the details of a row. It does not cover the page: `SplitView` makes room for it so the list stays usable.
 * Escape closes it unless a dialog is open above it.
 */
export function Drawer({ title, onClose, footer, children }: { title: string; onClose: () => void; footer?: ReactNode; children: ReactNode }) {
  const t = useT();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(".ui-scrim")) close.current();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  return (
    <aside className="ui-drawer" aria-label={title}>
      <div className="ui-drawer__head">
        <h2>{title}</h2>
        <IconButton icon="close" label={t("common.close")} onClick={onClose} />
      </div>
      <div className="ui-drawer__body">{children}</div>
      {footer ? <div className="ui-drawer__foot">{footer}</div> : null}
    </aside>
  );
}

/** A page body with an optional drawer beside it; below 900px the drawer replaces the page */
export function SplitView({ drawer, children }: { drawer?: ReactNode; children: ReactNode }) {
  return (
    <div className={cx("ui-split", !!drawer && "ui-split--open")}>
      <div className="ui-split__main">{children}</div>
      {drawer ? <div className="ui-split__drawer">{drawer}</div> : null}
    </div>
  );
}
