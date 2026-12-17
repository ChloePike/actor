import { useT } from "@app/i18n/react";
import { Button, EmptyState, Skeleton, type IconName } from "@app/ui";
import type { MessageKey } from "@app/i18n";
import { Fragment, useRef, type FragmentInstance } from "react";
import { ApiError, refused } from "../lib/api.ts";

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

/** Boards Sk*: name and line bars whose widths vary from row to row, 12px then 10px high */
const ROW_WIDTHS: [string, string][] = [["40%", "65%"], ["30%", "55%"], ["45%", "75%"], ["35%", "60%"], ["40%", "50%"], ["28%", "70%"], ["42%", "58%"]];

export function RowSkeleton({ lines = 2, avatar = 44, index = 0, button, rank }: { lines?: number; avatar?: number; index?: number; button?: boolean; rank?: boolean }) {
  const [a, b] = ROW_WIDTHS[index % ROW_WIDTHS.length]!;
  return (
    <div className="list-row list-row--skel" aria-hidden>
      {rank ? <span style={{ width: 20 }} /> : null}
      {avatar ? <Skeleton circle height={avatar} /> : null}
      <div className="grow stack" style={{ gap: 10 }}>
        {Array.from({ length: lines }, (_, i) => (
          <Skeleton key={i} width={i === 0 ? a : i === 1 ? b : "50%"} height={i === 0 ? 12 : 10} />
        ))}
      </div>
      {button ? <span className="rail-skel__btn" /> : null}
    </div>
  );
}

/** button: a follow-button pill at the end of each row (boards SkFollows, SkSearch); rank: room for a rank number (SkTrending) */
export function ListSkeleton({ rows = 6, lines, avatar, button, rank }: { rows?: number; lines?: number; avatar?: number; button?: boolean; rank?: boolean }) {
  const t = useT();
  return (
    <div role="status" aria-label={t("common.loading")}>
      {Array.from({ length: rows }, (_, i) => (
        <RowSkeleton key={i} index={i} lines={lines} avatar={avatar} button={button} rank={rank} />
      ))}
    </div>
  );
}

/** Board Motion "skeleton": what replaces a skeleton fades in over 200ms. Observing is how a fragment hands out its elements. */
const fader = { observe: (el: Element) => void el.animate([{ opacity: 0 }, { opacity: 1 }], 200), unobserve() {} } as unknown as IntersectionObserver;
const fadeIn = (f: FragmentInstance | null) => {
  f?.observeUsing(fader);
  f?.unobserveUsing(fader);
};
/** The ref of the fragment holding what a skeleton gives way to; content that was there at once does not fade */
export function useFadeIn(pending: boolean) {
  const waited = useRef(false);
  if (pending) waited.current = true;
  return waited.current ? fadeIn : undefined;
}

/** Wraps a query result into loading / error / empty / content states. */
/** notFound: shown instead of the generic error when the thing is gone (404) */
export function QueryView<T>({ query, skeleton, empty, notFound, children }: { query: { data?: T; isPending: boolean; error: unknown; refetch: () => unknown }; skeleton: React.ReactNode; empty?: (data: T) => React.ReactNode | null; notFound?: React.ReactNode; children: (data: T) => React.ReactNode }) {
  const fade = useFadeIn(query.isPending);
  if (query.isPending) return <>{skeleton}</>;
  if (notFound && query.error instanceof ApiError && query.error.status === 404) return <div className="state-fill">{notFound}</div>;
  // A refresh that failed keeps what is on screen, unless the server now refuses it
  if (query.data === undefined || refused(query.error)) return <ErrorView error={query.error} onRetry={() => void query.refetch()} />;
  return <Fragment ref={fade}>{empty?.(query.data) ?? children(query.data)}</Fragment>;
}

/** Board SkNotif: avatar, a line and a time, a thumbnail on every other row */
export function NotificationSkeleton() {
  const t = useT();
  const widths = ["80%", "60%", "70%", "50%", "75%", "65%", "55%"];
  return (
    <div role="status" aria-label={t("common.loading")}>
      {widths.map((w, i) => (
        <div key={i} className="notif-skel" aria-hidden>
          <Skeleton circle height={40} />
          <span className="grow stack" style={{ gap: 10 }}><Skeleton width={w} height={12} /><Skeleton width="20%" height={10} /></span>
          {i % 2 === 0 ? <span className="notif-skel__thumb" /> : null}
        </div>
      ))}
    </div>
  );
}
