import type { ModerationCounts, StaffArea, StaffInboxCount, StaffRole } from "@app/contracts";
import { staffCan } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link, Outlet, useLocation } from "react-router";
import { adminApi } from "../lib/api.ts";
import { LanguageSwitch } from "../lib/locale.tsx";
import { signOut, useSession } from "../lib/session.tsx";
import { Avatar, CountBadge, Icon, IconButton, tabProps, type IconName } from "../ui/index.ts";

interface PageDef { path: string; label: MessageKey; areas: StaffArea[] }
interface GroupDef { key: string; label: MessageKey; icon: IconName; pages: PageDef[] }

/**
 * Navigation groups as the boards show them; a group with several pages shows them as chips under its header.
 * A page shows when the role holds any of its areas; screens hide the parts of other areas (the API refuses them).
 */
const GROUPS: GroupDef[] = [
  { key: "dashboard", label: "admin.nav.dashboard", icon: "dashboard", pages: [{ path: "/dashboard", label: "admin.nav.dashboard", areas: ["dashboard"] }] },
  { key: "inbox", label: "admin.nav.inbox", icon: "inbox", pages: [{ path: "/inbox", label: "admin.nav.inbox", areas: ["inbox"] }] },
  { key: "accounts", label: "admin.nav.accounts", icon: "accounts", pages: [{ path: "/accounts", label: "admin.nav.accounts", areas: ["accounts"] }] },
  { key: "characters", label: "admin.nav.characters", icon: "characters", pages: [{ path: "/characters", label: "admin.nav.characters", areas: ["characters"] }] },
  {
    key: "content",
    label: "admin.nav.content",
    icon: "content",
    pages: [
      { path: "/content", label: "admin.content.tab.search", areas: ["moderation"] },
      { path: "/content/featured", label: "admin.content.tab.featured", areas: ["curation"] },
      { path: "/content/charts", label: "admin.content.tab.charts", areas: ["curation"] },
      { path: "/topics", label: "admin.nav.topics", areas: ["curation"] },
      { path: "/drama", label: "admin.nav.drama", areas: ["moderation"] },
      { path: "/content/categories", label: "admin.content.tab.categories", areas: ["curation"] },
      { path: "/content/sounds", label: "admin.content.tab.sounds", areas: ["sounds"] },
    ],
  },
  {
    key: "moderation",
    label: "admin.nav.moderation",
    icon: "moderation",
    pages: [
      { path: "/moderation", label: "admin.moderation.tab.queue", areas: ["moderation"] },
      { path: "/moderation/blocks", label: "admin.moderation.tab.blocks", areas: ["moderation"] },
      { path: "/moderation/done", label: "admin.moderation.tab.done", areas: ["moderation"] },
      { path: "/moderation/appeals", label: "admin.moderation.tab.appeals", areas: ["moderation"] },
      { path: "/links", label: "admin.nav.links", areas: ["moderation"] },
      { path: "/moderation/settings", label: "admin.moderation.tab.settings", areas: ["config"] },
    ],
  },
  {
    key: "orders",
    label: "admin.group.orders",
    icon: "orders",
    pages: [
      { path: "/orders", label: "admin.nav.orders", areas: ["orders"] },
      { path: "/subscriptions", label: "admin.nav.subscriptions", areas: ["subscriptions"] },
    ],
  },
  {
    key: "pricing",
    label: "admin.group.pricing",
    icon: "pricing",
    pages: [
      { path: "/pricing", label: "admin.pricing.tab.prices", areas: ["config", "cuts"] },
      { path: "/pricing/rules", label: "admin.pricing.tab.rules", areas: ["config"] },
      { path: "/plans", label: "admin.nav.plans", areas: ["plans"] },
      { path: "/config", label: "admin.nav.config", areas: ["config"] },
    ],
  },
  {
    key: "payouts",
    label: "admin.group.payouts",
    icon: "payouts",
    pages: [
      { path: "/payouts", label: "admin.nav.payouts", areas: ["payouts"] },
      { path: "/tips", label: "admin.nav.tips", areas: ["tips"] },
      { path: "/messages", label: "admin.nav.messages", areas: ["tips"] },
      { path: "/heat-pool", label: "admin.nav.heatPool", areas: ["payouts"] },
      { path: "/creators", label: "admin.nav.creators", areas: ["creators"] },
    ],
  },
  { key: "boosts", label: "admin.nav.boosts", icon: "boosts", pages: [{ path: "/boosts", label: "admin.nav.boosts", areas: ["boosts"] }] },
  { key: "costs", label: "admin.nav.costs", icon: "costs", pages: [{ path: "/costs", label: "admin.nav.costs", areas: ["costs"] }] },
  {
    key: "system",
    label: "admin.nav.system",
    icon: "system",
    pages: [
      { path: "/system", label: "admin.sys.tab.flags", areas: ["config"] },
      { path: "/system/staff", label: "admin.sys.tab.staff", areas: ["system"] },
      { path: "/audit", label: "admin.nav.audit", areas: ["audit"] },
      { path: "/system/announcements", label: "admin.sys.tab.announcements", areas: ["announcements"] },
      { path: "/system/copy", label: "admin.sys.tab.copy", areas: ["copy"] },
      { path: "/system/invite", label: "admin.sys.tab.invite", areas: ["config"] },
      { path: "/system/reserved", label: "admin.sys.tab.reserved", areas: ["system"] },
      { path: "/system/legal", label: "admin.sys.tab.legal", areas: ["config"] },
      { path: "/oidc", label: "admin.nav.oidc", areas: ["oidc"] },
    ],
  },
  { key: "security", label: "admin.nav.security", icon: "security", pages: [{ path: "/security", label: "admin.nav.security", areas: ["security"] }] },
];

const canSee = (role: StaffRole, p: PageDef) => p.areas.some((a) => staffCan(role, a));

/** Page paths the role may open, in navigation order */
export function pagesFor(role: StaffRole): string[] {
  return GROUPS.flatMap((g) => g.pages.filter((p) => canSee(role, p)).map((p) => p.path));
}

function groupOf(path: string): GroupDef | undefined {
  return GROUPS.find((g) => g.pages.some((p) => p.path === path));
}

/** Reports, AI blocks and appeals waiting for staff; shared by the nav badge and the Moderation headers */
export function useModerationCounts(enabled = true): ModerationCounts | undefined {
  return useQuery({ queryKey: ["moderation-counts"], queryFn: () => adminApi<ModerationCounts>("/moderation/counts"), enabled, refetchInterval: 60_000 }).data;
}

const NAV_KEY = "adm.nav.collapsed";

export function Shell() {
  const t = useT();
  const { account } = useSession();
  const loc = useLocation();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(NAV_KEY) === "1");
  const toggle = () => {
    localStorage.setItem(NAV_KEY, collapsed ? "0" : "1");
    setCollapsed(!collapsed);
  };
  const current = groupOf(loc.pathname);
  const unread = useQuery({ queryKey: ["inbox", "unread"], queryFn: () => adminApi<StaffInboxCount>("/inbox/unread"), enabled: !!account, refetchInterval: 60_000 }).data?.unread ?? 0;
  const counts = useModerationCounts(!!account && staffCan(account.role, "moderation"));
  const pending = counts ? counts.reports + counts.blocks + counts.appeals : 0;
  const groups = account ? GROUPS.map((g) => ({ ...g, pages: g.pages.filter((p) => canSee(account.role, p)) })).filter((g) => g.pages.length) : [];
  return (
    <div className={collapsed ? "adm-shell adm-shell--collapsed" : "adm-shell"}>
      <nav className="adm-nav" aria-label={t("admin.title")}>
        <div className="adm-nav__head">
          <span className="adm-nav__title">{t("admin.title")}</span>
          <IconButton icon={collapsed ? "sidebar-open" : "sidebar-close"} label={t(collapsed ? "admin.nav.expand" : "admin.nav.collapse")} aria-expanded={!collapsed} onClick={toggle} />
        </div>
        <div className="adm-nav__items">
          {groups.map((g) => {
            const label = t(g.label);
            const badge = g.key === "inbox" ? unread : g.key === "moderation" ? pending : 0;
            const badgeLabel = g.key === "inbox" ? t("admin.inbox.unread", { n: unread }) : t("admin.moderation.pending", { n: pending });
            return (
              <Link key={g.key} to={g.pages[0]!.path} className="adm-nav__item" aria-label={label} title={collapsed ? (badge ? `${label} (${badge})` : label) : undefined} aria-current={g.key === current?.key ? "page" : undefined}>
                <Icon name={g.icon} size={18} />
                <span className="adm-nav__label">{label}</span>
                {badge ? <span className="adm-nav__badge"><CountBadge count={badge} label={badgeLabel} /></span> : null}
              </Link>
            );
          })}
        </div>
        <div className="adm-nav__foot">
          <LanguageSwitch compact={collapsed} />
          {account ? (
            <div className="adm-nav__me">
              <Avatar size={28} name={account.username ?? account.id} />
              <span className="adm-nav__who">
                <span className="adm-nav__name">{account.username ?? account.id}</span>
                <span className="adm-nav__role">{t(`admin.role.${account.role}`)}</span>
              </span>
              <IconButton icon="logout" label={t("admin.signOut")} onClick={() => void signOut()} />
            </div>
          ) : null}
        </div>
      </nav>
      <main className="adm-main">
        <Outlet />
      </main>
    </div>
  );
}

/** Header of the current navigation group (title, meta text, actions) plus tabs for the group's other pages. */
export function PageHeader({ meta, children }: { meta?: ReactNode; children?: ReactNode }) {
  const loc = useLocation();
  const t = useT();
  const role = useSession().account?.role;
  const group = groupOf(loc.pathname);
  const pages = role && group ? group.pages.filter((p) => canSee(role, p)) : [];
  return (
    <>
      <header className="adm-header">
        <h1>{group ? t(group.label) : null}</h1>
        {meta ? <span className="adm-header__meta">{meta}</span> : null}
        {children ? <div className="adm-header__actions">{children}</div> : null}
      </header>
      {pages.length > 1 ? (
        <nav className="adm-subnav" aria-label={group ? t(group.label) : undefined}>
          {pages.map((p) => (
            <Link key={p.path} to={p.path} {...tabProps(p.path === loc.pathname)}>
              {t(p.label)}
            </Link>
          ))}
        </nav>
      ) : null}
    </>
  );
}
