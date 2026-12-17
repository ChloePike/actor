import type { BottomNavKey, IconName } from "@app/ui";
import type { MessageKey } from "@app/i18n";

export interface NavItem {
  to: string;
  icon: IconName;
  label: MessageKey;
  badge?: "messages" | "notifications";
}

/** Single source for navigation entries (sidebar, bottom nav and route titles read from here). */
export const PRIMARY_NAV: NavItem[] = [
  { to: "/", icon: "home", label: "nav.home" },
  { to: "/explore", icon: "search", label: "nav.explore" },
  { to: "/drama", icon: "shorts", label: "nav.drama" },
  { to: "/shorts", icon: "video", label: "nav.shorts" },
  { to: "/messages", icon: "message", label: "nav.messages", badge: "messages" },
  { to: "/notifications", icon: "bell", label: "nav.notifications", badge: "notifications" },
  { to: "/studio", icon: "character", label: "nav.studio" },
];

export const SECONDARY_NAV: NavItem[] = [
  { to: "/membership", icon: "member", label: "nav.membership" },
  { to: "/points", icon: "points", label: "nav.points" },
  { to: "/creator", icon: "sparkle", label: "nav.creator" },
];

export const BOTTOM: Record<BottomNavKey, string> = { home: "/", drama: "/drama", compose: "/compose", messages: "/messages", profile: "/me" };

/**
 * An open chat, a new chat, group settings, the Character wizard, the AI tool, the composer, edit profile and boost
 * setup fill the phone screen, without the bottom nav (they carry their own actions)
 */
export const FULL = /^\/messages\/(?!requests$).+|^\/studio\/new$|^\/ai\/images|^\/compose(\/story)?$|^\/shorts\/make|^\/settings\/profile$|^\/p\/[^/]+\/boost$|^\/boosts\/[^/]+$/;
