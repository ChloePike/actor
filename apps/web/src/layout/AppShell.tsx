import { useT } from "@app/i18n/react";
import { Avatar, BottomNav, Button, Icon, IconButton, UnreadBadge, type BottomNavKey } from "@app/ui";
import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate, useNavigationType } from "react-router";
import { InstallPrompt } from "../components/Onboard.tsx";
import { SignInDialog } from "../components/SignIn.tsx";
import { Toaster } from "../components/Toast.tsx";
import { AccountSwitcher } from "../components/AccountSwitcher.tsx";
import { AnnouncementBar } from "../components/AnnouncementBar.tsx";
import { useUnread } from "../components/Unread.ts";
import { RightRail } from "../components/RightRail.tsx";
import { openSignIn } from "../lib/api.ts";
import { useActing } from "../lib/acting.ts";
import { useSession } from "../lib/session.tsx";
import { PRIMARY_NAV, SECONDARY_NAV, type NavItem } from "./nav.ts";
import "./shell.css";

/** Paths a visitor can open; the rest open the sign-in dialog over the current page instead of navigating */
const PUBLIC = /^\/($|explore|drama|shorts(?!\/make)|u\/|p\/|s\/|t\/|legal)/;

/** onClick for a link or button to `to`: signed out and not public, it opens the sign-in dialog and stays */
function useGate() {
  const { signedIn } = useSession();
  return (to: string) => (e?: { preventDefault(): void }) => {
    if (signedIn || PUBLIC.test(to)) return false;
    e?.preventDefault();
    openSignIn();
    return true;
  };
}

function SideLink({ item, count }: { item: NavItem; count?: number }) {
  const t = useT();
  const gate = useGate();
  return (
    <NavLink to={item.to} end={item.to === "/"} className="side-link" onClick={gate(item.to)}>
      {({ isActive }) => (
        <>
          <Icon name={item.icon} size={26} strong={isActive} />
          {count ? <UnreadBadge count={count} /> : null}
          <span className="shell__label">{t(item.label)}</span>
        </>
      )}
    </NavLink>
  );
}

function Sidebar() {
  const t = useT();
  const { me, ready, signedIn } = useSession();
  // A visitor's rail holds only what a visitor can open (x.com); until the session is known it shows the full one
  const visitor = ready && !signedIn;
  const { acting } = useActing();
  const unread = useUnread();
  const navigate = useNavigate();
  const gate = useGate();
  const compose = () => gate("/compose")() || navigate("/compose");
  const [switching, setSwitching] = useState(false);
  // Acting as a Character, Messages opens its chats and Profile its profile.
  const nav = PRIMARY_NAV.filter((item) => !visitor || PUBLIC.test(item.to)).map((item) => (acting && item.to === "/messages" ? { ...item, to: `/studio/${acting.account.id}/chats` } : item));
  const who = acting ? acting.account : me ? { displayName: me.displayName, username: me.username ?? "", avatar: me.avatar } : null;
  return (
    <nav className="shell__side" aria-label={t("nav.home")}>
      {nav.map((item) => (
        <SideLink key={item.to} item={item} count={item.badge ? unread[item.badge] : undefined} />
      ))}
      {who?.username ? <SideLink item={{ to: `/u/${who.username}`, icon: "profile", label: "nav.profile" }} /> : null}
      {visitor ? null : (
        <>
          <div className="side-sep" aria-hidden />
          {SECONDARY_NAV.map((item) => (
            <SideLink key={item.to} item={item} />
          ))}
          <div className="shell__wide" style={{ flexDirection: "column", marginTop: 12 }}>
            <Button onClick={compose}>{t("nav.compose")}</Button>
          </div>
          <div className="shell__narrow" style={{ marginTop: 12 }}>
            <IconButton icon="add" label={t("nav.compose")} onClick={compose} />
          </div>
        </>
      )}
      {!me && ready ? (
        <div className="shell__wide" style={{ flexDirection: "column", marginTop: "auto" }}>
          <Button variant="secondary" onClick={openSignIn}>{t("login.title")}</Button>
        </div>
      ) : null}
      {who ? (
        <button type="button" className="side-account" aria-haspopup="dialog" aria-label={t("switch.title")} onClick={() => setSwitching(true)}>
          <Avatar src={who.avatar} size={40} alt={who.displayName} />
          <span className="shell__label side-account__text">
            <span className="side-account__name">{who.displayName}</span>
            <span className="side-account__handle">@{who.username}</span>
          </span>
        </button>
      ) : null}
      {switching ? <AccountSwitcher onClose={() => setSwitching(false)} /> : null}
    </nav>
  );
}

/** A visitor's bottom bar on phones: the public sections and sign-in */
function VisitorNav() {
  const t = useT();
  const { pathname } = useLocation();
  const items = PRIMARY_NAV.filter((item) => PUBLIC.test(item.to));
  return (
    <nav className="sui-nav visitor-nav">
      {items.map((item) => {
        const on = item.to === "/" ? pathname === "/" : pathname.startsWith(item.to);
        return (
          <Link key={item.to} to={item.to} aria-label={t(item.label)} aria-current={on ? "page" : undefined}>
            <Icon name={item.icon} size={24} strong={on} />
          </Link>
        );
      })}
      <Button size="sm" onClick={openSignIn}>{t("login.title")}</Button>
    </nav>
  );
}

const BOTTOM: Record<BottomNavKey, string> = { home: "/", drama: "/drama", compose: "/compose", messages: "/messages", profile: "/me" };

function activeBottom(path: string): BottomNavKey | null {
  if (path === "/") return "home";
  // Shorts sit with drama in the bottom nav's video tab (boards ShortsMobile)
  if (path.startsWith("/drama") || path.startsWith("/shorts")) return "drama";
  if (path.startsWith("/messages")) return "messages";
  if (path.startsWith("/u/") || path === "/me" || path.startsWith("/settings")) return "profile";
  return null;
}

/**
 * The inbox and an open chat use the full width beside the side nav (list and chat side by side, no rail), and so
 * does the Shorts feed (the video box with its arrows, board Shorts).
 */
const SPLIT = /^\/messages(\/(?!new$|requests$)[^/]+)?$|^\/shorts(\/(?!make$)[^/]+)?$/;
/**
 * An open chat, a new chat, group settings, the Character wizard, the AI tool, the composer, edit profile and boost
 * setup fill the phone screen, without the bottom nav (they carry their own actions)
 */
const FULL = /^\/messages\/(?!requests$).+|^\/studio\/new$|^\/ai\/images|^\/compose(\/story)?$|^\/shorts\/make|^\/settings\/profile$|^\/p\/[^/]+\/boost$|^\/boosts\/[^/]+$/;

/** Stories play beside the side nav on wider screens (board Story): the stage takes the main column and the rail */
const STAGE = /^\/stories\//;

/**
 * Board Motion "page": a pushed page slides in from the end edge in 320ms on phones and fades in 120ms on wider
 * screens; back and replace navigations do not move. Reduced motion keeps only the short fade.
 */
function usePageMotion(pathname: string) {
  const main = useRef<HTMLElement>(null);
  const type = useNavigationType();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) return void (first.current = false);
    const el = main.current;
    if (!el || type !== "PUSH" || !el.animate) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const phone = (el.parentElement?.clientWidth ?? 0) < 700;
    const rtl = getComputedStyle(el).direction === "rtl";
    if (phone && !still) el.animate([{ transform: `translateX(${rtl ? -100 : 100}%)` }, { transform: "none" }], { duration: 320, easing: "cubic-bezier(.2,.8,.2,1)" });
    else el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: "linear" });
  }, [pathname, type]);
  return main;
}

export function AppShell() {
  const { pathname } = useLocation();
  const unread = useUnread();
  const main = usePageMotion(pathname);
  const gate = useGate();
  const { ready, signedIn } = useSession();
  const visitor = ready && !signedIn;
  return (
    <div className="shell" data-split={SPLIT.test(pathname) || undefined} data-full={FULL.test(pathname) || undefined} data-stage={STAGE.test(pathname) || undefined}>
      <div className="shell__row">
        <Sidebar />
        <main ref={main} className="shell__main">
          <AnnouncementBar />
          <Outlet />
        </main>
        <aside className="shell__rail">
          <RightRail />
        </aside>
      </div>
      <Toaster />
      <InstallPrompt />
      <SignInDialog />
      <div className="shell__bottom">
        {visitor ? <VisitorNav /> : <BottomNav
          active={activeBottom(pathname)}
          unread={unread.messages > 0}
          renderLink={(key, props) => (
            <Link to={BOTTOM[key]} onClick={gate(BOTTOM[key])} className={props.className} aria-label={props["aria-label"]} aria-current={props["aria-current"]}>
              {props.children}
            </Link>
          )}
        />}
      </div>
    </div>
  );
}

/** Back within the app; a page opened directly (first history entry) goes home instead of leaving the site. */
export function goBack(navigate: ReturnType<typeof useNavigate>, fallback = "/") {
  void ((window.history.state as { idx?: number } | null)?.idx ? navigate(-1) : navigate(fallback, { replace: true }));
}

/**
 * Sticky page header used by every screen (title + optional back button + tabs). As on the boards: a sub-page with
 * a back button or a subtitle has a 16px title (and the 12px subtitle), a top-level page a 20px one.
 */
export function PageHeader({ title, subtitle, back, children, trailing }: { title?: React.ReactNode; subtitle?: React.ReactNode; back?: boolean; children?: React.ReactNode; trailing?: React.ReactNode }) {
  const t = useT();
  const navigate = useNavigate();
  return (
    <header className="page-header">
      {title ? (
        <div className={`page-header__title${back ? " page-header__title--back" : ""}`}>
          {back ? <IconButton variant="plain" icon="back" label={t("common.back")} onClick={() => goBack(navigate)} /> : null}
          {back || subtitle ? (
            <div className="grow">
              <div className="page-header__text">{title}</div>
              {subtitle ? <div className="page-header__sub">{subtitle}</div> : null}
            </div>
          ) : (
            <h1 className="grow page-header__h1">{title}</h1>
          )}
          {trailing}
        </div>
      ) : null}
      {children}
    </header>
  );
}
