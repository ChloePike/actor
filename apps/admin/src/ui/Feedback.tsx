import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import type { IconName } from "./icons.ts";

export type Tone = "neutral" | "success" | "warning" | "danger" | "info";

const TONE_ICON: Record<Exclude<Tone, "neutral">, IconName> = { success: "success", warning: "warning", danger: "alert", info: "info" };

/** Status label: semantic colour, and an icon for the tones that need attention so colour is not the only cue */
export function Badge({ tone = "neutral", icon, children }: { tone?: Tone; icon?: IconName | false; children: ReactNode }) {
  const name = icon === false ? null : (icon ?? (tone === "danger" || tone === "warning" ? TONE_ICON[tone] : null));
  return (
    <span className={cx("ui-badge", `ui-badge--${tone}`)}>
      {name ? <Icon name={name} size={12} /> : null}
      {children}
    </span>
  );
}

export function Skeleton({ width = "100%", height = 12, circle }: { width?: number | string; height?: number; circle?: boolean }) {
  return <span className={cx("ui-skel", circle && "ui-skel--circle")} aria-hidden style={{ width: circle ? height : width, height }} />;
}

export function EmptyState({ icon, title, text, children }: { icon?: IconName; title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="ui-empty">
      {icon ? <Icon name={icon} size={24} /> : null}
      <div className="ui-empty__title">{title}</div>
      {text ? <div className="ui-empty__text">{text}</div> : null}
      {children}
    </div>
  );
}

interface ToastItem { id: number; text: string; tone: "success" | "danger" }
const ToastCtx = createContext<(text: string, tone?: ToastItem["tone"]) => void>(() => undefined);

export const useToast = () => useContext(ToastCtx);

/** Short confirmations (copied, saved) in the bottom right; each leaves after 4 seconds */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((text: string, tone: ToastItem["tone"] = "success") => {
    setItems((l) => [...l.slice(-3), { id: Date.now() + Math.random(), text, tone }]);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="ui-toasts" role="status" aria-live="polite">
        {items.map((i) => <Toast key={i.id} item={i} onDone={() => setItems((l) => l.filter((x) => x.id !== i.id))} />)}
      </div>
    </ToastCtx.Provider>
  );
}

function Toast({ item, onDone }: { item: ToastItem; onDone: () => void }) {
  useEffect(() => {
    const id = setTimeout(onDone, 4000);
    return () => clearTimeout(id);
  }, [onDone]);
  return (
    <div className={cx("ui-toast", `ui-toast--${item.tone}`)}>
      <Icon name={item.tone === "success" ? "success" : "alert"} />
      <span>{item.text}</span>
    </div>
  );
}
