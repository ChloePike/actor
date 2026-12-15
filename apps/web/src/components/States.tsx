import { useT } from "@app/i18n/react";
import { Button, EmptyState, Skeleton, type IconName } from "@app/ui";
import type { MessageKey } from "@app/i18n";
import { ApiError } from "../lib/api.ts";

/** Standard error view: localized from the API error code. A missing item gets no "check your network" retry. */
export function ErrorView({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const t = useT();
  const title = error instanceof ApiError && error.status < 500 ? t(error.messageKey) : t("common.loadFailed.title");
  const gone = error instanceof ApiError && error.status === 404;
  // Boards HomeError, PostDeleted: centred in the column, no icon
  return (
    <div className="state-fill">
      <EmptyState title={title} text={gone ? undefined : t("common.loadFailed.text")}>
        {onRetry && !gone ? <Button variant="secondary" onClick={onRetry}>{t("common.retry")}</Button> : null}
      </EmptyState>
    </div>
  );
}

export function Empty({ icon, title, text, children }: { icon?: IconName; title: MessageKey; text?: MessageKey; children?: React.ReactNode }) {
  const t = useT();
  return <EmptyState icon={icon} title={t(title)} text={text ? t(text) : undefined}>{children}</EmptyState>;
}

export function RowSkeleton({ lines = 2, avatar = 44 }: { lines?: number; avatar?: number }) {
  return (
    <div className="list-row" aria-hidden>
      <Skeleton circle height={avatar} />
      <div className="grow stack" style={{ gap: 8 }}>
        {Array.from({ length: lines }, (_, i) => (
          <Skeleton key={i} width={i === 0 ? "40%" : "80%"} />
        ))}
      </div>
    </div>
  );
}

export function ListSkeleton({ rows = 6, lines, avatar }: { rows?: number; lines?: number; avatar?: number }) {
  const t = useT();
  return (
    <div role="status" aria-label={t("common.loading")}>
      {Array.from({ length: rows }, (_, i) => (
        <RowSkeleton key={i} lines={lines} avatar={avatar} />
      ))}
    </div>
  );
}

/** Wraps a query result into loading / error / empty / content states. */
/** notFound: shown instead of the generic error when the thing is gone (404) */
export function QueryView<T>({ query, skeleton, empty, notFound, children }: { query: { data?: T; isPending: boolean; error: unknown; refetch: () => unknown }; skeleton: React.ReactNode; empty?: (data: T) => React.ReactNode | null; notFound?: React.ReactNode; children: (data: T) => React.ReactNode }) {
  if (query.isPending) return <>{skeleton}</>;
  if (notFound && query.error instanceof ApiError && query.error.status === 404) return <div className="state-fill">{notFound}</div>;
  if (query.error || query.data === undefined) return <ErrorView error={query.error} onRetry={() => void query.refetch()} />;
  return <>{empty?.(query.data) ?? children(query.data)}</>;
}
