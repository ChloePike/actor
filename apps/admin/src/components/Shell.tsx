import type { StaffArea, StaffInboxCount, StaffRole } from "@app/contracts";
import { staffCan } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Button, SideNav, type IconName } from "@app/ui";
import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useLocation } from "react-router";
import { adminApi } from "../lib/api.ts";
import { signOut, useSession } from "../lib/session.tsx";

type Section =
  | "dashboard" | "inbox" | "accounts" | "characters" | "moderation" | "content" | "drama" | "topics" | "orders" | "subscriptions" | "plans"
  | "pricing" | "payouts" | "boosts" | "tips" | "creators" | "costs" | "oidc" | "system" | "config" | "audit";

/** A section shows when the role holds any of its areas; screens hide the parts of other areas (the API refuses them). */
const SECTIONS: Array<{ key: Section; icon: IconName; label: MessageKey; areas: StaffArea[] }> = [
  { key: "dashboard", icon: "trend", label: "admin.nav.dashboard", areas: ["dashboard"] },
  { key: "inbox", icon: "bell", label: "admin.nav.inbox", areas: ["inbox"] },
  { key: "accounts", icon: "people", label: "admin.nav.accounts", areas: ["accounts"] },
  { key: "characters", icon: "character", label: "admin.nav.characters", areas: ["characters"] },
  { key: "moderation", icon: "shield", label: "admin.nav.moderation", areas: ["moderation"] },
  { key: "content", icon: "images", label: "admin.nav.content", areas: ["moderation"] },
  { key: "drama", icon: "video", label: "admin.nav.drama", areas: ["moderation"] },
  { key: "topics", icon: "trend", label: "admin.nav.topics", areas: ["curation"] },
  { key: "orders", icon: "cash", label: "admin.nav.orders", areas: ["orders"] },
  { key: "subscriptions", icon: "calendar", label: "admin.nav.subscriptions", areas: ["subscriptions"] },
  { key: "plans", icon: "member", label: "admin.nav.plans", areas: ["plans"] },
  { key: "pricing", icon: "points", label: "admin.nav.pricing", areas: ["config", "cuts"] },
  { key: "payouts", icon: "wallet", label: "admin.nav.payouts", areas: ["payouts"] },
  { key: "boosts", icon: "repost", label: "admin.nav.boosts", areas: ["boosts"] },
  { key: "tips", icon: "gift", label: "admin.nav.tips", areas: ["tips"] },
  { key: "creators", icon: "sparkle", label: "admin.nav.creators", areas: ["creators"] },
  { key: "costs", icon: "refresh", label: "admin.nav.costs", areas: ["costs"] },
  { key: "oidc", icon: "lock", label: "admin.nav.oidc", areas: ["oidc"] },
  { key: "system", icon: "help", label: "admin.nav.system", areas: ["system", "config", "announcements", "copy"] },
  { key: "config", icon: "settings", label: "admin.nav.config", areas: ["config"] },
  { key: "audit", icon: "read", label: "admin.nav.audit", areas: ["audit"] },
];

// The documents are pages of the web app, on the site host the API shares.
const SITE = import.meta.env.VITE_API_ORIGIN ?? "";
const LEGAL_DOCS = ["terms", "privacy", "guidelines"] as const;

function LegalLinks() {
  const t = useT();
  return (
    <div className="row" style={{ gap: "4px 10px", flexWrap: "wrap", fontSize: 12 }}>
      {LEGAL_DOCS.map((d) => <a key={d} className="muted" href={`${SITE}/legal/${d}`} target="_blank" rel="noreferrer">{t(`legal.doc.${d}`)}</a>)}
    </div>
  );
}

export function sectionsFor(role: StaffRole): Section[] {
  return SECTIONS.filter((s) => s.areas.some((a) => staffCan(role, a))).map((s) => s.key);
}

export function Shell() {
  const t = useT();
  const { account } = useSession();
  const loc = useLocation();
  const allowed = account ? sectionsFor(account.role) : [];
  const active = (loc.pathname.split("/")[1] ?? "") as Section;
  const unread = useQuery({ queryKey: ["inbox", "unread"], queryFn: () => adminApi<StaffInboxCount>("/inbox/unread"), enabled: !!account, refetchInterval: 60_000 }).data?.unread ?? 0;
  return (
    <div className="adm-shell">
      <SideNav
        title={t("admin.title")}
        items={SECTIONS.filter((s) => allowed.includes(s.key)).map((s) => ({
          key: s.key,
          icon: s.icon,
          label: t(s.label),
          ...(s.key === "inbox" ? { badge: unread, badgeLabel: t("admin.inbox.unread", { n: unread }) } : {}),
        }))}
        active={allowed.includes(active) ? active : null}
        renderLink={(key, props) => <Link to={`/${key}`} {...props} />}
        footer={
          account ? (
            <div className="stack" style={{ gap: 8 }}>
              <div>
                <div className="adm-strong">{account.username ? `@${account.username}` : account.id}</div>
                <div className="muted">{t(`admin.role.${account.role}`)}</div>
              </div>
              <Button size="sm" variant="secondary" onClick={() => void signOut()}>{t("admin.signOut")}</Button>
              <LegalLinks />
            </div>
          ) : null
        }
      />
      <main className="adm-main">
        <Outlet />
      </main>
    </div>
  );
}

export function PageHeader({ title, children }: { title: MessageKey; children?: React.ReactNode }) {
  const t = useT();
  return (
    <header className="adm-header">
      <h1>{t(title)}</h1>
      {children ? <div className="row" style={{ gap: 8 }}>{children}</div> : null}
    </header>
  );
}
