import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";

export interface Column<T> {
  key: string;
  header: ReactNode;
  render: (row: T) => ReactNode;
  /** Numbers and amounts are right-aligned */
  align?: "start" | "end";
  width?: number | string;
  /** Marks the header as sortable; the screen sorts and reports the click through `onSort` */
  sortable?: boolean;
}

export interface SortState { key: string; dir: "asc" | "desc" }

const INTERACTIVE = "a, button, input, select, textarea, label, [role=switch]";

export function Table<T>({ columns, rows, rowKey, onRowClick, selected, sort, onSort, empty, label }: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  selected?: string | null;
  sort?: SortState;
  onSort?: (key: string) => void;
  /** Shown as a full-width row when there are no rows */
  empty?: ReactNode;
  label?: string;
}) {
  const click = (row: T) => (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest(INTERACTIVE)) onRowClick?.(row);
  };
  const key = (row: T) => (e: KeyboardEvent) => {
    if (e.key === "Enter" && e.target === e.currentTarget) onRowClick?.(row);
  };
  return (
    <div className="ui-table-wrap">
      <table className="ui-table" aria-label={label}>
        <thead>
          <tr>
            {columns.map((c) => {
              const on = sort?.key === c.key;
              return (
                <th key={c.key} scope="col" className={cx(c.align === "end" && "ui-table__end")} style={c.width ? { width: c.width } : undefined} aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
                  {c.sortable && onSort ? (
                    <button type="button" className={cx("ui-table__sort", on && "ui-table__sort--on")} onClick={() => onSort(c.key)}>
                      {c.header}
                      <Icon name={on ? (sort.dir === "asc" ? "sort-asc" : "sort-desc") : "sort"} size={12} />
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && empty ? (
            <tr className="ui-table__empty">
              <td colSpan={columns.length}>{empty}</td>
            </tr>
          ) : null}
          {rows.map((r) => {
            const k = rowKey(r);
            return (
              <tr
                key={k}
                className={cx(onRowClick && "ui-table__row--link", selected === k && "ui-table__row--on")}
                onClick={onRowClick ? click(r) : undefined}
                onKeyDown={onRowClick ? key(r) : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                aria-selected={onRowClick ? selected === k : undefined}
              >
                {columns.map((c) => (
                  <td key={c.key} className={cx(c.align === "end" && "ui-table__end")}>{c.render(r)}</td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Icon buttons at the end of a row; they show on hover and focus-within, always on touch */
export function RowActions({ children }: { children: ReactNode }) {
  return <span className="ui-rowactions">{children}</span>;
}
