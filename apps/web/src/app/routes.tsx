import { createBrowserRouter, type RouteObject } from "react-router";
import { AppShell } from "../layout/AppShell.tsx";
import { withPageMotion } from "../layout/page-motion.ts";
import { RequireAuth } from "./guards.tsx";
import { prefetchScreens } from "../lib/prefetch.ts";
import * as loaders from "./loaders.ts";
import { RouteError } from "./RouteError.tsx";

/**
 * Route table. Every screen is code-split with `lazy`, so the first load only ships the shell.
 * Public share paths (/u, /p, /s) are also the ones the edge Worker enriches for crawlers.
 */
const screen = (load: () => Promise<{ default: React.ComponentType }>) => async () => ({ Component: (await load()).default });
const named = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => async () => ({ Component: (await load())[name] });

const routes: RouteObject[] = [
  { path: "/login", lazy: screen(() => import("../screens/Login.tsx")) },
  { path: "/signup", lazy: screen(() => import("../screens/Signup.tsx")) },
  { path: "/authorize", lazy: named(() => import("../screens/Misc.tsx"), "OAuthConsent") },
  {
    element: <RequireAuth />,
    children: [
      { path: "/welcome/interests", lazy: named(() => import("../screens/Onboarding.tsx"), "OnboardingInterests") },
      { path: "/welcome/follow", lazy: named(() => import("../screens/Onboarding.tsx"), "OnboardingFollows") },
    ],
  },
  {
    element: <AppShell />,
    errorElement: <RouteError />,
    // A screen's error shows in the shell's main column (the nav stays); the shell's own errorElement is the last resort
    children: [{ errorElement: <RouteError />, children: [
      // Public: readable without signing in.
      { path: "/u/:username", loader: loaders.profileLoader, lazy: screen(() => import("../screens/Profile.tsx")) },
      { path: "/u/:username/followers", lazy: named(() => import("../screens/Follows.tsx"), "Followers") },
      { path: "/u/:username/following", lazy: named(() => import("../screens/Follows.tsx"), "Following") },
      { path: "/u/:username/known", lazy: named(() => import("../screens/Follows.tsx"), "Known") },
      { path: "/u/:username/mutual", lazy: named(() => import("../screens/Follows.tsx"), "Mutual") },
      { path: "/p/:id", loader: loaders.postLoader, lazy: screen(() => import("../screens/PostDetail.tsx")) },
      { path: "/s/:id", lazy: screen(() => import("../screens/Series.tsx")) },
      { path: "/explore", loader: loaders.exploreLoader, lazy: screen(() => import("../screens/Explore.tsx")) },
      { path: "/t/:tag", lazy: screen(() => import("../screens/Topic.tsx")) },
      { path: "/legal", lazy: named(() => import("../screens/Legal.tsx"), "LegalIndex") },
      { path: "/legal/:doc", lazy: named(() => import("../screens/Legal.tsx"), "LegalScreen") },
      { index: true, loader: loaders.homeLoader, lazy: screen(() => import("../screens/Home.tsx")) },
      { path: "/drama", loader: loaders.dramaLoader, lazy: screen(() => import("../screens/Drama.tsx")) },
      { path: "/shorts", loader: loaders.shortsLoader, lazy: screen(() => import("../screens/Shorts.tsx")) },
      { path: "/shorts/:id", lazy: screen(() => import("../screens/Shorts.tsx")) },
      { path: "/drama/chart", lazy: named(() => import("../screens/Drama.tsx"), "DramaChart") },
      {
        element: <RequireAuth />,
        children: [
          { path: "/shorts/make", lazy: named(() => import("../screens/Shorts.tsx"), "ShortsMake") },
          { path: "/shorts/make/:id", lazy: named(() => import("../screens/Shorts.tsx"), "ShortsMakeJob") },
          { path: "/s/:id/e/:idx", lazy: screen(() => import("../screens/Watch.tsx")) },
          {
            // The inbox stays beside the open chat on wide screens (the shell's split layout)
            path: "/messages",
            loader: loaders.inboxLoader,
            lazy: screen(() => import("../screens/Messages.tsx")),
            children: [
              { index: true, lazy: named(() => import("../screens/Messages.tsx"), "NoChatOpen") },
              { path: ":id", loader: loaders.chatLoader, lazy: screen(() => import("../screens/Chat.tsx")) },
            ],
          },
          { path: "/messages/new", lazy: named(() => import("../screens/NewChat.tsx"), "NewChat") },
          { path: "/messages/requests", lazy: named(() => import("../screens/Messages.tsx"), "MessageRequests") },
          { path: "/messages/:id/settings", lazy: named(() => import("../screens/NewChat.tsx"), "GroupSettings") },
          { path: "/notifications", loader: loaders.notificationsLoader, lazy: screen(() => import("../screens/Notifications.tsx")) },
          { path: "/compose", lazy: screen(() => import("../screens/Compose.tsx")) },
          { path: "/compose/drafts", lazy: screen(() => import("../screens/Drafts.tsx")) },
          { path: "/compose/story", lazy: named(() => import("../screens/Stories.tsx"), "StoryCompose") },
          { path: "/ai/images", lazy: screen(() => import("../screens/AiImages.tsx")) },
          { path: "/ai/images/:id", lazy: screen(() => import("../screens/AiImages.tsx")) },
          { path: "/stories/highlights/:id", lazy: named(() => import("../screens/Stories.tsx"), "HighlightViewer") },
          { path: "/stories/:username", lazy: named(() => import("../screens/Stories.tsx"), "StoriesViewer") },
          { path: "/sounds/:id", lazy: named(() => import("../screens/Sound.tsx"), "SoundScreen") },
          { path: "/studio", lazy: screen(() => import("../screens/Studio.tsx")) },
          { path: "/studio/new", lazy: screen(() => import("../screens/NewCharacter.tsx")) },
          { path: "/studio/queue", lazy: screen(() => import("../screens/Queue.tsx")) },
          { path: "/studio/queue/:postId/edit", lazy: named(() => import("../screens/Queue.tsx"), "QueueEdit") },
          { path: "/studio/members", lazy: screen(() => import("../screens/Members.tsx")) },
          { path: "/studio/slots", lazy: screen(() => import("../screens/CharacterSlots.tsx")) },
          { path: "/studio/drama", lazy: named(() => import("../screens/StudioDrama.tsx"), "StudioDramaList") },
          { path: "/studio/drama/new", lazy: named(() => import("../screens/StudioDrama.tsx"), "StudioSeriesNew") },
          { path: "/studio/drama/:id", lazy: named(() => import("../screens/StudioDrama.tsx"), "StudioSeriesHome") },
          { path: "/studio/drama/:id/edit", lazy: named(() => import("../screens/StudioDrama.tsx"), "StudioSeriesEdit") },
          { path: "/studio/drama/:id/pricing", lazy: named(() => import("../screens/StudioDrama.tsx"), "StudioSeriesSettings") },
          { path: "/studio/drama/:id/stats", lazy: named(() => import("../screens/StudioDrama.tsx"), "StudioSeriesStats") },
          { path: "/studio/:id", lazy: named(() => import("../screens/CharacterSettings.tsx"), "CharacterSettingsIndex") },
          { path: "/studio/:id/profile", lazy: named(() => import("../screens/CharacterSettings.tsx"), "CharacterProfile") },
          { path: "/studio/:id/publishing", lazy: named(() => import("../screens/CharacterSettings.tsx"), "CharacterPublishing") },
          { path: "/studio/:id/autopost", lazy: named(() => import("../screens/CharacterSettings.tsx"), "CharacterAutopost") },
          { path: "/studio/:id/comments", lazy: named(() => import("../screens/CharacterSettings.tsx"), "CharacterComments") },
          { path: "/studio/:id/appearance", lazy: named(() => import("../screens/CharacterSettings.tsx"), "CharacterAppearance") },
          { path: "/studio/:id/schedule", lazy: named(() => import("../screens/CharacterSettings.tsx"), "CharacterSchedule") },
          { path: "/studio/:id/analytics", lazy: named(() => import("../screens/Growth.tsx"), "Analytics") },
          { path: "/studio/:id/chats", lazy: named(() => import("../screens/CharacterChats.tsx"), "CharacterChats") },
          { path: "/studio/:id/assets", lazy: named(() => import("../screens/CharacterAssets.tsx"), "CharacterAssets") },
          { path: "/studio/:id/chats/:conversationId", lazy: named(() => import("../screens/CharacterChats.tsx"), "CharacterChat") },
          { path: "/membership", lazy: named(() => import("../screens/Commerce.tsx"), "Membership") },
          { path: "/membership/compare", lazy: named(() => import("../screens/Commerce.tsx"), "MembershipCompare") },
          { path: "/membership/billing", lazy: named(() => import("../screens/Commerce.tsx"), "MembershipBilling") },
          { path: "/points", lazy: named(() => import("../screens/Commerce.tsx"), "PointsScreen") },
          { path: "/creator", lazy: named(() => import("../screens/Creator.tsx"), "CreatorProgram") },
          { path: "/wallet", lazy: named(() => import("../screens/Commerce.tsx"), "Wallet") },
          { path: "/wallet/withdraw", lazy: named(() => import("../screens/Commerce.tsx"), "WalletWithdraw") },
          { path: "/invite", lazy: named(() => import("../screens/Growth.tsx"), "Invite") },
          { path: "/analytics", lazy: named(() => import("../screens/Growth.tsx"), "Analytics") },
          { path: "/settings/standing", lazy: named(() => import("../screens/Growth.tsx"), "Standing") },
          { path: "/settings/standing/:id", lazy: named(() => import("../screens/Growth.tsx"), "Decision") },
          { path: "/p/:id/boost", lazy: named(() => import("../screens/Boost.tsx"), "BoostNew") },
          { path: "/boosts", lazy: named(() => import("../screens/Boost.tsx"), "BoostList") },
          { path: "/boosts/:id", lazy: named(() => import("../screens/Boost.tsx"), "BoostDetail") },
          { path: "/me", lazy: named(() => import("../screens/Misc.tsx"), "MeRedirect") },
          { path: "/settings", lazy: named(() => import("../screens/Settings.tsx"), "SettingsIndex") },
          { path: "/settings/profile", lazy: named(() => import("../screens/Settings.tsx"), "ProfileSettings") },
          { path: "/settings/display", lazy: named(() => import("../screens/Settings.tsx"), "DisplaySettings") },
          { path: "/settings/language", lazy: named(() => import("../screens/Settings.tsx"), "LanguageSettings") },
          { path: "/settings/character-chats", lazy: named(() => import("../screens/Settings.tsx"), "CharacterChatSettings") },
          { path: "/settings/messaging", lazy: named(() => import("../screens/PaidSettings.tsx"), "PaidSettings") },
          { path: "/settings/account", lazy: named(() => import("../screens/Settings.tsx"), "AccountSettings") },
          { path: "/settings/export", lazy: named(() => import("../screens/Settings.tsx"), "DataExport") },
          { path: "/settings/delete", lazy: named(() => import("../screens/Settings.tsx"), "DeleteAccount") },
          { path: "/settings/sessions", lazy: screen(() => import("../screens/Sessions.tsx")) },
          { path: "/settings/notifications", lazy: screen(() => import("../screens/NotificationSettings.tsx")) },
          { path: "/settings/content", lazy: named(() => import("../screens/Settings.tsx"), "ContentSettings") },
          { path: "/settings/interests", lazy: named(() => import("../screens/Onboarding.tsx"), "InterestSettings") },
          { path: "/settings/privacy", lazy: named(() => import("../screens/Privacy.tsx"), "PrivacySettings") },
          { path: "/settings/follow-requests", lazy: named(() => import("../screens/Privacy.tsx"), "FollowRequests") },
          { path: "/settings/blocked", lazy: named(() => import("../screens/Privacy.tsx"), "BlockedAccounts") },
        ],
      },
      { path: "*", lazy: named(() => import("../screens/Misc.tsx"), "NotFound") },
    ] }],
  },
];

prefetchScreens(routes);
export const router = withPageMotion(createBrowserRouter(routes));
