import { useT } from "@app/i18n/react";
import type { ReactNode } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";

export function Avatar({ src, name, size = 24 }: { src?: string | null; name?: string; size?: number }) {
  return (
    <span className="ui-avatar" aria-hidden style={{ width: size, height: size, fontSize: Math.round(size * 0.45), backgroundImage: src ? `url("${src}")` : undefined }}>
      {src ? null : (name?.trim()[0] ?? "").toUpperCase()}
    </span>
  );
}

/** Display name with the verification mark and the AI mark; humans and Characters share it */
export function NameLine({ name, verified, ai }: { name: string; verified?: "blue" | "gold" | null; ai?: boolean }) {
  const t = useT();
  return (
    <span className="ui-nameline">
      <span className="ui-nameline__name">{name}</span>
      {verified ? <Icon name="creators" size={14} className={cx("ui-nameline__mark", verified === "gold" && "ui-nameline__mark--gold")} label={t(verified === "gold" ? "badge.gold" : "badge.verified")} /> : null}
      {ai ? <span className="ui-nameline__ai" title={t("badge.ai")}>AI</span> : null}
    </span>
  );
}

/** Points amount with the coin mark */
export function Points({ value, label }: { value: number | string; label?: string }) {
  const t = useT();
  return (
    <span className="ui-points">
      <Icon name="coins" size={13} label={label ?? t("common.points")} />
      <span>{typeof value === "number" ? value.toLocaleString() : value}</span>
    </span>
  );
}

/** Count (or, without one, a dot) for unread and pending items */
export function CountBadge({ count, label }: { count?: number | null; label?: string }) {
  if (count == null) return <span className="ui-count ui-count--dot" role="img" aria-label={label} />;
  return <span className="ui-count" aria-label={label}>{count > 99 ? "99+" : String(count)}</span>;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="ui-kbd">{children}</kbd>;
}
