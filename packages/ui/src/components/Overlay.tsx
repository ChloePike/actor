import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";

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

// The button clicked last: what a menu without an `anchor` opens next to. (Safari does not focus a clicked button.)
let clicked: Element | null = null;
if (typeof document !== "undefined") document.addEventListener("click", (e) => { if (e.target instanceof Element) clicked = e.target.closest("button, a, [role=button]"); }, true);

/** Where a right click or long press happened, in window coordinates */
export interface MenuPoint { x: number; y: number }

/**
 * A short list of actions or choices: on wide screens a popover next to `anchor` (like x.com's context menu), by
 * default the button just clicked, or at the point of a right click; under 700px the bottom Sheet, which also shows
 * `title`. `align`: which edges of button and popover line up. Closes on Escape, a click outside and resize, next to a
 * button also on scroll.
 */
export function Menu({ anchor, label, title, align = "end", onClose, children }: { anchor?: HTMLElement | MenuPoint | null; label: string; title?: string; align?: "start" | "end"; onClose: () => void; children: ReactNode }) {
  const [opener] = useState(() => clicked);
  const at = anchor ?? (opener?.isConnected ? (opener as HTMLElement) : null);
  const wide = typeof matchMedia === "function" && matchMedia("(min-width: 700px)").matches;
  return createPortal(
    wide && at ? <Popover anchor={at} align={align} label={label} onClose={onClose}>{children}</Popover> : <Sheet title={title} label={label} onClose={onClose}>{children}</Sheet>,
    document.body,
  );
}

function Popover({ anchor, align, label, onClose, children }: { anchor: HTMLElement | MenuPoint; align: "start" | "end"; label: string; onClose: () => void; children: ReactNode }) {
  const { panel } = useModal(onClose, 0);
  const [pos, setPos] = useState<CSSProperties | null>(null);
  useEffect(() => {
    const el = panel.current;
    const h = el?.offsetHeight ?? 0;
    const w = el?.offsetWidth ?? 0;
    if (!(anchor instanceof HTMLElement)) {
      // From the pointer to the right and down, to the other side where the window ends
      const { x, y } = anchor;
      const left = x + w <= innerWidth - 8 ? x : Math.max(8, x - w);
      const down = y + h <= innerHeight - 8;
      setPos({ left, ...(down ? { top: y } : { bottom: Math.max(8, Math.min(innerHeight - y, innerHeight - 8 - h)) }), transformOrigin: `${x - left}px ${down ? "0" : "100%"}` });
      addEventListener("resize", onClose);
      return () => removeEventListener("resize", onClose);
    }
    const r = anchor.getBoundingClientRect();
    // Below the button when it fits, else above it, held by its bottom edge so a row that loads late grows it upwards
    const down = r.bottom + 4 + h <= innerHeight - 8;
    // The other edge for a button near the left of the window
    const left = align === "end" && r.right - w >= 8 ? r.right - w : Math.max(8, Math.min(r.left, innerWidth - 8 - w));
    setPos({ left, ...(down ? { top: r.bottom + 4 } : { bottom: Math.max(8, Math.min(innerHeight - r.top + 4, innerHeight - 8 - h)) }), transformOrigin: `${left === r.left ? "0" : "100%"} ${down ? "0" : "100%"}` });
    const close = (e: Event) => {
      if (!(e.target instanceof Node && el?.contains(e.target))) onClose();
    };
    addEventListener("scroll", close, { capture: true, passive: true });
    addEventListener("resize", close);
    return () => {
      removeEventListener("scroll", close, { capture: true });
      removeEventListener("resize", close);
    };
  }, [anchor]);
  return (
    <div className="sui-popover-scrim" onClick={(e) => (e.stopPropagation(), onClose())} onContextMenu={(e) => (e.preventDefault(), e.stopPropagation(), onClose())}>
      <div ref={panel} tabIndex={-1} className="sui-popover" role="menu" aria-label={label} style={pos ? pos : { visibility: "hidden" }} onClick={(e) => e.stopPropagation()}>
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
