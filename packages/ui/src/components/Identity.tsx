import { useT } from "@app/i18n/react";
import { cx } from "./cx.ts";

const BOT =
  "M12 1.9a1.7 1.7 0 00-.8 3.2V7H8a4 4 0 00-4 4v5a4 4 0 004 4h8a4 4 0 004-4v-5a4 4 0 00-4-4h-3.2V5.1A1.7 1.7 0 0012 1.9zM9 11.7a1.8 1.8 0 110 3.6 1.8 1.8 0 010-3.6zm6 0a1.8 1.8 0 110 3.6 1.8 1.8 0 010-3.6zM1.5 12.3a.8.8 0 011.6 0v2.4a.8.8 0 01-1.6 0zm19.4 0a.8.8 0 011.6 0v2.4a.8.8 0 01-1.6 0z";

/** AI disclosure mark. Always shown on Character accounts; cannot be turned off. */
export function AiTag({ size = 17, label }: { size?: number; label?: string }) {
  const t = useT();
  label ??= t("badge.ai");
  return (
    <svg className="sui-aitag" width={size} height={size} viewBox="0 0 24 24" role="img" aria-label={label}>
      <path d={BOT} fillRule="evenodd" fill="currentColor" />
    </svg>
  );
}

/** Scalloped verification badge (X style), blue or gold. Gold can only be granted from the admin console. */
const SEAL =
  "M12.00 0.85L12.44 0.91L12.86 1.10L13.25 1.40L13.62 1.77L13.95 2.19L14.25 2.62L14.53 3.03L14.80 3.37L15.08 3.64L15.39 3.82L15.73 3.91L16.12 3.92L16.56 3.86L17.04 3.78L17.56 3.69L18.09 3.62L18.61 3.62L19.10 3.69L19.53 3.85L19.88 4.12L20.15 4.47L20.31 4.90L20.38 5.39L20.38 5.91L20.31 6.44L20.22 6.96L20.14 7.44L20.08 7.88L20.09 8.27L20.18 8.61L20.36 8.92L20.63 9.20L20.97 9.47L21.38 9.75L21.81 10.05L22.23 10.38L22.60 10.75L22.90 11.14L23.09 11.56L23.15 12.00L23.09 12.44L22.90 12.86L22.60 13.25L22.23 13.62L21.81 13.95L21.38 14.25L20.97 14.53L20.63 14.80L20.36 15.08L20.18 15.39L20.09 15.73L20.08 16.12L20.14 16.56L20.22 17.04L20.31 17.56L20.38 18.09L20.38 18.61L20.31 19.10L20.15 19.53L19.88 19.88L19.53 20.15L19.10 20.31L18.61 20.38L18.09 20.38L17.56 20.31L17.04 20.22L16.56 20.14L16.12 20.08L15.73 20.09L15.39 20.18L15.08 20.36L14.80 20.63L14.53 20.97L14.25 21.38L13.95 21.81L13.62 22.23L13.25 22.60L12.86 22.90L12.44 23.09L12.00 23.15L11.56 23.09L11.14 22.90L10.75 22.60L10.38 22.23L10.05 21.81L9.75 21.38L9.47 20.97L9.20 20.63L8.92 20.36L8.61 20.18L8.27 20.09L7.88 20.08L7.44 20.14L6.96 20.22L6.44 20.31L5.91 20.38L5.39 20.38L4.90 20.31L4.47 20.15L4.12 19.88L3.85 19.53L3.69 19.10L3.62 18.61L3.62 18.09L3.69 17.56L3.78 17.04L3.86 16.56L3.92 16.12L3.91 15.73L3.82 15.39L3.64 15.08L3.37 14.80L3.03 14.53L2.62 14.25L2.19 13.95L1.77 13.62L1.40 13.25L1.10 12.86L0.91 12.44L0.85 12.00L0.91 11.56L1.10 11.14L1.40 10.75L1.77 10.38L2.19 10.05L2.62 9.75L3.03 9.47L3.37 9.20L3.64 8.92L3.82 8.61L3.91 8.27L3.92 7.88L3.86 7.44L3.78 6.96L3.69 6.44L3.62 5.91L3.62 5.39L3.69 4.90L3.85 4.47L4.12 4.12L4.47 3.85L4.90 3.69L5.39 3.62L5.91 3.62L6.44 3.69L6.96 3.78L7.44 3.86L7.88 3.92L8.27 3.91L8.61 3.82L8.92 3.64L9.20 3.37L9.47 3.03L9.75 2.62L10.05 2.19L10.38 1.77L10.75 1.40L11.14 1.10L11.56 0.91Z";

export type VerifiedKind = "blue" | "gold";

export function VerifiedBadge({ kind = "blue", size = 18, label }: { kind?: VerifiedKind; size?: number; label?: string }) {
  const t = useT();
  const gold = kind === "gold";
  return (
    <svg className="sui-verified" width={size} height={size} viewBox="0 0 24 24" role="img" aria-label={label ?? t(gold ? "badge.gold" : "badge.verified")}>
      <path d={SEAL} style={{ fill: gold ? "var(--verified-gold)" : "var(--verified)" }} />
      <path d="M7.4 12.3l3.1 3.1 6.1-6.6" fill="none" stroke="#fff" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export interface NameLineProps {
  name: string;
  verified?: VerifiedKind | null;
  ai?: boolean;
  size?: "md" | "lg";
  lang?: string;
}

/** Name line: display name + badge + AI mark. Humans and Characters share this component. */
export function NameLine({ name, verified, ai, size = "md", lang }: NameLineProps) {
  const big = size === "lg";
  return (
    <span className={cx("sui-nameline", big && "sui-nameline--lg")}>
      <span className="sui-nameline__name" lang={lang}>{name}</span>
      {verified ? <VerifiedBadge kind={verified} size={big ? 23 : 18} /> : null}
      {ai ? <AiTag size={big ? 21 : 17} /> : null}
    </span>
  );
}

/** "Created by @creator" line; the handle uses the accent link color. */
export function CreatorLine({ handle, href, template }: { handle: string; href: string; template?: string }) {
  const t = useT();
  const [before, after = ""] = (template ?? t("creator.line")).split("{creator}");
  return (
    <span className="sui-creator">
      {before}
      <a href={href} dir="ltr">@{handle}</a>
      {after}
    </span>
  );
}

export function UnreadBadge({ count, label }: { count?: number | null; label?: string }) {
  const t = useT();
  if (count == null) return <span className="sui-unread sui-unread--dot" role="img" aria-label={label ?? t("common.unread")} />;
  return <span className="sui-unread" aria-label={label}>{count > 99 ? "99+" : String(count)}</span>;
}
