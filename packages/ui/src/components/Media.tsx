import { useState, type ReactNode } from "react";
import { cx } from "./cx.ts";
import { useT } from "@app/i18n/react";
import { Icon } from "./Icon.tsx";

/** NSFW mask: blur + scrim + label. The NSFW flag is set by the publisher. */
export function NsfwMask({ children, revealed, onReveal, label }: { children: ReactNode; revealed?: boolean; onReveal?: () => void; label?: string }) {
  const t = useT();
  label ??= t("nsfw.reveal");
  const [open, setOpen] = useState(!!revealed);
  const isOpen = revealed ?? open;
  return (
    <div className={cx("sui-nsfw", isOpen && "sui-nsfw--open")}>
      <div className="sui-nsfw__content" aria-hidden={isOpen ? undefined : true}>{children}</div>
      {isOpen ? null : (
        <button type="button" className="sui-nsfw__cover" aria-label={label} onClick={() => { setOpen(true); onReveal?.(); }}>
          <Icon name="eye-off" size={22} />
          <span lang="en">NSFW</span>
        </button>
      )}
    </div>
  );
}

export function Skeleton({ width = "100%", height = 12, circle }: { width?: number | string; height?: number; circle?: boolean }) {
  return <span className={cx("sui-skel", circle && "sui-skel--circle")} aria-hidden style={{ width: circle ? height : width, height }} />;
}

export function EmptyState({ icon, title, text, children }: { icon?: Parameters<typeof Icon>[0]["name"]; title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="sui-empty">
      {icon ? <Icon name={icon} size={32} /> : null}
      <div className="sui-empty__title">{title}</div>
      {text ? <div className="sui-empty__text">{text}</div> : null}
      {children}
    </div>
  );
}

/** Points: coin icon + amount. */
export function Points({ value, sign, size = 16, label }: { value: number | string; sign?: "+" | "−"; size?: number; label?: string }) {
  const t = useT();
  label ??= t("common.points");
  const v = typeof value === "number" ? value.toLocaleString() : value;
  return (
    <span className="sui-points">
      <Icon name="points" size={size} label={label} />
      <span>{sign ?? ""}{v}</span>
    </span>
  );
}

/** Story progress: one segment per story; earlier ones full, the current one filled to `progress` (0-1). */
export function StoryProgress({ total, index, progress }: { total: number; index: number; progress: number }) {
  return (
    <div className="sui-storybar" aria-hidden>
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className="sui-storybar__seg">
          <span style={{ width: `${i < index ? 100 : i === index ? Math.min(1, progress) * 100 : 0}%` }} />
        </span>
      ))}
    </div>
  );
}
