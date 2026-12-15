import type { StaffRole } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Button, SideNav, type IconName } from "@app/ui";
import { Link, Outlet, useLocation } from "react-router";
import { signOut, useSession } from "../lib/session.tsx";

type Section =
  | "dashboard" | "accounts" | "characters" | "moderation" | "content" | "drama" | "topics" | "orders" | "subscriptions" | "plans" | "pricing"
  | "payouts" | "boosts" | "tips" | "creators" | "costs" | "oidc" | "system" | "config" | "audit";

/** Moderators get accounts and moderation; every other section is admin-only (the API enforces the same split). */
const SECTIONS: Array<{ key: Section; icon: IconName; label: MessageKey; roles: StaffRole[] }> = [
  { key: "dashboard", icon: "trend", label: "admin.nav.dashboard", roles: ["admin"] },
  { key: "accounts", icon: "people", label: "admin.nav.accounts", roles: ["admin", "moderator"] },
  { key: "characters", icon: "character", label: "admin.nav.characters", roles: ["admin", "moderator"] },
  { key: "moderation", icon: "shield", label: "admin.nav.moderation", roles: ["admin", "moderator"] },
  { key: "content", icon: "images", label: "admin.nav.content", roles: ["admin", "moderator"] },
  { key: "drama", icon: "video", label: "admin.nav.drama", roles: ["admin", "moderator"] },
  { key: "topics", icon: "trend", label: "admin.nav.topics", roles: ["admin"] },
  { key: "orders", icon: "cash", label: "admin.nav.orders", roles: ["admin"] },
  { key: "subscriptions", icon: "calendar", label: "admin.nav.subscriptions", roles: ["admin"] },
  { key: "plans", icon: "member", label: "admin.nav.plans", roles: ["admin"] },
  { key: "pricing", icon: "points", label: "admin.nav.pricing", roles: ["admin"] },
  { key: "payouts", icon: "wallet", label: "admin.nav.payouts", roles: ["admin"] },
  { key: "boosts", icon: "repost", label: "admin.nav.boosts", roles: ["admin", "moderator"] },
  { key: "tips", icon: "gift", label: "admin.nav.tips", roles: ["admin"] },
  { key: "creators", icon: "sparkle", label: "admin.nav.creators", roles: ["admin"] },
  { key: "costs", icon: "refresh", label: "admin.nav.costs", roles: ["admin"] },
  { key: "oidc", icon: "lock", label: "admin.nav.oidc", roles: ["admin"] },
  { key: "system", icon: "help", label: "admin.nav.system", roles: ["admin"] },
  { key: "config", icon: "settings", label: "admin.nav.config", roles: ["admin"] },
  { key: "audit", icon: "read", label: "admin.nav.audit", roles: ["admin"] },
];

export function sectionsFor(role: StaffRole): Section[] {
  return SECTIONS.filter((s) => s.roles.includes(role)).map((s) => s.key);
}

export function Shell() {
  const t = useT();
  const { account } = useSession();
  const loc = useLocation();
  const allowed = account ? sectionsFor(account.role) : [];
  const active = (loc.pathname.split("/")[1] ?? "") as Section;
  return (
    <div className="adm-shell">
      <SideNav
        title={t("admin.title")}
        items={SECTIONS.filter((s) => allowed.includes(s.key)).map((s) => ({ key: s.key, icon: s.icon, label: t(s.label) }))}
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
