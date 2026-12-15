import type { ReactNode } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import { UnreadBadge } from "./Identity.tsx";
import type { IconName } from "../icons.ts";

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  align?: "start" | "end";
}

/** Data table for the admin console. Rows are clickable when onRowClick is set; the selected row is highlighted. */
export function DataTable<T>({ columns, rows, rowKey, onRowClick, selected }: { columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string; onRowClick?: (row: T) => void; selected?: string | null }) {
  return (
    <div className="sui-table-wrap">
      <table className="sui-table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={cx(c.align === "end" && "sui-table__end")}>{c.header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const k = rowKey(r);
            return (
              <tr
                key={k}
                className={cx(onRowClick && "sui-table__row--link", selected === k && "sui-table__row--on")}
                onClick={onRowClick ? () => onRowClick(r) : undefined}
                onKeyDown={onRowClick ? (e) => { if (e.key === "Enter") onRowClick(r); } : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                aria-selected={onRowClick ? selected === k : undefined}
              >
                {columns.map((c) => (
                  <td key={c.key} className={cx(c.align === "end" && "sui-table__end")}>{c.render(r)}</td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Status label. `strong` inverts it for states that need attention (suspended, removed, disabled). */
export function Tag({ children, strong }: { children: ReactNode; strong?: boolean }) {
  return <span className={cx("sui-tag", strong && "sui-tag--strong")}>{children}</span>;
}

export interface SideNavItem<K extends string> {
  key: K;
  label: string;
  icon: IconName;
  /** Unread count shown after the label */
  badge?: number;
  badgeLabel?: string;
}

/** Vertical navigation for desktop consoles. Links are rendered by the app so this package stays router-agnostic. */
export function SideNav<K extends string>({ title, items, active, renderLink, footer }: {
  title: string;
  items: SideNavItem<K>[];
  active: K | null;
  renderLink: (key: K, props: { className: string; "aria-current"?: "page"; children: ReactNode }) => ReactNode;
  footer?: ReactNode;
}) {
  return (
    <nav className="sui-sidenav" aria-label={title}>
      <div className="sui-sidenav__title">{title}</div>
      {items.map((it) => (
        <span key={it.key} style={{ display: "contents" }}>
          {renderLink(it.key, {
            className: "sui-sidenav__item",
            "aria-current": it.key === active ? "page" : undefined,
            children: (
              <>
                <Icon name={it.icon} size={20} strong={it.key === active} />
                <span>{it.label}</span>
                {it.badge ? <UnreadBadge count={it.badge} label={it.badgeLabel} /> : null}
              </>
            ),
          })}
        </span>
      ))}
      {footer ? <div className="sui-sidenav__footer">{footer}</div> : null}
    </nav>
  );
}
