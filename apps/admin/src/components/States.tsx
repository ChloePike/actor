import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Button, EmptyState, Skeleton, type IconName } from "@app/ui";
import type { ReactNode } from "react";
import { ApiError } from "../lib/api.ts";

export function ErrorView({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const t = useT();
  const title = error instanceof ApiError ? t(error.messageKey) : t("common.error.title");
  return (
    <EmptyState icon="failed" title={title} text={t("common.error.text")}>
      {onRetry ? <Button variant="secondary" onClick={onRetry}>{t("common.retry")}</Button> : null}
    </EmptyState>
  );
}

export function Empty({ icon, title, text }: { icon?: IconName; title: MessageKey; text?: MessageKey }) {
  const t = useT();
  return <EmptyState icon={icon} title={t(title)} text={text ? t(text) : undefined} />;
}

/** Inline error under a form or action row, localized from the API error code; `overrides` gives a screen-specific message per code. */
export function ErrorLine({ error, overrides }: { error: unknown; overrides?: Partial<Record<string, MessageKey>> }) {
  const t = useT();
  if (!error) return null;
  const key = error instanceof ApiError ? (overrides?.[error.code] ?? error.messageKey) : "common.error.title";
  return <div role="alert" className="adm-error">{t(key)}</div>;
}

/** Board SkAdminTable: an empty header row, then rows of bars in the table's column widths */
const CELL_WIDTHS = ["70%", "60%", "50%", "50%", "40%", "60%"];
function SkeletonRows({ rows, cols }: { rows: number; cols: number }) {
  const template = ["1.2fr", "1.6fr", ...Array.from({ length: Math.max(0, cols - 2) }, () => "0.8fr")].slice(0, cols).join(" ");
  return (
    <>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="adm-skel-row" style={{ gridTemplateColumns: template }} aria-hidden>
          {Array.from({ length: cols }, (_, c) => <span key={c}><Skeleton width={CELL_WIDTHS[c % CELL_WIDTHS.length]} height={12} /></span>)}
        </div>
      ))}
    </>
  );
}

export function TableSkeleton({ rows = 8, cols = 6 }: { rows?: number; cols?: number }) {
  const t = useT();
  return (
    <div role="status" aria-label={t("common.loading")}>
      <div className="adm-skel-head" aria-hidden />
      <SkeletonRows rows={rows} cols={cols} />
    </div>
  );
}

export function PanelSkeleton() {
  const t = useT();
  return (
    <div role="status" aria-label={t("common.loading")} className="stack adm-pad" style={{ gap: 14 }}>
      <Skeleton width="50%" height={20} />
      {Array.from({ length: 7 }, (_, i) => <Skeleton key={i} width={i % 2 ? "70%" : "90%"} />)}
    </div>
  );
}

/** Board SkAdminDash: stat cards, a column chart beside a list, then a titled table */
export function DashSkeleton({ stats = 5 }: { stats?: number }) {
  const t = useT();
  const pairs: [number, number][] = [[90, 70], [110, 60], [80, 80], [120, 64]];
  return (
    <div role="status" aria-label={t("common.loading")}>
      <div className="adm-stats" aria-hidden>
        {Array.from({ length: stats }, (_, i) => (
          <div key={i} className="adm-stat adm-skel-stat">
            <Skeleton width="40%" height={10} />
            <Skeleton width="60%" height={16} />
          </div>
        ))}
      </div>
      <div className="adm-skel-split" aria-hidden>
        <div>
          <div className="adm-skel-title"><Skeleton width={60} height={16} /></div>
          <div className="adm-bars" style={{ paddingTop: 0 }}>
            <div className="adm-bars__plot">
              {[55, 70, 62, 85, 74, 80, 90].map((h, i) => <div key={i} className="adm-bars__col"><div className="adm-bars__bar adm-skel-bar" style={{ height: `${h}%` }} /></div>)}
            </div>
          </div>
        </div>
        <div>
          <div className="adm-skel-title"><Skeleton width={80} height={16} /></div>
          {pairs.map(([a, b], i) => <div key={i} className="adm-skel-pair"><Skeleton width={a} height={12} /><Skeleton width={b} height={12} /></div>)}
        </div>
      </div>
      <div className="adm-skel-title" style={{ paddingBottom: 12 }} aria-hidden><Skeleton width={120} height={16} /></div>
      <SkeletonRows rows={3} cols={6} />
    </div>
  );
}

interface Loadable<T> { data?: T; isPending: boolean; error: unknown; refetch: () => unknown }

/** Loading, error, empty and content states for a single query. */
export function QueryView<T>({ query, skeleton, isEmpty, empty, children }: { query: Loadable<T>; skeleton: ReactNode; isEmpty?: (d: T) => boolean; empty?: ReactNode; children: (d: T) => ReactNode }) {
  if (query.isPending) return <>{skeleton}</>;
  if (query.error || query.data === undefined) return <ErrorView error={query.error} onRetry={() => void query.refetch()} />;
  if (isEmpty?.(query.data)) return <>{empty}</>;
  return <>{children(query.data)}</>;
}

interface PagedLoadable<T> { items?: T[]; isPending: boolean; error: unknown; refetch: () => unknown; hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown }

/** Same states for a cursor-paginated list, plus "load more". */
export function PagedView<T>({ query, skeleton, empty, children }: { query: PagedLoadable<T>; skeleton: ReactNode; empty: ReactNode; children: (items: T[]) => ReactNode }) {
  const t = useT();
  if (query.isPending) return <>{skeleton}</>;
  if (query.error && !query.items?.length) return <ErrorView error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.items?.length) return <>{empty}</>;
  return (
    <>
      {children(query.items)}
      {query.hasNextPage ? (
        <div className="adm-more">
          <Button variant="secondary" size="sm" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{t("admin.loadMore")}</Button>
        </div>
      ) : null}
    </>
  );
}
