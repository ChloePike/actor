import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import { UnreadBadge } from "./Identity.tsx";
import type { IconName } from "../icons.ts";

export function Tabs({ items, active = 0, onChange }: { items: string[]; active?: number; onChange?: (i: number) => void }) {
  // Arrow keys move between tabs (WAI-ARIA tabs pattern); only the active tab is in the tab order.
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step || !onChange) return;
    e.preventDefault();
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const next = (active + (rtl ? -step : step) + items.length) % items.length;
    onChange(next);
    (e.currentTarget.children[next] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className="sui-tabs" role="tablist" onKeyDown={onKey} style={{ "--i": active, "--n": items.length } as React.CSSProperties}>
      {items.map((it, i) => {
        const on = i === active;
        return (
          <button key={it} type="button" role="tab" aria-selected={on} tabIndex={on ? 0 : -1} className={cx("sui-tab", on && "sui-tab--on")} onClick={() => onChange?.(i)}>
            {it}
          </button>
        );
      })}
      {/* Board Motion "tabs": one underline that slides to the chosen tab; last child so arrow-key focus by index still works */}
      {active >= 0 && active < items.length ? <span className="sui-tabs__bar" aria-hidden /> : null}
    </div>
  );
}

export type BottomNavKey = "home" | "drama" | "compose" | "messages" | "profile";
const NAV: Array<[BottomNavKey, IconName, MessageKey]> = [
  ["home", "home", "nav.home"],
  ["drama", "shorts", "nav.drama"],
  ["compose", "compose", "nav.compose"],
  ["messages", "message", "nav.messages"],
  ["profile", "profile", "nav.profile"],
];

export interface BottomNavProps {
  active?: BottomNavKey | null;
  unread?: boolean;
  /** Link renderer injected by the app so this package stays router-agnostic */
  renderLink: (key: BottomNavKey, props: { className?: string; "aria-label": string; "aria-current"?: "page"; children: React.ReactNode }) => React.ReactNode;
}

export function BottomNav({ active, unread, renderLink }: BottomNavProps) {
  const t = useT();
  return (
    <nav className="sui-nav">
      {NAV.map(([key, icon, labelKey]) => {
        const label = t(labelKey);
        const on = key === active;
        return (
          <span key={key} style={{ display: "contents" }}>
            {renderLink(key, {
              className: key === "compose" ? "sui-nav__compose" : undefined,
              "aria-label": label,
              "aria-current": on ? "page" : undefined,
              children: (
                <>
                  <Icon name={icon} size={key === "compose" ? 26 : 24} strong={on} />
                  {key === "messages" && unread ? <UnreadBadge /> : null}
                </>
              ),
            })}
          </span>
        );
      })}
    </nav>
  );
}
