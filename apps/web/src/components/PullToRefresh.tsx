import { useT } from "@app/i18n/react";
import { useEffect, useRef, useState, type ReactNode } from "react";

const HOLD = 44;
const TRIGGER = 64;

/**
 * Board Motion "pull to refresh" (touch only): at the top of the page the content follows the finger down, a spinner
 * turns while onRefresh runs, and the content returns in 200ms.
 */
export function PullToRefresh({ onRefresh, children }: { onRefresh: () => Promise<unknown>; children: ReactNode }) {
  const t = useT();
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  const start = useRef<number | null>(null);
  const live = useRef({ pull: 0, busy: false, onRefresh });
  live.current = { pull, busy, onRefresh };

  useEffect(() => {
    const down = (e: TouchEvent) => {
      start.current = window.scrollY <= 0 && !live.current.busy && e.touches.length === 1 ? e.touches[0]!.clientY : null;
    };
    const move = (e: TouchEvent) => {
      if (start.current === null) return;
      const dy = e.touches[0]!.clientY - start.current;
      if (dy <= 0 || window.scrollY > 0) return setPull(0);
      // Resistance: the content moves at half the finger's speed, up to 96px
      setPull(Math.min(96, dy / 2));
    };
    const up = () => {
      if (start.current === null) return;
      start.current = null;
      if (live.current.pull < TRIGGER) return setPull(0);
      setBusy(true);
      setPull(HOLD);
      void live.current.onRefresh().finally(() => {
        setBusy(false);
        setPull(0);
      });
    };
    window.addEventListener("touchstart", down, { passive: true });
    window.addEventListener("touchmove", move, { passive: true });
    window.addEventListener("touchend", up);
    window.addEventListener("touchcancel", up);
    return () => {
      window.removeEventListener("touchstart", down);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", up);
      window.removeEventListener("touchcancel", up);
    };
  }, []);

  const moving = start.current !== null;
  return (
    <div className="ptr">
      {pull || busy ? (
        <span className="ptr__spinner" role={busy ? "status" : undefined} aria-label={busy ? t("common.refreshing") : undefined} style={{ opacity: Math.min(1, pull / TRIGGER) }}>
          <i style={busy ? undefined : { transform: `rotate(${pull * 4}deg)`, animation: "none" }} />
        </span>
      ) : null}
      <div className="ptr__content" style={{ transform: pull ? `translateY(${pull}px)` : undefined, transition: moving ? "none" : "transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)" }}>
        {children}
      </div>
    </div>
  );
}
