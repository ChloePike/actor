import { useT } from "@app/i18n/react";
import { Avatar, BottomNav, Button, Icon, IconButton, UnreadBadge, type BottomNavKey } from "@app/ui";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useUnread } from "../components/Unread.ts";
import { RightRail } from "../components/RightRail.tsx";
import { useSession } from "../lib/session.tsx";
import { PRIMARY_NAV, SECONDARY_NAV, type NavItem } from "./nav.ts";
import "./shell.css";

function SideLink({ item, count }: { item: NavItem; count?: number }) {
  const t = useT();
  return (
    <NavLink to={item.to} end={item.to === "/"} className="side-link">
      {({ isActive }) => (
        <>
          <Icon name={item.icon} size={24} strong={isActive} />
          {count ? <UnreadBadge count={count} /> : null}
          <span className="shell__label">{t(item.label)}</span>
        </>
      )}
    </NavLink>
  );
}

function Sidebar() {
  const t = useT();
  const { me } = useSession();
  const unread = useUnread();
  const navigate = useNavigate();
  return (
    <nav className="shell__side" aria-label={t("nav.home")}>
      {PRIMARY_NAV.map((item) => (
        <SideLink key={item.to} item={item} count={item.badge ? unread[item.badge] : undefined} />
      ))}
      {me?.username ? <SideLink item={{ to: `/u/${me.username}`, icon: "profile", label: "nav.profile" }} /> : null}
      <div className="side-sep" aria-hidden />
      {SECONDARY_NAV.map((item) => (
        <SideLink key={item.to} item={item} />
      ))}
      <div className="shell__wide" style={{ flexDirection: "column", marginTop: 12 }}>
        <Button onClick={() => navigate("/compose")}>{t("nav.compose")}</Button>
      </div>
      <div className="shell__narrow" style={{ marginTop: 12 }}>
        <IconButton icon="add" label={t("nav.compose")} onClick={() => navigate("/compose")} />
      </div>
      {me ? (
        <Link to="/settings" className="side-account">
          <Avatar size={40} alt={me.displayName} />
          <span className="shell__label side-account__text">
            <span className="side-account__name">{me.displayName}</span>
            <span className="side-account__handle">@{me.username}</span>
          </span>
        </Link>
      ) : null}
    </nav>
  );
}

const BOTTOM: Record<BottomNavKey, string> = { home: "/", drama: "/drama", compose: "/compose", messages: "/messages", profile: "/me" };

function activeBottom(path: string): BottomNavKey | null {
  if (path === "/") return "home";
  if (path.startsWith("/drama")) return "drama";
  if (path.startsWith("/messages")) return "messages";
  if (path.startsWith("/u/") || path === "/me" || path.startsWith("/settings")) return "profile";
  return null;
}

export function AppShell() {
  const { pathname } = useLocation();
  const unread = useUnread();
  return (
    <div className="shell">
      <div className="shell__row">
        <Sidebar />
        <main className="shell__main">
          <Outlet />
        </main>
        <aside className="shell__rail">
          <RightRail />
        </aside>
      </div>
      <div className="shell__bottom">
        <BottomNav
          active={activeBottom(pathname)}
          unread={unread.messages > 0}
          renderLink={(key, props) => (
            <Link to={BOTTOM[key]} className={props.className} aria-label={props["aria-label"]} aria-current={props["aria-current"]}>
              {props.children}
            </Link>
          )}
        />
      </div>
    </div>
  );
}

/** Sticky page header used by every screen (title + optional back button + tabs). */
export function PageHeader({ title, back, children, trailing }: { title?: React.ReactNode; back?: boolean; children?: React.ReactNode; trailing?: React.ReactNode }) {
  const t = useT();
  const navigate = useNavigate();
  return (
    <header className="page-header">
      {title ? (
        <div className="page-header__title">
          {back ? <IconButton variant="plain" icon="back" label={t("common.back")} onClick={() => navigate(-1)} /> : null}
          <span className="grow">{title}</span>
          {trailing}
        </div>
      ) : null}
      {children}
    </header>
  );
}
