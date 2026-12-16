import type { KeyboardEvent, ReactNode } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import type { IconName } from "./icons.ts";

/** One row for search, filters and actions; `ToolbarSpacer` pushes what follows to the far end */
export function Toolbar({ children, label }: { children: ReactNode; label?: string }) {
  return <div className="ui-toolbar" role={label ? "group" : undefined} aria-label={label}>{children}</div>;
}

export function ToolbarSpacer() {
  return <span className="ui-toolbar__spacer" />;
}

export function Card({ title, actions, children, flush }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean }) {
  return (
    <section className="ui-card">
      {title || actions ? (
        <header className="ui-card__head">
          <h2>{title}</h2>
          {actions}
        </header>
      ) : null}
      <div className={cx("ui-card__body", flush && "ui-card__body--flush")}>{children}</div>
    </section>
  );
}

/** One dashboard figure: label, value, and an optional note or delta line */
export function StatCard({ label, value, note, icon }: { label: string; value: ReactNode; note?: ReactNode; icon?: IconName }) {
  return (
    <div className="ui-stat">
      <div className="ui-stat__label">
        {icon ? <Icon name={icon} size={14} /> : null}
        {label}
      </div>
      <div className="ui-stat__value">{value}</div>
      {note ? <div className="ui-stat__note">{note}</div> : null}
    </div>
  );
}

export interface TabItem<K extends string> { key: K; label: string; icon?: IconName }

/** Underlined tabs; arrow keys move between them. For links use `tabProps` on the router's link instead. */
export function Tabs<K extends string>({ items, value, onChange, label }: { items: TabItem<K>[]; value: K; onChange: (k: K) => void; label?: string }) {
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = items.findIndex((x) => x.key === value);
    const next = (i + step + items.length) % items.length;
    onChange(items[next]!.key);
    (e.currentTarget.children[next] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className="ui-tabs" role="tablist" aria-label={label} onKeyDown={onKey}>
      {items.map((it) => (
        <button key={it.key} type="button" role="tab" aria-selected={it.key === value} tabIndex={it.key === value ? 0 : -1} className={cx("ui-tab", it.key === value && "ui-tab--on")} onClick={() => onChange(it.key)}>
          {it.icon ? <Icon name={it.icon} /> : null}
          {it.label}
        </button>
      ))}
    </div>
  );
}

/** Class and aria attributes that make a router link look like a tab */
export const tabProps = (on: boolean) => ({ className: cx("ui-tab", on && "ui-tab--on"), "aria-current": on ? ("page" as const) : undefined });

/** One choice out of a few, as joined buttons (Today / 7 days / 30 days) */
export function SegmentedControl<K extends string>({ items, value, onChange, label }: { items: Array<{ key: K; label: ReactNode }>; value: K | null; onChange: (k: K) => void; label?: string }) {
  return (
    <div className="ui-seg" role="group" aria-label={label}>
      {items.map((it) => (
        <button key={it.key} type="button" aria-pressed={it.key === value} className={cx("ui-seg__item", it.key === value && "ui-seg__item--on")} onClick={() => onChange(it.key)}>
          {it.label}
        </button>
      ))}
    </div>
  );
}

/** A small toggle for one filter or a member of a set (scopes, tokens); removable ones show a cross */
export function Chip({ selected, removable, className, type = "button", children, ...rest }: { selected?: boolean; removable?: boolean; children: ReactNode } & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children">) {
  return (
    <button type={type} aria-pressed={!!selected} className={cx("ui-chip", selected && "ui-chip--on", className)} {...rest}>
      {selected && !removable ? <Icon name="check" size={12} /> : null}
      {children}
      {removable ? <Icon name="close" size={12} /> : null}
    </button>
  );
}

/** "Load more" under a cursor-paginated list */
export function LoadMore({ label, loading, onClick }: { label: string; loading?: boolean; onClick: () => void }) {
  return (
    <div className="ui-more">
      <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" disabled={loading} aria-busy={loading || undefined} onClick={onClick}>
        {loading ? <Icon name="loader" className="ui-spin" /> : <Icon name="chevron-down" />}
        {label}
      </button>
    </div>
  );
}
