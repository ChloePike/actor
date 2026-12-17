import type { LoaderFunctionArgs } from "react-router";
import { initialRefresh } from "../lib/api.ts";
import { refreshRestoredFeed } from "../lib/persist.ts";
import { queryClient } from "../lib/query.ts";
import * as q from "../lib/queries.ts";

/**
 * Route loaders start the screen's first requests while its chunk downloads. They never block the navigation:
 * the screen's own useQuery reads the warmed cache and keeps the loading and error states. The access token is
 * needed first, so they wait on the one start-up refresh (a visitor has none and goes straight on).
 */
const warm = (run: () => Promise<unknown>, signedInOnly = false) => {
  void initialRefresh().then((signedIn) => (signedIn || !signedInOnly) && run()).catch(() => {});
  return null;
};
const qc = queryClient;

export const homeLoader = () => warm(() => refreshRestoredFeed(qc) || qc.prefetchInfiniteQuery(q.forYouFeed()));
export const exploreLoader = () => warm(() => Promise.all([qc.prefetchQuery(q.exploreTopics()), qc.prefetchQuery(q.exploreCharacters())]));
export const profileLoader = ({ params }: LoaderFunctionArgs) => warm(() => qc.prefetchQuery(q.profileQuery(params.username!)));
export const postLoader = ({ params }: LoaderFunctionArgs) => warm(() => Promise.all([qc.prefetchQuery(q.postQuery(params.id!)), qc.prefetchInfiniteQuery(q.repliesQuery(params.id!))]));
export const dramaLoader = () => warm(() => qc.prefetchInfiniteQuery(q.dramaFeed()));
export const shortsLoader = () => warm(() => qc.prefetchInfiniteQuery(q.shortsFeed("for-you")));
export const chatLoader = ({ params }: LoaderFunctionArgs) => warm(() => Promise.all([qc.prefetchQuery(q.chatInfoQuery(params.id!)), qc.prefetchQuery(q.chatHistoryQuery(params.id!))]), true);
export const notificationsLoader = () => warm(() => qc.prefetchQuery(q.notificationsQuery()), true);
export const inboxLoader = () => warm(() => qc.prefetchInfiniteQuery(q.inboxQuery(null)), true);
